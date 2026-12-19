// 自动更新（12-16 用户：检查到新版 → 后台下好 → 点「安装更新」才装）
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { canFetch, createUpdater, trustedUrl } from '../../app/main/updater.mjs'

const BODY = Buffer.from('MZ fake installer '.repeat(5000))
const SHA = createHash('sha256').update(BODY).digest('hex')
const LATEST = { version: '0.5.3', sha256: SHA, download: 'https://api.deskware.cn/dl/sidemate' }
const fakeFetch = (body = BODY, extra = {}) => {
  const calls = []
  const fn = async (url) => {
    calls.push(url)
    const res = new Response(body, { headers: { 'content-length': String(body.length) } })
    Object.defineProperty(res, 'url', { value: extra.url ?? 'https://dl.deskware.cn/dl/sidemate/sidemate-setup-0.5.3.exe?sign=x' })
    return res
  }
  fn.calls = calls
  return fn
}
const lab = () => {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-upd-'))
  return { root, dir: join(root, 'updates'), done: () => rmSync(root, { recursive: true, force: true }) }
}

test('能不能自动下：比这台新、有 sha256、下载地址是 deskware.cn 的 https；缺一样就退回「去官网下载」', () => {
  assert.equal(canFetch(LATEST, '0.5.2'), true)
  assert.equal(canFetch(LATEST, '0.5.3'), false, '一样的不下')
  assert.equal(canFetch({ ...LATEST, version: '0.5.2-rc.15' }, '0.5.2'), false, '更旧的不下')
  assert.equal(canFetch({ ...LATEST, sha256: '' }, '0.5.2'), false, '没有 sha256 不下')
  assert.equal(canFetch({ ...LATEST, sha256: 'xyz' }, '0.5.2'), false)
  assert.equal(canFetch({ ...LATEST, download: 'http://api.deskware.cn/dl/sidemate' }, '0.5.2'), false, '不是 https 不下')
  assert.equal(canFetch({ ...LATEST, download: 'https://deskware.cn.evil.com/x.exe' }, '0.5.2'), false)
  assert.equal(canFetch({ ...LATEST, download: '' }, '0.5.2'), false, '老服务器不给地址：照旧去官网')
  assert.equal(canFetch(null, '0.5.2'), false)
  assert.equal(trustedUrl('https://dl.deskware.cn/a.exe'), true)
  assert.equal(trustedUrl('https://deskware.cn/sidemate/'), true)
  assert.equal(trustedUrl('https://github.com/x'), false)
})

test('下好：边下边报进度，sha256 对上才改正式文件名、记 ready.json；同一版再给不重下', async () => {
  const { dir, done } = lab()
  try {
    const seen = []
    const fetchImpl = fakeFetch()
    const up = createUpdater({ dir, version: '0.5.2', fetchImpl, onChange: (s) => seen.push(s.phase) })
    const got = await up.offer(LATEST)
    assert.equal(got.phase, 'ready')
    assert.equal(got.version, '0.5.3')
    assert.equal(seen[0], 'downloading')
    assert.equal(seen.at(-1), 'ready')
    assert.ok(existsSync(join(dir, 'sidemate-setup-0.5.3.exe')))
    assert.ok(existsSync(join(dir, 'ready.json')))
    assert.equal(readdirSync(dir).some((one) => one.endsWith('.part')), false, '半截文件不留')
    await up.offer(LATEST)
    assert.equal(fetchImpl.calls.length, 1, '下好的不重下')
  } finally { done() }
})

test('sha256 对不上、跳到别的网站、下不下来：记成没下成，半截删掉，不留安装包', async () => {
  for (const [name, fetchImpl] of [
    ['sha', fakeFetch(Buffer.from('tampered'))],
    ['host', fakeFetch(BODY, { url: 'https://evil.example.com/x.exe' })],
    ['net', async () => { throw new Error('offline') }],
  ]) {
    const { dir, done } = lab()
    try {
      const up = createUpdater({ dir, version: '0.5.2', fetchImpl })
      const got = await up.offer(LATEST)
      assert.equal(got.phase, 'failed', name)
      assert.deepEqual(existsSync(dir) ? readdirSync(dir) : [], [], `${name}：什么都不留`)
      assert.equal(up.install(), false, `${name}：没下好不能装`)
    } finally { done() }
  }
})

