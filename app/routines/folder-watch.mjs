// 文件夹来了新文件就做（0.5.1）：照 Grok Bot / OpenBot 的事件例行（「有事发生时跑」）。
// dsh 的 webhook 不合适（12-02 先验：每次推送开一个新会话、不排队、没有盯文件夹的来源），桌伴自己在主进程盯：
//   用系统的文件变更通知（fs.watch，Windows 上是 ReadDirectoryChangesW），不轮询、不吃 CPU；
//   来了新文件先攒着，停 QUIET_MS（一分钟）没有更多新的再一起交给伙伴做一次（一下放 20 份也只开一件活）；
//   那一条还在跑就接着攒，跑完再交；电脑忙（照小岛那套判断）先压着，不忙了再交；最长攒 HOLD_MAX_MS 也交（在跑、电脑忙的照样等）。
// 0.5.2 照 chokidar 和 n8n 的 Local File Trigger 来：
//   只认新增：开始盯的时候（程序启动、文件夹回来、新建任务）文件夹里已经有的都不算新来的，
//     只认盯着期间新增的（chokidar 的 ignoreInitial、n8n 的「只看新增」都是这个做法）；
//   整条路径忽略：路径里任何一级以点开头（.git、.sidemate、.hidden）或以 ~$ 开头（Office 锁文件）都不算；
//   写完才算：大小和时间都不变 STABLE_MS（两秒）了才算写完，才交（chokidar 的 awaitWriteFinish）；
//   伙伴这一期自己做出来的文件不算（跑完由 own() 记成已知）；在跑的时候用户又放进来的照常攒着，跑完再交（12-15 x6b P1）
// 0.5.2 砍掉的（社区做法里本来就没有，是我们自己加的，夜里出的 bug 都在它身上）：
//   关着程序的时候放进来的、起来以后补做；「已经交过的文件」清单和 watch.json；
//   断开时冻结的时刻；删了又建回来以后按清单补做。接上（文件夹回来）的时候同样按 ignoreInitial，不补做。
// 剩下的：文件夹没了（删了、改名了、盘拔了）：状态变 missing，记一行 folder-gone，卡上写「暂停：文件夹不在了」；
//   回来自己接上，记一行 folder-back（接上时按 ignoreInitial，里面已有的不当新来的）。
// 盯哪些：开着的、带 folder 的例行，而且 folder 还在这个伙伴能看的文件夹里（收回了就不盯）。sync() 对一遍。
// 纯 node（不引 electron）；watch、计时、读文件信息、读目录、记日志都能换成假的测。

import { readdirSync, statSync, watch as fsWatch } from 'node:fs'
import { basename, join, relative } from 'node:path'
import { folderOf } from './routine.mjs'

export const QUIET_MS = 60_000
export const HOLD_MAX_MS = 10 * 60_000
// 一次交给伙伴最多几个（多的留下一回）
export const BATCH_MAX = 50
// 写完才算：大小和时间都不变这么久了，才算写完（照 chokidar 的 awaitWriteFinish）
export const STABLE_MS = 2_000
// 开始盯的时候最多记多少个已有的文件；记不全（超了）就退回看改动时间
export const KNOWN_MAX = 20_000

// 文件夹还在不在、还是不是原来那个：目录标识（ino / 创建时间）。删了又建回来，标识就变了。
function defaultFolderInfo(dir) {
  try {
    const one = statSync(dir)
    return { ino: Number(one.ino) || 0, birthtimeMs: Number(one.birthtimeMs) || 0 }
  } catch {
    return null
  }
}

// 不算新文件的：点开头的、Office 锁文件（~$开头）、下载到一半的、临时的
export function ignoredName(name) {
  const base = basename(String(name ?? ''))
  return !base || base.startsWith('.') || base.startsWith('~$') || /\.(tmp|temp|part|crdownload|download|partial)$/i.test(base)
}

// 整条路径都算：任何一级以点开头或以 ~$ 开头就忽略（.git\objects\ab、sub\.hidden\x.txt、~$报告.docx），
// 最后一级再按文件名规则（.tmp .part .crdownload 这些）
export function ignoredPath(rel) {
  const parts = String(rel ?? '').split(/[\\/]+/).filter(Boolean)
  if (!parts.length) return true
  for (const part of parts) if (part.startsWith('.') || part.startsWith('~$')) return true
  return ignoredName(parts[parts.length - 1])
}

