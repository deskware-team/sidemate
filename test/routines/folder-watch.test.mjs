// 文件夹来了新文件就做（app/routines/folder-watch.mjs、routine.mjs、tools.mjs，0.5.1）
// 盯文件夹用假的 watch / 计时 / stat / readdir 走；真 fs.watch 那一条用临时文件夹真放文件。
// 0.5.2：只认新增（照 chokidar 的 ignoreInitial）：开始盯的时候文件夹里已有的不算新来的，
// 关着程序时放进来的也不补做；文件夹没了用 vanish（再开 watch 就开不起来，跟真 fs.watch 一个样）。

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import test, { after } from 'node:test'
import { createFolderWatch, ignoredName, ignoredPath } from '../../app/routines/folder-watch.mjs'
import { assertRoutineFields, normalizeRoutine, routineLine, routinePrompt, routineWhen } from '../../app/routines/routine.mjs'
import { createRoutines } from '../../app/routines/engine.mjs'
import { t } from '../../app/copy/copy.mjs'

const roots = []
after(() => { for (const dir of roots) rmSync(dir, { recursive: true, force: true }) })
const scratch = () => { const dir = mkdtempSync(join(tmpdir(), 'sidemate-fw-')); roots.push(dir); return dir }

function fake({ routines, canWatch = () => true, running = () => false, busy = () => false, knownMax, fire } = {}) {
  let clock = 1_000_000
  const timers = []
  const handlers = new Map()
  const files = new Map()
  const dirs = new Map()
  const fired = []
  const logs = []
  const states = []
  const gone = new Set()
  const marks = new Map()
  const options = {
    list: () => routines,
    canWatch,
    running,
    busy,
    fire: fire ?? (async (routine, list) => { fired.push({ id: routine.id, files: list }) }),
    log: (event, data) => logs.push({ event, data }),
    // 状态变了告诉一声：外面照这个重画侧栏
    onState: (id, state) => states.push(`${id}:${state}`),
    now: () => clock,
    watch: (folder, _options, cb) => {
      if (gone.has(String(folder).toLowerCase())) throw Object.assign(new Error(`ENOENT: ${folder}`), { code: 'ENOENT' })
      handlers.set(folder.toLowerCase(), cb)
      return { close: () => handlers.delete(folder.toLowerCase()), on() {} }
    },
    stat: (path) => { const one = files.get(path.toLowerCase()); if (!one) throw new Error('ENOENT'); return { isFile: () => true, size: one.size, mtimeMs: one.mtimeMs, birthtimeMs: one.birthtimeMs ?? 0 } },
    // 文件夹还在不在、还是不是原来那个（删了又建回来：标识变了）
    folderInfo: (dir) => {
      const key = String(dir).toLowerCase()
      if (gone.has(key)) return null
      if (!marks.has(key)) marks.set(key, 1)
      return { ino: marks.get(key), birthtimeMs: 0 }
    },
    readdir: (dir) => (dirs.get(String(dir).toLowerCase()) || []).map((one) => ({ name: one.name, isDirectory: () => Boolean(one.dir), isFile: () => !one.dir })),
    setTimer: (fn, ms) => { const one = { fn, at: clock + ms, done: false }; timers.push(one); return one },
    clearTimer: (one) => { if (one) one.done = true },
  }
  if (knownMax !== undefined) options.knownMax = knownMax
  const watch = createFolderWatch(options)

  // 往假文件夹里放一个文件（不放通知）：盯之前就有的、测试自己改大小用
  function put(folder, rel, { size = 10, mtimeMs = clock, birthtimeMs = 0 } = {}) {
    const full = join(folder, rel)
    files.set(full.toLowerCase(), { size, mtimeMs, birthtimeMs })
    const parts = rel.split(/[\\/]+/)
    let dir = folder
    for (const part of parts.slice(0, -1)) { addDir(dir, part, true); dir = join(dir, part) }
    addDir(dir, parts[parts.length - 1], false)
    return full
  }
  function addDir(dir, name, isDir) {
    const key = String(dir).toLowerCase()
    if (!dirs.has(key)) dirs.set(key, [])
    const list = dirs.get(key)
    if (!list.some((one) => one.name === name)) list.push({ name, dir: isDir })
  }

  return {
    watch,
    fired,
    handlers,
    logs,
    states,
    put,
    // 放一个文件并且通知一声（用户新放的）
    drop(folder, rel) { const full = put(folder, rel); handlers.get(folder.toLowerCase())?.('rename', rel); return full },
    // 只通知一声（文件已经在那儿了：改了、覆盖了）
    event(folder, rel, kind = 'change') { handlers.get(folder.toLowerCase())?.(kind, rel) },
    // 文件还在写：大小变了
    grow(full, size) { const one = files.get(full.toLowerCase()); if (one) one.size = size },
    // 文件夹没了（删了、改名了、盘拔了）：再开 watch 开不起来，跟真 fs.watch 抛 ENOENT 一个样
    vanish(folder) { gone.add(String(folder).toLowerCase()); handlers.delete(String(folder).toLowerCase()) },
    // 文件夹放回原处：下一回 sync 自己接上
    restore(folder) { gone.delete(String(folder).toLowerCase()) },
    // 删了又建回来：还是那个路径，目录标识换了
    recreate(folder) {
      const key = String(folder).toLowerCase()
      gone.delete(key)
      marks.set(key, (marks.get(key) ?? 0) + 1)
    },
    async advance(ms) {
      const until = clock + ms
      for (;;) {
        const due = timers.filter((one) => !one.done && one.at <= until).sort((a, b) => a.at - b.at)[0]
        if (!due) break
        clock = due.at
        due.done = true
        due.fn()
        await new Promise((resolve) => setImmediate(resolve))
      }
      clock = until
    },
  }
}