test('起来时收拾：装上了的那版（或更旧）连安装包一起删；下好的留着，等服务器再说一遍才出「安装更新」，不重下；半截删掉', async () => {
  const { dir, done } = lab()
  try {
    await createUpdater({ dir, version: '0.5.2', fetchImpl: fakeFetch() }).offer(LATEST)
    writeFileSync(join(dir, 'sidemate-setup-0.5.4.exe.part'), 'x')
    const fetchImpl = fakeFetch()
    const again = createUpdater({ dir, version: '0.5.2', fetchImpl, spawn: () => ({ unref() {} }) })
    assert.equal(again.init().phase, 'idle', '重启后还没问过服务器：不出「安装更新」')
    assert.equal(again.install(), false, '没问过服务器不能装')
    assert.deepEqual(readdirSync(dir).sort(), ['ready.json', 'sidemate-setup-0.5.3.exe'])
    assert.equal((await again.offer(LATEST)).phase, 'ready', '服务器说的跟留着的那份对上：下好了')
    assert.equal(fetchImpl.calls.length, 0, '不重下')
    assert.equal(again.install(), true)
    const updated = createUpdater({ dir, version: '0.5.3' })
    assert.equal(updated.init().phase, 'idle')
    assert.deepEqual(readdirSync(dir), [], '装上以后安装包删掉')
  } finally { done() }
})

test('「安装更新」：走正常退出（伙伴在干活会先问）；真退出那一刻才起安装包，只起一次；点了以后很久才退出的不起', async () => {
  const { dir, done } = lab()
  try {
    let clock = 1_000
    let quits = 0
    const spawned = []
    const spawn = (file, args, opts) => { spawned.push({ file, args, opts }); return { unref() {} } }
    const up = createUpdater({ dir, version: '0.5.2', fetchImpl: fakeFetch(), spawn, quit: () => { quits++ }, now: () => clock })
    assert.equal(up.onWillQuit(), false, '没点过：退出时不起')
    await up.offer(LATEST)
    assert.equal(up.install(), true)
    assert.equal(quits, 1)
    assert.equal(up.onWillQuit(), true)
    assert.equal(spawned.length, 1)
    assert.equal(spawned[0].file, join(dir, 'sidemate-setup-0.5.3.exe'))
    assert.equal(spawned[0].opts.detached, true, '跟桌伴脱钩')
    assert.deepEqual(spawned[0].args, ['--updated'], '安装包自己等桌伴退完，不弹「桌伴正在运行」，卸上一版不删数据')
    assert.equal(up.onWillQuit(), false, '只起一次')
    up.install()
    clock += 11 * 60_000
    assert.equal(up.onWillQuit(), false, '问话框点了「先不退」、过很久自己退出：不冒出安装')
  } finally { done() }
})