// list()：现在所有例行；canWatch(botId, folder)：还能不能看；fire(routine, files)：交给伙伴做一次（回 Promise）；running(id)：那一条在跑吗；
// folderInfo(dir)：文件夹还在不在、还是不是原来那个（在就在 { ino, birthtimeMs }，不在就 null）；
// busy()：电脑忙不忙（照小岛那套，app/pet/busy.mjs），忙就先压着，等不忙了再交；
// own(id, paths)：伙伴自己写出来的文件（不算用户新放的）；
// onState(id, state)：这条盯成什么样变了叫一声（watching / waiting / held / running / missing / revoked）
export function createFolderWatch({ list, canWatch, fire, running = () => false, busy = () => false, log = () => {}, now = Date.now, watch = fsWatch, stat = statSync, setTimer = setTimeout, clearTimer = clearTimeout, readdir = (dir) => readdirSync(dir, { withFileTypes: true }), onState = () => {}, folderInfo = defaultFolderInfo, quietMs = QUIET_MS, holdMaxMs = HOLD_MAX_MS, stableMs = STABLE_MS, knownMax = KNOWN_MAX }) {
  // routineId → { folder, since, watcher, pending: Map(path → { size, mtimeMs, at }), timer, firstAt, known: Set, overflow, firing, held, mark }
  const watched = new Map()
  // 不在盯的那些为什么不在：id → 'missing'（文件夹不在了）| 'revoked'（收回了）
  const status = new Map()
  // 最近一次交出去是什么时候、哪几份（list_routines 给伙伴看：问「怎么还没出摘要」时照这个说）
  const lastFires = new Map()
  // 上次告诉外面的状态：没变不叫，别吵
  const told = new Map()

  function flush(id) {
    const one = watched.get(id)
    if (!one) return
    one.timer = null
    if (!one.pending.size) return
    const routine = list().find((each) => each.id === id)
    if (!routine) return
    // 还在跑：接着攒，跑完再交（最长攒到 holdMaxMs 也照样等它跑完，不重叠跑）
    if (running(id)) { arm(id); return }
    // 电脑忙（0.5.1，卡上「电脑忙的时候先压着」）：先压着，过一会儿再看；不忙了再交
    if (busy()) {
      if (!one.held) log('folder-hold-busy', { routine: id })
      one.held = true
      report(id)
      arm(id)
      return
    }
    one.held = false
    const stamp = now()
    const ready = []
    let writing = false
    for (const [path, rec] of one.pending) {
      let info = null
      try { info = stat(path) } catch { one.pending.delete(path); continue }
      if (!info.isFile()) { one.pending.delete(path); continue }
      const size = Number(info.size ?? 0)
      const mtimeMs = Number(info.mtimeMs ?? 0)
      // 还在写：大小或时间变了就重新记一次，等它稳住
      if (size !== rec.size || mtimeMs !== rec.mtimeMs) {
        one.pending.set(path, { size, mtimeMs, at: stamp })
        writing = true
        continue
      }
      // 刚记下没多久：再等一会儿看看稳不稳（写完才算）
      if (stamp - rec.at < stableMs) { writing = true; continue }
      ready.push(path)
    }
    const files = ready.slice(0, BATCH_MAX)
    for (const path of files) one.pending.delete(path)
    one.firstAt = one.pending.size ? stamp : 0
    if (files.length) {
      // 交过的当已有的：以后改它不算新来的（只认新增）
      for (const path of files) one.known.add(path.toLowerCase())
      lastFires.set(id, { at: stamp, files: [...files] })
      log('folder-fire', { routine: id, n: files.length })
      one.firing = true
      report(id)
      // 跑完：伙伴这一期做出来的那几份由 fire 那头交回来记成已知（own）
      Promise.resolve(fire(routine, files))
        .catch((error) => log('folder-fire-failed', { routine: id, error: error?.message || '' }))
        .finally(() => {
          one.firing = false
          report(id)
        })
    }
    // 还有在写的：过 STABLE_MS 再看一次（不用等满一分钟）；还有剩下的（超过一次一批的）：照旧等着
    if (one.pending.size) arm(id, writing ? stableMs : undefined)
  }

  // 等一分钟没有更多新的再交；第一份来了以后最多等 holdMaxMs。wait 给了就照给的（写完才算那边要快一点再看）
  function arm(id, wait) {
    const one = watched.get(id)
    if (!one) return
    clearTimer(one.timer)
    const waited = one.firstAt ? now() - one.firstAt : 0
    const ms = wait ?? Math.max(1000, Math.min(quietMs, holdMaxMs - waited))
    one.timer = setTimer(() => flush(id), ms)
    one.timer?.unref?.()
  }

  function noted(id, name) {
    const one = watched.get(id)
    if (!one || !name) return
    const rel = String(name)
    if (ignoredPath(rel)) return
    const path = join(one.folder, rel)
    const key = path.toLowerCase()
    // 盯之前就在文件夹里的（改了、覆盖了、另存为回来了）、伙伴这一期自己做出来的（own）：不算新增
    if (!one.overflow && one.known.has(key)) return
    // 这一条正在跑的时候用户又放进来的：照常攒着，跑完再交（flush 里在跑就接着攒）。
    // 12-15 x6b P1：原来「在跑、刚跑完 3 秒内收到的一律算伙伴自己写的」，把用户那时放的悄悄吞了、再也不做。
    // 照 chokidar / n8n：不猜是谁写的；伙伴这一期做出来的那几份由 own() 记成已知（它的成品本来就放在资料里，不写回这里）
    let info = null
    try { info = stat(path) } catch { return }
    if (!info.isFile()) return
    // known 没记全（文件夹太大）：退回看改动时间
    if (one.overflow && info.mtimeMs < one.since) return
    if (!one.overflow) one.known.add(key)
    const at = now()
    if (!one.pending.size) one.firstAt = at
    one.pending.set(path, { size: Number(info.size ?? 0), mtimeMs: Number(info.mtimeMs ?? 0), at })
    arm(id)
    report(id)
  }

  // 开始盯的时候把文件夹里已有的文件记下来（递归，跳过点开头的目录）：以后改它们不算新增。
  // 这就是 chokidar 的 ignoreInitial：开始盯的时候已经有的，一律不当新来的。
  // 记不全（超过 knownMax）就标上 overflow，往后退回看改动时间。
  function seedExisting(one) {
    const stack = [one.folder]
    let count = 0
    while (stack.length) {
      const dir = stack.pop()
      let entries = []
      try { entries = readdir(dir) || [] } catch { continue }
      for (const entry of entries) {
        const name = String(entry?.name ?? '')
        if (!name || name.startsWith('.')) continue
        const full = join(dir, name)
        let isDir = false
        try { isDir = Boolean(entry?.isDirectory?.()) } catch { isDir = false }
        if (isDir) { stack.push(full); continue }
        if (count >= knownMax) { one.overflow = true; return }
        if (ignoredPath(relative(one.folder, full))) continue
        one.known.add(full.toLowerCase())
        count += 1
      }
    }
  }

  // 这条现在盯成什么样（侧栏定时任务卡上写）：在盯 / 在等 / 压着 / 在做 / 文件夹没了 / 收回了
  function state(id) {
    const key = String(id ?? '')
    const one = watched.get(key)
    if (one) {
      if (running(key) || one.firing) return 'running'
      if (one.held) return 'held'
      if (one.pending.size) return 'waiting'
      return 'watching'
    }
    return status.get(key) || ''
  }

  // 状态变了才叫一声（外面照这个重画侧栏）；听的人出错不挡盯
  function report(id) {
    const next = state(id)
    if (told.get(id) === next) return
    told.set(id, next)
    try { onState(id, next) } catch { /* 忽略 */ }
  }

  // 不在盯的那些为什么不在（missing / revoked）。只在变的时候记一行：别每 15 秒 sync 都记一遍
  function classify(id, code, why = '') {
    if (status.get(id) === code) return
    status.set(id, code)
    log(code === 'revoked' ? 'folder-revoked' : 'folder-watch-failed', { routine: id, why: String(why || '') })
  }

  // 运行中文件夹没了（删了、改名了、盘拔了）：记一行 folder-gone，状态变 missing（卡上写「暂停：文件夹不在了」）。
  // 回来以后 sync 自己接上（接上时按 ignoreInitial：里面已有的不当新来的，不补做）。
  function gone(id, why = '') {
    const one = watched.get(id)
    if (!one) return
    stopOne(id)
    if (status.get(id) === 'missing') return
    status.set(id, 'missing')
    log('folder-gone', { routine: id, why: String(why || '') })
    report(id)
  }

  // 还是不是原来那个文件夹：目录标识变了就是「删了又建回来」，当它断过，重新盯上去
  function sameFolder(one, info) {
    if (!one.mark || !info) return true
    if (one.mark.ino && info.ino) return one.mark.ino === info.ino
    if (one.mark.birthtimeMs && info.birthtimeMs) return one.mark.birthtimeMs === info.birthtimeMs
    return true
  }

  function forget(id) {
    status.delete(id)
    told.delete(id)
  }

  function start(routine) {
    const folder = folderOf(routine)
    const one = { folder, since: now() - 2000, watcher: null, pending: new Map(), timer: null, firstAt: 0, known: new Set(), overflow: false, firing: false, held: false, mark: folderInfo(folder) }
    // 开始盯的时候文件夹里已经有的都不算新来的（chokidar 的 ignoreInitial）
    seedExisting(one)
    // 之前文件夹不在过（删了又建回来）：这一回是「回来了」
    const wasMissing = status.get(routine.id) === 'missing'
    try {
      one.watcher = watch(folder, { recursive: true, persistent: false }, (_event, name) => noted(routine.id, name))
      one.watcher.on?.('error', (error) => {
        log('folder-watch-error', { routine: routine.id, error: error?.message || '' })
        gone(routine.id, error?.message || '')
      })
    } catch (error) {
      // 文件夹不在了（删了、改名了、盘拔了）：记一行，等下一回 sync 再试（回来了自己接上）
      classify(routine.id, 'missing', error?.message || '')
      report(routine.id)
      return
    }
    watched.set(routine.id, one)
    status.delete(routine.id)
    // 文件夹回来了：记一行 folder-back（接上时按 ignoreInitial，里面已有的不补做）
    if (wasMissing) log('folder-back', { routine: routine.id })
    log('folder-watch', { routine: routine.id })
    report(routine.id)
  }

  function stopOne(id) {
    const one = watched.get(id)
    if (!one) return
    clearTimer(one.timer)
    try { one.watcher?.close() } catch { /* 关不掉不管 */ }
    watched.delete(id)
  }

  // 伙伴自己写出来的文件不算用户新放的：记成已知的，从待交里去掉
  function own(id, paths) {
    const one = watched.get(id)
    if (!one || !Array.isArray(paths)) return
    for (const file of paths) {
      const path = String(file ?? '')
      if (!path) continue
      const key = path.toLowerCase()
      one.known.add(key)
      for (const pending of [...one.pending.keys()]) if (pending.toLowerCase() === key) one.pending.delete(pending)
    }
  }

  // 对一遍：该盯的开起来，不该盯的（删了、停了、换了文件夹、收回了）关掉。
  // 文件夹收回了（revoked）、不在了（missing）：记下状态，只在变的时候记一行；
  // 回来、再给了以后这回 sync 自己接上，不用重建。
  function sync() {
    const want = new Map()
    const ids = new Set()
    for (const routine of list()) {
      ids.add(routine.id)
      const folder = folderOf(routine)
      if (!folder || routine.enabled === false) { forget(routine.id); continue }
      if (!canWatch(routine.botId, folder)) { classify(routine.id, 'revoked'); continue }
      want.set(routine.id, routine)
    }
    for (const id of [...status.keys(), ...told.keys()]) if (!ids.has(id)) forget(id)
    for (const [id, one] of watched) {
      const routine = want.get(id)
      if (!routine || folderOf(routine).toLowerCase() !== one.folder.toLowerCase()) { stopOne(id); continue }
      // 运行中文件夹没了：Windows 上目录被删 fs.watch 不一定报错，靠定时对一遍认出来
      const info = folderInfo(one.folder)
      if (!info) { gone(id, 'not-found'); continue }
      // 还在，但换了（删了又建回来，目录标识变了）：当它断过，重新盯上去
      if (!sameFolder(one, info)) gone(id, 'replaced')
    }
    for (const [id, routine] of want) if (!watched.has(id)) start(routine)
    // 状态变了告诉一声（侧栏那行字跟着换）；没变不叫
    for (const id of ids) report(id)
  }

  function stop() {
    for (const id of [...watched.keys()]) stopOne(id)
    status.clear()
    told.clear()
  }

  return { sync, stop, watching: () => [...watched.keys()], own, state, lastFire: (id) => lastFires.get(String(id ?? '')) || null }
}