const folder = 'D:\\录音稿'
const routine = { id: 'r1', botId: 'minutes', folder, task: '整理成纪要', enabled: true }

test('来了新文件：攒着，停一分钟没有更多新的再一起交一次（20 份也只交一次）', async () => {
  const f = fake({ routines: [routine] })
  f.watch.sync()
  assert.deepEqual(f.watch.watching(), ['r1'])
  for (let i = 0; i < 20; i++) { f.drop(folder, `会议${i}.docx`); await f.advance(5_000) }
  assert.equal(f.fired.length, 0, '还在来就先不交')
  await f.advance(60_000)
  assert.equal(f.fired.length, 1)
  assert.equal(f.fired[0].files.length, 20)
  assert.ok(f.fired[0].files[0].endsWith('会议0.docx'))
})

test('不算的：临时文件、锁文件、点开头的；开始盯之前就有的（改动时间早）', async () => {
  for (const name of ['~$会议.docx', '.DS_Store', 'a.tmp', 'b.crdownload', 'c.part']) assert.equal(ignoredName(name), true, name)
  assert.equal(ignoredName('会议.docx'), false)
  const f = fake({ routines: [routine] })
  f.watch.sync()
  f.drop(folder, '~$会议.docx')
  f.drop(folder, '.tmp1')
  await f.advance(120_000)
  assert.equal(f.fired.length, 0)
})

test('电脑忙：先压着，不忙了再交（照小岛那套忙不忙）', async () => {
  let busy = true
  const f = fake({ routines: [routine], busy: () => busy })
  f.watch.sync()
  f.drop(folder, '一.docx')
  await f.advance(5 * 60_000)
  assert.equal(f.fired.length, 0, '忙着就一直压着')
  busy = false
  await f.advance(60_000)
  assert.equal(f.fired.length, 1)
})

test('那一条还在跑：接着攒，跑完再交；不重叠跑', async () => {
  let busy = false
  const f = fake({ routines: [routine], running: () => busy })
  f.watch.sync()
  // 文件先放（不在跑的时候），再让这一条跑起来：交的时候得等它跑完
  f.drop(folder, '一.docx')
  busy = true
  await f.advance(60_000)
  assert.equal(f.fired.length, 0)
  busy = false
  await f.advance(60_000)
  assert.equal(f.fired.length, 1)
})