test('伪造（12-16 夜自测：往 updates\\ 放假 ready.json + 任意 exe，原来「安装更新」照跑）：sha256 对不上的删掉；对得上但服务器没说过这一版的不装；点了以后文件被换掉的不起', async () => {
  const { dir, done } = lab()
  try {
    mkdirSync(dir, { recursive: true })
    const spawned = []
    const spawn = (file) => { spawned.push(file); return { unref() {} } }
    // 1 ready.json 写的 sha256 跟文件对不上
    writeFileSync(join(dir, 'sidemate-setup-9.9.9.exe'), 'evil')
    writeFileSync(join(dir, 'ready.json'), JSON.stringify({ version: '9.9.9', sha256: 'a'.repeat(64) }))
    const a = createUpdater({ dir, version: '0.5.2', spawn })
    assert.equal(a.init().phase, 'idle')
    assert.equal(a.install(), false)
    assert.deepEqual(readdirSync(dir), [], '对不上的删掉')
    // 2 sha256 对得上（攻击者自己算的），但服务器说的现在这一版不是它
    const evil = Buffer.from('evil but consistent')
    writeFileSync(join(dir, 'sidemate-setup-9.9.9.exe'), evil)
    writeFileSync(join(dir, 'ready.json'), JSON.stringify({ version: '9.9.9', sha256: createHash('sha256').update(evil).digest('hex') }))
    const b = createUpdater({ dir, version: '0.5.2', spawn, fetchImpl: fakeFetch() })
    b.init()
    assert.equal(b.install(), false, '服务器没说过：不装')
    await b.offer(LATEST)
    assert.equal(b.install(), true, '装的是服务器说的 0.5.3')
    b.onWillQuit()
    assert.deepEqual(spawned, [join(dir, 'sidemate-setup-0.5.3.exe')], '起的是 0.5.3，不是 9.9.9')
    // 3 点了「安装更新」以后、退出之前，安装包被换掉
    const c = createUpdater({ dir, version: '0.5.2', spawn })
    await c.offer(LATEST)
    assert.equal(c.install(), true)
    writeFileSync(join(dir, 'sidemate-setup-0.5.3.exe'), 'swapped')
    assert.equal(c.onWillQuit(), false, '退出那一刻再核一遍，换掉的不起')
    assert.equal(spawned.length, 1)
  } finally { done() }
})

test('服务器说没新版了（或者没给安装包）：之前认过的作废，「安装更新」收起来、装不了（12-17 x21）', async () => {
  const { dir, done } = lab()
  try {
    const spawned = []
    const up = createUpdater({ dir, version: '0.5.2', fetchImpl: fakeFetch(), spawn: (f) => { spawned.push(f); return { unref() {} } } })
    assert.equal((await up.offer(LATEST)).phase, 'ready')
    assert.equal((await up.offer({ version: '0.5.2', minVersion: '', url: 'https://deskware.cn/sidemate/' })).phase, 'idle', '服务器说现在这一版就是 0.5.2')
    assert.equal(up.install(), false)
    assert.equal(up.onWillQuit(), false)
    assert.deepEqual(spawned, [])
  } finally { done() }
})

test('起来时留着一份下好的：init 回 kept（外面拿它决定起来那次要不要真问一遍服务器）', async () => {
  const { dir, done } = lab()
  try {
    await createUpdater({ dir, version: '0.5.2', fetchImpl: fakeFetch() }).offer(LATEST)
    assert.equal(createUpdater({ dir, version: '0.5.2' }).init().kept, '0.5.3')
    assert.equal(createUpdater({ dir, version: '0.5.3' }).init().kept, '', '已经装上了：不留')
  } finally { done() }
})

test('接线：自动更新只认这一回刚从服务器拿回来的（fresh），不认 sync.json 里存的（12-17 x21 P0）', async () => {
  const { readFileSync } = await import('node:fs')
  const main = readFileSync(new URL('../../app/main/main.mjs', import.meta.url), 'utf8')
  const settings = readFileSync(new URL('../../app/settings/shell.mjs', import.meta.url), 'utf8')
  for (const src of [main, settings]) {
    for (const call of src.match(/[^\n]*updater\(\)\.offer\([^\n]*/g) || []) assert.match(call, /\bfresh\b/, call.trim())
  }
  assert.ok((main + settings).includes('updater().offer('), '有调用')
  // 必须更新（低于最低版本）的不能被自动下载那段吞掉：每次启动照旧弹「太旧了」（12-17 审计 #2）
  assert.match(main, /v\.newer && !v\.must && canFetch\(v\.latest, app\.getVersion\(\)\)\) return/)
})

test('老服务器不给下载地址：一直是 idle，不去下', async () => {
  const { dir, done } = lab()
  try {
    const fetchImpl = fakeFetch()
    const up = createUpdater({ dir, version: '0.5.2', fetchImpl })
    const got = await up.offer({ version: '0.5.3', minVersion: '', url: 'https://deskware.cn/sidemate/' })
    assert.equal(got.phase, 'idle')
    assert.equal(fetchImpl.calls.length, 0)
    mkdirSync(dir, { recursive: true })
  } finally { done() }
})
