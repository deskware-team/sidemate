// 文件夹来了新文件就做（app/routines/folder-watch.mjs、routine.mjs、tools.mjs，0.5.1）
// 盯文件夹用假的 watch / 计时 / stat 走；真 fs.watch 那一条用临时文件夹真放文件。

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { createFolderWatch, ignoredName } from '../../app/routines/folder-watch.mjs'
import { assertRoutineFields, normalizeRoutine, routineLine, routinePrompt, routineWhen } from '../../app/routines/routine.mjs'
import { createRoutines } from '../../app/routines/engine.mjs'
import { t } from '../../app/copy/copy.mjs'

const roots = []
after(() => { for (const dir of roots) rmSync(dir, { recursive: true, force: true }) })
const scratch = () => { const dir = mkdtempSync(join(tmpdir(), 'sidemate-fw-')); roots.push(dir); return dir }

function fake({ routines, canWatch = () => true, running = () => false, busy = () => false }) {
  let clock = 1_000_000
  const timers = []
  const handlers = new Map()
  const files = new Map()
  const fired = []
  const watch = createFolderWatch({
    list: () => routines,
    canWatch,
    running,
    busy,
    fire: async (routine, list) => { fired.push({ id: routine.id, files: list }) },
    now: () => clock,
    watch: (folder, _options, cb) => { handlers.set(folder.toLowerCase(), cb); return { close: () => handlers.delete(folder.toLowerCase()), on() {} } },
    stat: (path) => { const one = files.get(path.toLowerCase()); if (!one) throw new Error('ENOENT'); return { isFile: () => true, mtimeMs: one } },
    setTimer: (fn, ms) => { const one = { fn, at: clock + ms, done: false }; timers.push(one); return one },
    clearTimer: (one) => { if (one) one.done = true },
  })
  return {
    watch,
    fired,
    handlers,
    drop(folder, name) { files.set(join(folder, name).toLowerCase(), clock); handlers.get(folder.toLowerCase())?.('rename', name) },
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
  let busy = true
  const f = fake({ routines: [routine], running: () => busy })
  f.watch.sync()
  f.drop(folder, '一.docx')
  await f.advance(60_000)
  assert.equal(f.fired.length, 0)
  busy = false
  await f.advance(60_000)
  assert.equal(f.fired.length, 1)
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
  const engine = createRoutines({ dir, run: async (r, info) => { runs.push({ id: r.id, files: info.files }); return { text: '好' } }, canWatch: (botId, path) => botId === 'minutes' && path === folder })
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
  await engine.runNow(id, { files: ['D:\\录音稿\\a.txt'] })
  assert.deepEqual(runs, [{ id, files: ['D:\\录音稿\\a.txt'] }])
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