test('这一条在跑的时候用户放的文件：照常攒着，跑完再交（12-15 x6b P1：原来当伙伴自己写的悄悄吞了）', async () => {
  let busy = false
  const f = fake({ routines: [routine], running: () => busy })
  f.watch.sync()
  busy = true
  f.drop(folder, '一.docx')
  await f.advance(120_000)
  assert.equal(f.fired.length, 0, '还在跑：先攒着，不重叠跑')
  busy = false
  await f.advance(60_000)
  assert.equal(f.fired.length, 1, '跑完了：交')
  assert.ok(f.fired[0].files[0].endsWith('一.docx'))
})

test('不盯的：停了的、没有 folder 的、文件夹收回了的；收回以后关掉', () => {
  let allowed = true
  const list = [routine, { ...routine, id: 'r2', enabled: false }, { id: 'r3', botId: 'x', at: '09:00', task: 't' }]
  const f = fake({ routines: list, canWatch: () => allowed })
  f.watch.sync()
  assert.deepEqual(f.watch.watching(), ['r1'])
  allowed = false
  f.watch.sync()
  assert.deepEqual(f.watch.watching(), [])
  assert.equal(f.handlers.size, 0, '收回以后系统通知也关了')
})

test('例行这一头：给了 folder 不要时间；那一行写「XX 来了新文件」；发给伙伴的话里列这次的新文件', () => {
  assert.doesNotThrow(() => assertRoutineFields({ task: '整理成纪要', folder }))
  assert.throws(() => assertRoutineFields({ task: '整理成纪要' }), /时间/)
  assert.throws(() => assertRoutineFields({ task: '整理', folder: '相对路径' }), new RegExp(t('routines.folderNotGiven').slice(0, 10)))
  const one = normalizeRoutine({ id: 'r1', botId: 'm', task: '整理成纪要', name: '会议纪要', folder, at: '09:00' })
  assert.equal(one.folder, folder)
  assert.equal(one.at, '', '按文件夹的不留时间')
  assert.equal(routineWhen(one), t('routines.whenFolder', { name: '录音稿' }))
  assert.equal(routineLine(one), `${t('routines.whenFolder', { name: '录音稿' })} · 会议纪要`)
  const prompt = routinePrompt(one, { day: '2026-12-12', outputDir: 'scheduled/r1/2026-12-12/', files: ['D:\\录音稿\\周一例会.m4a.txt'] })
  assert.ok(prompt.includes('D:\\录音稿\\周一例会.m4a.txt'))
  assert.ok(prompt.includes(t('routines.promptNewFiles', { name: '录音稿', list: 'D:\\录音稿\\周一例会.m4a.txt' })))
  const many = routinePrompt(one, { files: Array.from({ length: 25 }, (_, i) => `D:\\录音稿\\${i}.txt`) })
  assert.ok(many.includes(t('routines.promptMoreFiles', { count: 25 })))
  assert.ok(!many.includes('D:\\录音稿\\24.txt'))
})

test('工具：folder 得是这个伙伴能看的文件夹；建好不先跑；回话说清什么时候会做', async () => {
  const dir = scratch()
  const runs = []
  const engine = createRoutines({ dir, run: async (r, info) => { runs.push({ id: r.id, files: info.files }); return { text: '好', files: ['D:\\录音稿\\纪要.md'] } }, canWatch: (botId, path) => botId === 'minutes' && path === folder })
  const bad = await engine.callRoutineTool('minutes', 'add_routine', { task: '整理', folder: 'E:\\别的' })
  assert.equal(bad.isError, true)
  assert.equal(bad.text, t('routines.folderNotGiven'))
  const other = await engine.callRoutineTool('news', 'add_routine', { task: '整理', folder })
  assert.equal(other.isError, true, '别的伙伴不能盯这个文件夹')
  const ok = await engine.callRoutineTool('minutes', 'add_routine', { task: '整理成纪要', name: '会议纪要', folder })
  assert.equal(ok.isError, undefined, ok.text)
  assert.ok(ok.text.includes(t('routines.nextFolder', { name: '录音稿' })), ok.text)
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(runs.length, 0, '按文件夹的建好不先跑')
  const id = engine.list('minutes')[0].id
  const row = await engine.runNow(id, { files: ['D:\\录音稿\\a.txt'] })
  assert.deepEqual(runs, [{ id, files: ['D:\\录音稿\\a.txt'] }])
  assert.deepEqual(row.files, ['D:\\录音稿\\纪要.md'], '跑完要能拿到这一期做出来的文件（盯文件夹那头要拿它）')
})

