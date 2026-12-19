// 自动更新（0.5.2，12-16 ）：检查到新版本 → 在后台下好安装包 → 用户点「安装更新」才装。
//   检查：每天同步那一下（./daily-sync.mjs），服务器回的「现在这一版」里带安装包的下载地址和 sha256；
//   下载：存到 <数据根>\updates\ 下，边下边算 sha256，对上了才改成正式文件名，对不上删掉、下次同步再下；
//   安装：用户点了才装——退出桌伴（伙伴在干活照常先问一声），退出那一刻起安装包（一键安装，装完自己打开新版）。
// 下载地址只认 deskware.cn 的 https（服务器给的是 api.deskware.cn/dl/sidemate，跳到 dl.deskware.cn 的 CDN）；
// 没有 sha256、地址不对、下不下来的，退回原来的「去官网下载」。
// 下载是 Node 自己存的文件，不带「来自网络」的标记，起安装包时 Windows 不会因为没签名另弹拦截框。
// 这里不引 electron：fetch、起进程、退出都由外面传进来，测得到。

import { createHash } from 'node:crypto'
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { cmpVersion } from './daily-sync.mjs'

const SHA = /^[0-9a-f]{64}$/
const VERSION = /^[0-9A-Za-z.+-]{1,32}$/
const READY = 'ready.json'
// 点了「安装更新」以后多久内真退出才起安装包（问话框点了「先不退」，过后自己退出时不再冒出安装）
const INSTALL_WINDOW_MS = 10 * 60_000

// 下载地址只认 deskware.cn 自己的 https（跳转以后的最终地址也照这个核）
export function trustedUrl(raw) {
  try {
    const url = new URL(String(raw || ''))
    return url.protocol === 'https:' && (url.hostname === 'deskware.cn' || url.hostname.endsWith('.deskware.cn'))
  } catch { return false }
}

// 服务器回的「现在这一版」里能不能自动下：比这台新、有版本号、sha256、可信的下载地址
export function canFetch(latest, current) {
  if (!latest || typeof latest !== 'object') return false
  const version = String(latest.version || '')
  if (!VERSION.test(version) || cmpVersion(version, current) <= 0) return false
  return SHA.test(String(latest.sha256 || '').toLowerCase()) && trustedUrl(latest.download)
}

const fileFor = (version) => `sidemate-setup-${version}.exe`