test('真 fs.watch：往临时文件夹里放一份新文件，攒的时候收得到', { timeout: 20_000 }, async () => {
  const dir = scratch()
  const watched = join(dir, '录音稿')
  mkdirSync(watched)
  const fired = []
  const watch = createFolderWatch({
    list: () => [{ ...routine, folder: watched }],
    canWatch: () => true,
    fire: async (_r, files) => { fired.push(files) },
    quietMs: 500,
  })
  watch.sync()
  await new Promise((resolve) => setTimeout(resolve, 300))
  writeFileSync(join(watched, '周一例会.txt'), '会议内容')
  for (let i = 0; i < 40 && !fired.length; i++) await new Promise((resolve) => setTimeout(resolve, 200))
  watch.stop()
  assert.equal(fired.length, 1)
  assert.deepEqual(fired[0], [join(watched, '周一例会.txt')])
})

// ───────── 0.5.2：只认新增、写完才算、整条路径忽略、自己写的不算 ─────────

test('开始盯的时候文件夹里已有的文件：改了、覆盖了都不算新增', async () => {
  const f = fake({ routines: [routine] })
  f.put(folder, '旧稿.docx')
  f.watch.sync()
  f.event(folder, '旧稿.docx', 'change')
  f.event(folder, '旧稿.docx', 'rename')
  await f.advance(120_000)
  assert.equal(f.fired.length, 0, '已有的文件改了不算新增')
})

test('新放一个文件：一分钟后交一次', async () => {
  const f = fake({ routines: [routine] })
  f.watch.sync()
  f.drop(folder, '新稿.docx')
  await f.advance(60_000)
  assert.equal(f.fired.length, 1)
  assert.equal(f.fired[0].files.length, 1)
})

test('整条路径忽略：点开头的目录、Office 锁文件都不算；正常子目录里的算', async () => {
  assert.equal(ignoredPath('.git\\objects\\ab\\cd'), true)
  assert.equal(ignoredPath('.sidemate\\x.md'), true)
  assert.equal(ignoredPath('sub\\.hidden\\a.txt'), true)
  assert.equal(ignoredPath('~$报告.docx'), true)
  assert.equal(ignoredPath('sub\\正常.docx'), false)
  const f = fake({ routines: [routine] })
  f.watch.sync()
  for (const name of ['.git\\objects\\ab\\cd', '.sidemate\\x.md', 'sub\\.hidden\\a.txt', '~$报告.docx']) f.drop(folder, name)
  await f.advance(120_000)
  assert.equal(f.fired.length, 0, '这些都不算')
  f.drop(folder, 'sub\\正常.docx')
  await f.advance(60_000)
  assert.equal(f.fired.length, 1)
  assert.ok(f.fired[0].files[0].endsWith('正常.docx'))
})

test('写完才算：还在写的时候到点不交，稳住两秒才交', async () => {
  const f = fake({ routines: [routine] })
  f.watch.sync()
  const full = f.drop(folder, '录音.mp4')
  await f.advance(30_000)
  f.grow(full, 500)
  await f.advance(30_000)
  assert.equal(f.fired.length, 0, '还在写就不交')
  await f.advance(2_000)
  assert.equal(f.fired.length, 1, '稳住两秒才交')
  assert.equal(f.fired[0].files.length, 1)
})

test('自己写的不算：伙伴自己写出来的文件不触发，用户同时放的还是照常触发', async () => {
  const f = fake({ routines: [routine] })
  f.watch.sync()
  const mine = f.drop(folder, '我写的.md')
  f.drop(folder, '用户的.txt')
  f.watch.own('r1', [mine])
  await f.advance(120_000)
  assert.equal(f.fired.length, 1)
  assert.equal(f.fired[0].files.length, 1)
  assert.ok(f.fired[0].files[0].endsWith('用户的.txt'), f.fired[0].files.join(','))
})

test('同一个文件连着来好几回：只交一次', async () => {
  const f = fake({ routines: [routine] })
  f.watch.sync()
  for (let i = 0; i < 7; i++) { f.drop(folder, '一会.docx'); await f.advance(1_000) }
  await f.advance(60_000)
  assert.equal(f.fired.length, 1)
  assert.equal(f.fired[0].files.length, 1)
})

test('已有的文件记不全（文件夹太大）：退回看改动时间', async () => {
  const small = fake({ routines: [routine], knownMax: 1 })
  small.put(folder, 'a.txt')
  small.put(folder, 'b.txt')
  small.watch.sync()
  small.event(folder, 'b.txt')
  await small.advance(120_000)
  assert.equal(small.fired.length, 1, '记不全就按改动时间算，b.txt 刚动过，算新增')

  const full = fake({ routines: [routine] })
  full.put(folder, 'a.txt')
  full.put(folder, 'b.txt')
  full.watch.sync()
  full.event(folder, 'b.txt')
  await full.advance(120_000)
  assert.equal(full.fired.length, 0, '记全了就知道它是已有的，不算新增')
})

test('在跑的时候：伙伴这一期做出来的（own 交回来的）不再触发；用户同时放的跑完照常交', async () => {
  let running = false
  let finish = null
  const f = fake({
    routines: [routine],
    running: () => running,
    fire: async (r, list) => {
      f.fired.push({ id: r.id, files: list })
      running = true
      await new Promise((resolve) => { finish = resolve })
      running = false
    },
  })
  f.watch.sync()
  f.drop(folder, '一.docx')
  await f.advance(60_000)
  assert.equal(f.fired.length, 1, '用户新放的先交一次')
  // 这一条在跑：伙伴写回来 7 份，用户又放了一份
  const mine = Array.from({ length: 7 }, (_, i) => f.drop(folder, `自写${i}.md`))
  f.drop(folder, '二.docx')
  f.watch.own('r1', mine)
  finish()
  await new Promise((resolve) => setImmediate(resolve))
  await f.advance(60_000 + 10 * 60_000)
  assert.equal(f.fired.length, 2, '跑完交了用户那份')
  assert.deepEqual(f.fired[1].files.map((one) => one.split('\\').pop()), ['二.docx'], '伙伴自己写的不在里头')
})

test('刚跑完紧接着放的：照常触发（不再有「跑完 3 秒内算伙伴写的」那段）', async () => {
  const f = fake({ routines: [routine] })
  f.watch.sync()
  f.drop(folder, '一.docx')
  await f.advance(60_000)
  assert.equal(f.fired.length, 1)
  await f.advance(1_000)
  f.drop(folder, '二.docx')
  await f.advance(60_000)
  assert.equal(f.fired.length, 2)
  assert.ok(f.fired[1].files[0].endsWith('二.docx'), f.fired[1].files.join(','))
})

// ───────── 0.5.2：只认新增（chokidar 的 ignoreInitial）、文件夹没了 / 收回了的暂停 ─────────

test('关着程序的时候放进来的：起来以后不做（只认盯着期间新增的）', async () => {
  const f = fake({ routines: [routine] })
  f.put(folder, '关着来的1.docx', { mtimeMs: 600_000 })
  f.put(folder, 'sub\\关着来的2.docx', { mtimeMs: 700_000 })
  f.watch.sync()
  assert.equal(f.watch.state('r1'), 'watching', '已有的不当新来的，不在等')
  await f.advance(120_000)
  assert.equal(f.fired.length, 0, '关着时放进去的不会自动做')
})

test('第一次盯这个文件夹：里头已有的不当新文件，不触发', async () => {
  const f = fake({ routines: [routine] })
  f.put(folder, '刚放进去的.docx', { mtimeMs: 999_999 })
  f.watch.sync()
  assert.equal(f.watch.state('r1'), 'watching')
  await f.advance(120_000)
  assert.equal(f.fired.length, 0)
})