// dir：<数据根>\updates；version：这台的版本；fetchImpl：electron 的 net.fetch（跟着系统代理走）；
// spawn：起安装包（child_process.spawn）；quit：走正常退出（伙伴在干活会先问）；onChange：状态变了叫一声（「关于」页、通知）
export function createUpdater({ dir, version, fetchImpl = fetch, spawn = null, quit = () => {}, onChange = () => {}, log = () => {}, now = () => Date.now() }) {
  // phase：idle（没在下）· downloading · ready（下好了，等用户点）· failed（这一版没下成，下次同步再试）
  let state = { phase: 'idle', version: '', percent: 0 }
  let running = null
  let pending = null // { file, at }：点了「安装更新」，等真退出

  const set = (patch) => {
    state = { ...state, ...patch }
    try { onChange({ ...state }) } catch { /* 外面画不了不管 */ }
  }
  // 下好的那份：ready.json 只是记号，不信它——每次都把安装包重新算一遍 sha256，对上才算（12-16 夜自测：
  // 往 updates\ 里放一个假 ready.json + 任意 exe，原来「安装更新」会照跑）。
  // 只认服务器给过的 sha256（offer 时记在内存里的 trusted）；重启以后没问过服务器的，等下一次每天同步核过再说
  let trusted = null // { version, sha256 }：这一回服务器说的现在这一版
  const hashOf = (file) => {
    try { return createHash('sha256').update(readFileSync(file)).digest('hex') } catch { return '' }
  }
  const readReady = ({ verify = true } = {}) => {
    try {
      const one = JSON.parse(readFileSync(join(dir, READY), 'utf8'))
      if (!one || !VERSION.test(String(one.version || '')) || !SHA.test(String(one.sha256 || ''))) return null
      const file = join(dir, fileFor(one.version))
      if (!existsSync(file)) return null
      if (verify && hashOf(file) !== one.sha256) return null
      return { ...one, file }
    } catch { return null }
  }

  // 起来时收拾：下好的那版已经装上了（或者更旧）、对不上 sha256 的、没下完的半截、别的版本的安装包，一律删掉。
  // 留下的那份也不直接算「下好了」：要等这一回服务器再说一遍现在这一版、sha256 对得上（offer）才出「安装更新」
  function init() {
    const ready = readReady()
    const keep = ready && cmpVersion(ready.version, version) > 0 ? fileFor(ready.version) : null
    let names = []
    try { names = readdirSync(dir) } catch { names = [] }
    for (const name of names) {
      if (name === keep || (keep && name === READY)) continue
      try { rmSync(join(dir, name), { force: true, recursive: true }) } catch { /* 删不掉下次再说 */ }
    }
    // kept：留着一份下好的（起来以后马上问一次服务器，核过了就出「安装更新」，不用等到下一次每天同步）
    return { ...state, kept: keep ? ready.version : '' }
  }

  // 每天同步、手动「检查更新」回来以后调：能下就下（同一版下过、正在下的不重来）
  // 只能拿「这一回刚从服务器拿回来的」调（daily-sync 回的 fresh 为 true 的那份），不能拿 sync.json 里存的。
  // 服务器说没有新版（或者这一版没给安装包）：之前认过的作废，「安装更新」收起来
  async function offer(latest) {
    if (!canFetch(latest, version)) {
      trusted = null
      if (state.phase === 'ready' || state.phase === 'failed') set({ phase: 'idle', version: '', percent: 0 })
      return { ...state }
    }
    const want = String(latest.version)
    const sha256 = String(latest.sha256).toLowerCase()
    trusted = { version: want, sha256 }
    const ready = readReady()
    if (ready && ready.version === want && ready.sha256 === sha256) {
      if (state.phase !== 'ready' || state.version !== want) set({ phase: 'ready', version: want, percent: 100 })
      return { ...state }
    }
    if (running) return running
    running = download(want, sha256, String(latest.download)).finally(() => { running = null })
    return running
  }

  async function download(want, sha256, url) {
    set({ phase: 'downloading', version: want, percent: 0 })
    const part = join(dir, `${fileFor(want)}.part`)
    const done = join(dir, fileFor(want))
    try {
      mkdirSync(dir, { recursive: true })
      const res = await fetchImpl(url, { redirect: 'follow' })
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
      // 跳转以后落到的地址也得是 deskware.cn 的
      if (res.url && !trustedUrl(res.url)) throw new Error('redirected off deskware.cn')
      const total = Number(res.headers?.get?.('content-length')) || 0
      const hash = createHash('sha256')
      const out = createWriteStream(part)
      let got = 0
      let shown = -1
      try {
        for await (const chunk of res.body) {
          hash.update(chunk)
          got += chunk.length
          if (!out.write(chunk)) await new Promise((resolve) => out.once('drain', resolve))
          const percent = total ? Math.min(99, Math.floor((got / total) * 100)) : 0
          if (percent !== shown) { shown = percent; set({ percent }) }
        }
      } finally {
        await new Promise((resolve) => out.end(resolve))
      }
      if (total && got !== total) throw new Error(`short ${got}/${total}`)
      const actual = hash.digest('hex')
      if (actual !== sha256) throw new Error('sha256 mismatch')
      rmSync(done, { force: true })
      renameSync(part, done)
      writeFileSync(join(dir, READY), `${JSON.stringify({ version: want, sha256, size: statSync(done).size, at: now() })}\n`)
      log('update-ready', { version: want, bytes: got })
      set({ phase: 'ready', version: want, percent: 100 })
    } catch (error) {
      try { rmSync(part, { force: true }) } catch { /* 删不掉下次再说 */ }
      log('update-download-failed', { version: want, error: String(error?.message || error).slice(0, 120) })
      set({ phase: 'failed', version: want, percent: 0 })
    }
    return { ...state }
  }

  // 「安装更新」：下好了才行；走正常退出（伙伴在干活会先问），真退出时起安装包
  function install() {
    const ready = readReady()
    if (!ready || cmpVersion(ready.version, version) <= 0) return false
    // 只装服务器这一回说过的那一版、那个 sha256
    if (!trusted || trusted.version !== ready.version || trusted.sha256 !== ready.sha256) return false
    pending = { file: ready.file, sha256: ready.sha256, at: now() }
    log('update-install', { version: ready.version })
    quit()
    return true
  }

  // 退出那一刻（主进程 'will-quit'）：点过「安装更新」的话起安装包，跟桌伴脱钩，桌伴退了它接着装
  function onWillQuit() {
    if (!pending || now() - pending.at > INSTALL_WINDOW_MS || !existsSync(pending.file) || typeof spawn !== 'function') return false
    // 起之前最后核一遍（点了「安装更新」到真退出之间文件被换了也拦得住）
    if (hashOf(pending.file) !== pending.sha256) { log('update-install-failed', { error: 'sha256 changed' }); pending = null; return false }
    try {
      // --updated（跟 electron-updater 一样）：安装包看到它就自己等桌伴退完、不弹「桌伴正在运行」，
      // 卸上一版时也带过去（build/installer.nsh 的 customUnInit 照 isUpdated 什么都不删、不问）；装完照常打开新版
      const child = spawn(pending.file, ['--updated'], { detached: true, stdio: 'ignore', windowsHide: false })
      child?.unref?.()
      return true
    } catch (error) {
      log('update-install-failed', { error: String(error?.message || error).slice(0, 120) })
      return false
    } finally {
      pending = null
    }
  }

  return { init, offer, install, onWillQuit, state: () => ({ ...state }) }
}