test('文件夹不在了：state 是 missing，日志只在变的时候记一行（连着 sync 5 次）；放回原处自动接着盯', () => {
  const f = fake({ routines: [routine] })
  f.vanish(folder)
  f.watch.sync()
  assert.equal(f.watch.state('r1'), 'missing')
  for (let i = 0; i < 4; i++) f.watch.sync()
  assert.equal(f.logs.filter((one) => one.event === 'folder-watch-failed').length, 1)
  f.restore(folder)
  f.watch.sync()
  assert.equal(f.watch.state('r1'), 'watching', '文件夹回来了不用重建，sync 自己接上')
})

test('文件夹收回了（不能看了）：state 是 revoked，只在变的时候记一行；再给了自动接着盯', () => {
  let allowed = true
  const f = fake({ routines: [routine], canWatch: () => allowed })
  f.watch.sync()
  assert.equal(f.watch.state('r1'), 'watching')
  allowed = false
  f.watch.sync()
  assert.equal(f.watch.state('r1'), 'revoked')
  for (let i = 0; i < 4; i++) f.watch.sync()
  assert.equal(f.logs.filter((one) => one.event === 'folder-revoked').length, 1)
  allowed = true
  f.watch.sync()
  assert.equal(f.watch.state('r1'), 'watching', '又给了不用重建，sync 自己接上')
})

test('state：来了新文件在等（waiting）、电脑忙压着（held）、这一条在做（running）；变了才告诉外面一声', async () => {
  let busy = false
  let going = false
  const f = fake({ routines: [routine], busy: () => busy, running: () => going })
  f.watch.sync()
  assert.equal(f.watch.state('r1'), 'watching')
  f.drop(folder, '一.docx')
  assert.equal(f.watch.state('r1'), 'waiting')
  busy = true
  await f.advance(60_000)
  assert.equal(f.watch.state('r1'), 'held', '电脑忙：先压着')
  busy = false
  going = true
  await f.advance(60_000)
  assert.equal(f.watch.state('r1'), 'running', '这一条在做')
  going = false
  await f.advance(60_000)
  assert.equal(f.fired.length, 1)
  assert.equal(f.watch.state('r1'), 'watching')
  assert.equal(f.states.filter((one) => one === 'r1:waiting').length, 1, '状态没变不再吵')
  assert.ok(f.states.includes('r1:held') && f.states.includes('r1:running'))
})

// ───────── 0.5.2：只认新增、交过的改了内容也不算新的 ─────────

test('交过的文件改了内容：不算新来的（只认新增）', async () => {
  const f = fake({ routines: [routine] })
  f.watch.sync()
  const full = f.drop(folder, '一.docx')
  await f.advance(60_000)
  assert.equal(f.fired.length, 1)
  // 改内容：不是新文件
  f.grow(full, 999)
  f.event(folder, '一.docx', 'change')
  await f.advance(120_000)
  assert.equal(f.fired.length, 1, '改过的不是新文件')
})

// ───────── 运行中文件夹没了：认出来、暂停、回来接上（接上时按 ignoreInitial，不补做） ─────────

test('运行中文件夹被删了：状态暂停、记 folder-gone、只记一行', async () => {
  const f = fake({ routines: [routine] })
  f.watch.sync()
  assert.equal(f.watch.state('r1'), 'watching')
  f.vanish(folder)
  f.watch.sync()
  assert.equal(f.watch.state('r1'), 'missing', '文件夹不在了：卡上写「暂停：文件夹不在了」')
  assert.equal(f.logs.filter((one) => one.event === 'folder-gone').length, 1)
  // 再对几遍：还是只记一行
  await f.advance(60_000)
  f.watch.sync()
  f.watch.sync()
  assert.equal(f.logs.filter((one) => one.event === 'folder-gone').length, 1, '只记一行')
})

test('文件夹建回来：自己接上、记 folder-back，里面已有的不补做', async () => {
  const f = fake({ routines: [routine] })
  f.watch.sync()
  f.vanish(folder)
  f.watch.sync()
  // 断开期间用户放进去的（没人在盯，文件系统不通知）
  f.put(folder, '断开期间放的.docx', { mtimeMs: 1_000_500 })
  f.recreate(folder)
  f.watch.sync()
  assert.equal(f.watch.state('r1'), 'watching', '回来了：接着盯')
  assert.equal(f.logs.filter((one) => one.event === 'folder-back').length, 1)
  await f.advance(120_000)
  assert.equal(f.fired.length, 0, '断开期间放进去的不补做')
})

test('两次对账中间删了又建回来：也认得出来（目录标识变了），接上以后不补做', async () => {
  const f = fake({ routines: [routine] })
  f.watch.sync()
  f.vanish(folder)
  f.put(folder, '中间放的.docx', { mtimeMs: 1_001_000 })
  f.recreate(folder)
  f.watch.sync()
  assert.equal(f.logs.filter((one) => one.event === 'folder-gone').length, 1, '认得出断了')
  assert.equal(f.logs.filter((one) => one.event === 'folder-back').length, 1, '认得出回来了')
  assert.equal(f.watch.state('r1'), 'watching')
  await f.advance(120_000)
  assert.equal(f.fired.length, 0, '不补做')
})

test('文件夹没了又回来：断开放的那份不补做；接上以后新放的照做', async () => {
  const f = fake({ routines: [routine] })
  f.watch.sync()
  // 先做一份
  f.drop(folder, '先做的.docx')
  await f.advance(60_000)
  assert.equal(f.fired.length, 1)
  f.vanish(folder)
  f.watch.sync()
  // 断开期间放的两份：一份做过的（改了内容），一份新的
  f.put(folder, '先做的.docx', { mtimeMs: 1_001_000, size: 999 })
  f.put(folder, '新放的.docx', { mtimeMs: 1_001_000 })
  f.recreate(folder)
  f.watch.sync()
  await f.advance(120_000)
  assert.equal(f.fired.length, 1, '断开期间放的不补做')
  // 接上以后新放的：照常触发
  f.drop(folder, '接上以后放的.docx')
  await f.advance(60_000)
  assert.equal(f.fired.length, 2)
  assert.ok(f.fired[1].files.some((one) => one.endsWith('接上以后放的.docx')), f.fired[1].files.join(','))
})

// ───────── 0.5.2：只认新增（chokidar 的 ignoreInitial） ─────────

test('两次对账之间删了又建回来：新文件夹里已有的那份不补做', async () => {
  const f = fake({ routines: [routine] })
  f.watch.sync()
  // 两次对账之间：删了、把文件挪回去、再放进一份新的
  f.vanish(folder)
  f.put(folder, '车辆使用规定.docx', { mtimeMs: 1_000_500, birthtimeMs: 1_000_500 })
  await f.advance(20_000)
  f.recreate(folder)
  f.watch.sync()
  assert.equal(f.logs.filter((one) => one.event === 'folder-gone').length, 1, '认得出断了')
  assert.equal(f.logs.filter((one) => one.event === 'folder-back').length, 1, '认得出回来了')
  await f.advance(120_000)
  assert.equal(f.fired.length, 0, '新文件夹里已有的不补做')
})

test('文件夹不在了到认出来之间放进去的：回来以后也不做', async () => {
  const f = fake({ routines: [routine] })
  f.watch.sync()
  // 两次对账之间：文件夹被挪走，用户往里面放了一份
  f.vanish(folder)
  f.put(folder, '断开期间放的.docx', { mtimeMs: 1_000_500 })
  await f.advance(20_000)
  f.watch.sync()
  f.restore(folder)
  f.watch.sync()
  await f.advance(120_000)
  assert.equal(f.fired.length, 0, '断开期间放的那份不做')
})

test('第一次盯时文件夹里已有的：改了不算新来的（新放进来的照做）', async () => {
  const f = fake({ routines: [routine] })
  f.put(folder, '一开始就有的.docx', { mtimeMs: 900_000, birthtimeMs: 100_000 })
  f.watch.sync()
  f.event(folder, '一开始就有的.docx', 'change')
  f.drop(folder, '新放进来的.docx')
  await f.advance(120_000)
  assert.equal(f.fired.length, 1, '只做新放进来的那份')
  assert.deepEqual(f.fired[0].files.map((one) => basename(one)), ['新放进来的.docx'])
})
