// 伙伴名下的定时任务清单（0.5.2）：每一轮给伙伴带一份现在有哪些；清单变了下一轮多说一句，
// 少了哪几条也说出来（用户删掉的，伙伴下一句就知道，不会自己建回来）。

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { routineNoteLines, routinesNoteText, syncRoutinesNote, notePrompt, failedLetter } from '../../app/routines/routines-note.mjs'
import { botDir, ensureBotsHome } from '../../app/bots/index.mjs'
import { addFolder } from '../../app/bots/folders.mjs'
import { t } from '../../app/copy/copy.mjs'

const delay = (ms) => new Promise((done) => setTimeout(done, ms))

const routine = (id, at, title, enabled = true) => ({ id, at, days: 'daily', task: title, name: title, enabled })

test('清单：一行写清什么时候、做什么、开没开', () => {
  assert.deepEqual(routineNoteLines([routine('r1', '08:00', '看新闻'), routine('r2', '09:00', '写周报', false)]),
    ['每天 08:00 · 看新闻 · 开着', '每天 09:00 · 写周报 · 停了'])
})

test('对一遍：头一回只存下现在的；变了才算有变化，少掉的记下来', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-note-'))
  const file = join(dir, 'desk.note.json')
  try {
    const first = syncRoutinesNote(file, [routine('r1', '08:00', '看新闻')])
    assert.equal(first.changed, false, '头一回没有「变化」')
    assert.deepEqual(first.gone, [])
    // 一样的清单：没有变化
    assert.equal(syncRoutinesNote(file, [routine('r1', '08:00', '看新闻')]).changed, false)
    // 停了：变了
    const stopped = syncRoutinesNote(file, [routine('r1', '08:00', '看新闻', false)])
    assert.equal(stopped.changed, true)
    assert.deepEqual(stopped.gone, [])
    // 删掉一条：变了，并且说清少的是哪条
    const gone = syncRoutinesNote(file, [routine('r2', '09:00', '写周报')])
    assert.equal(gone.changed, true)
    assert.deepEqual(gone.gone, ['每天 08:00 · 看新闻 · 停了'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('给伙伴的那段话：没变只说现在有哪些；变了多说一句；少了的也说出来', () => {
  const lines = routineNoteLines([routine('r1', '08:00', '看新闻')])
  assert.equal(routinesNoteText(lines, { changed: false, gone: [] }), t('routines.noteNow', { list: '每天 08:00 · 看新闻 · 开着' }))
  const changed = routinesNoteText(lines, { changed: true, gone: ['每天 09:00 · 写周报 · 开着'] })
  assert.match(changed, /定时任务有变化/)
  assert.match(changed, /看新闻/)
  assert.match(changed, /写周报/)
  // 一条都没有了也说得出少了哪条
  const none = routinesNoteText([], { changed: true, gone: ['每天 09:00 · 写周报 · 开着'] })
  assert.match(none, /一条都没有/)
  assert.match(none, /写周报/)
})

test('这一轮的话：前面带一份「现在的定时任务」，用分隔线隔清楚（用户那句不是清单的一部分）；清单变了那句也跟着换', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-noteprompt-'))
  const file = join(dir, 'desk.note.json')
  try {
    const first = notePrompt('你好', { file, list: [routine('r1', '08:00', '看新闻')], hint: '（桌伴提示）' })
    assert.match(first, /现在的定时任务/)
    assert.match(first, /看新闻/)
    // 清单只在分隔线前面：用户那句在边界之后，模型不能把它当成清单里某一条的新说明
    const edge = first.indexOf(t('routines.noteEdge'))
    assert.ok(edge > 0, '有分隔线')
    assert.ok(first.indexOf('看新闻') < edge && edge < first.indexOf('你好'), '清单在分隔线前，用户那句在后')
    assert.match(first, /你好$/)
    // 清单没变：不带「有变化」
    const same = notePrompt('你好', { file, list: [routine('r1', '08:00', '看新闻')], hint: '（桌伴提示）' })
    assert.doesNotMatch(same, /定时任务有变化/)
    // 少了一条：带那句，还说清少的是哪条
    const less = notePrompt('每天 23:11 删旧稿', { file, list: [], hint: '（桌伴提示）' })
    assert.match(less, /定时任务有变化/)
    assert.match(less, /用户删掉了/)
    assert.match(less, /看新闻/)
    // 用户那句照旧在分隔线后面：它不该被当成「清单里那条的说明改了」
    assert.ok(less.indexOf(t('routines.noteEdge')) < less.indexOf('删旧稿'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('这一期没做成：也给用户一封信，说清没做成、为什么', () => {
  const letter = failedLetter({ routine: { name: '早报', task: '出一期早报' }, run: { text: '连不上模型服务', day: '2026-12-13' } })
  assert.match(letter.text, /早报/)
  assert.match(letter.text, /没做成/)
  assert.match(letter.text, /连不上模型服务/)
  assert.equal(letter.from, t('bots.wire.routineFrom', { name: '早报' }))
  assert.equal(letter.said, '连不上模型服务', '界面上写的是原因')
})

// 侧栏那一块是一次拼出来的：拼的时候抛错，定时任务、能看的文件夹、资料就整块空着
test('有「来了新文件就做」的伙伴：侧栏照样拼得出来，那一行带文件夹名', async (ctx) => {
  let wireBots = null
  try { ({ wireBots } = await import('../../app/task/bots-wire.mjs')) } catch { wireBots = null }
  if (!wireBots) return ctx.skip('这台机器没装依赖（ws），接不了线')
  const { addFolder } = await import('../../app/bots/folders.mjs')
  const { botDir } = await import('../../app/bots/index.mjs')
  const root = mkdtempSync(join(tmpdir(), 'sidemate-sidewire-'))
  // 给伙伴的文件夹不能在桌伴自己的数据根里：另起一个
  const outside = mkdtempSync(join(tmpdir(), 'sidemate-sidewire-user-'))
  ensureBotsHome(root)
  let botHost = null
  try {
    const wired = wireBots({
      root,
      currentFile: join(root, 'bots.json'),
      model: () => ({ ok: true }),
      runTask: () => ({ done: Promise.resolve({ status: 'done' }) }),
      runner: () => null,
      log: () => {},
    })
    botHost = wired.botHost
    const folder = join(outside, '录音稿')
    mkdirSync(folder, { recursive: true })
    assert.equal(addFolder(botDir(root, 'desk'), folder, { root }).ok, true)
    botHost.routines.add('desk', { task: '整理成会议纪要', folder })
    const side = wired.botList.side('desk')
    assert.equal(side.routines.length, 1)
    assert.equal(side.routines[0].folderName, '录音稿')
  } finally {
    try { await botHost?.stop?.() } catch { /* 收场收不干净就算了 */ }
    rmSync(root, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  }
})

test('每一轮都给这个伙伴带一份「现在的定时任务」；清单变了下一轮多说一句', async (ctx) => {
  let wireBots = null
  try { ({ wireBots } = await import('../../app/task/bots-wire.mjs')) } catch { wireBots = null }
  if (!wireBots) return ctx.skip('这台机器没装依赖（ws），接不了线')
  const root = mkdtempSync(join(tmpdir(), 'sidemate-notewire-'))
  ensureBotsHome(root)
  const seen = []
  let botHost = null
  try {
    const wired = wireBots({
      root,
      currentFile: join(root, 'bots.json'),
      model: () => ({ ok: true }),
      runTask: () => ({ done: Promise.resolve({ status: 'done' }) }),
      runner: () => null,
      log: () => {},
    })
    botHost = wired.botHost
    const routine = botHost.routines.add('desk', { task: '看新闻', at: '08:00', days: 'daily' })
    const run = botHost.wrapRunTask((options) => { seen.push(options); return { done: Promise.resolve({ status: 'done' }) } })
    const workspace = join(root, 'bots', 'desk', 'files')
    run({ workspace, prompt: '你好' })
    assert.match(seen[0].prompt, /现在的定时任务/, '每一轮都带着清单')
    assert.match(seen[0].prompt, /看新闻/)
    assert.match(seen[0].prompt, /你好/, '用户那句还在')
    // 清单没变：这一轮不带「有变化」
    run({ workspace, prompt: '再说一句' })
    assert.doesNotMatch(seen[1].prompt, /定时任务有变化/)
    // 用户在侧栏删了：下一轮带那句，还说清少的是哪条
    botHost.routines.remove(routine.id)
    run({ workspace, prompt: '我有哪些定时任务' })
    assert.match(seen[2].prompt, /定时任务有变化/)
    assert.match(seen[2].prompt, /用户删掉了/)
    assert.match(seen[2].prompt, /看新闻/)
  } finally {
    try { await botHost?.stop?.() } catch { /* 收场收不干净就算了 */ }
    rmSync(root, { recursive: true, force: true })
  }
})

// 侧栏的「试一次」：接线那头只跑这个伙伴自己的例行，马上跑一期、进运行记录（手动跑的不吃掉当天到点的那次）
test('侧栏「试一次」：runRoutineNow 只认这个伙伴自己的，马上跑一期、进运行记录', async (ctx) => {
  let wireBots = null
  try { ({ wireBots } = await import('../../app/task/bots-wire.mjs')) } catch { wireBots = null }
  if (!wireBots) return ctx.skip('这台机器没装依赖（ws），接不了线')
  const root = mkdtempSync(join(tmpdir(), 'sidemate-runnow-'))
  ensureBotsHome(root)
  const runs = []
  let botHost = null
  try {
    const wired = wireBots({
      root,
      currentFile: join(root, 'bots.json'),
      model: () => ({ ok: true }),
      runTask: () => { runs.push(1); return { done: Promise.resolve({ status: 'done' }) } },
      runner: () => null,
      log: () => {},
    })
    botHost = wired.botHost
    const routine = botHost.routines.add('desk', { task: '看新闻', at: '23:59', days: 'daily' })
    assert.equal(wired.botList.runRoutineNow('news', routine.id), false, '别人的不跑')
    assert.equal(wired.botList.runRoutineNow('desk', 'r_没有这条'), false, '没有这条不跑')
    assert.equal(wired.botList.runRoutineNow('desk', routine.id), true)
    for (let i = 0; i < 200 && runs.length < 1; i += 1) await delay(5)
    assert.equal(runs.length, 1, '马上按这条跑了一期')
    // 假任务被调到时这一期还在收尾（running）：等它收完再看记录
    for (let i = 0; i < 200 && botHost.routines.lastRun(routine.id)?.status === 'running'; i += 1) await delay(5)
    assert.equal(botHost.routines.lastRun(routine.id).status, 'done', '进运行记录')
  } finally {
    try { await botHost?.stop?.() } catch { /* 收场收不干净就算了 */ }
    rmSync(root, { recursive: true, force: true })
  }
})

test('侧栏「试一次」：盯的文件夹删掉了就不跑（12-15 x8a：原来照跑，后台伙伴到处翻找）', async (ctx) => {
  let wireBots = null
  try { ({ wireBots } = await import('../../app/task/bots-wire.mjs')) } catch { wireBots = null }
  if (!wireBots) return ctx.skip('这台机器没装依赖（ws），接不了线')
  const root = mkdtempSync(join(tmpdir(), 'sidemate-runnow-gone-'))
  ensureBotsHome(root)
  const runs = []
  let botHost = null
  try {
    const wired = wireBots({
      root,
      currentFile: join(root, 'bots.json'),
      model: () => ({ ok: true }),
      runTask: () => { runs.push(1); return { done: Promise.resolve({ status: 'done' }) } },
      runner: () => null,
      log: () => {},
    })
    botHost = wired.botHost
    // 盯的文件夹放在数据根外面（根里面的算伙伴自己的，加不进来）；名字用英文：这台机器的 node 24 rmSync 删不掉中文名的文件夹
    const outside = mkdtempSync(join(tmpdir(), 'sidemate-runnow-out-'))
    const inbox = join(outside, 'inbox')
    mkdirSync(inbox, { recursive: true })
    addFolder(botDir(root, 'desk'), inbox, { root })
    const routine = botHost.routines.add('desk', { task: '来了新文件就写摘要', folder: inbox })
    rmSync(inbox, { recursive: true, force: true })
    assert.equal(wired.botList.runRoutineNow('desk', routine.id), false, '文件夹不在了：不跑')
    await delay(50)
    assert.equal(runs.length, 0, '一期都没起')
  } finally {
    try { await botHost?.stop?.() } catch { /* 收场收不干净就算了 */ }
    rmSync(root, { recursive: true, force: true })
  }
})
test('后台那一期：写自己资料里的（模型多带了升权）照放；资料外面没放行过的照拒；桌伴的记录照拒（12-16 x10b）', async (ctx) => {
  let wireBots = null
  try { ({ wireBots } = await import('../../app/task/bots-wire.mjs')) } catch { wireBots = null }
  if (!wireBots) return ctx.skip('这台机器没装依赖（ws），接不了线')
  const root = mkdtempSync(join(tmpdir(), 'sidemate-bg-allow-'))
  ensureBotsHome(root)
  let seen = null
  let botHost = null
  try {
    const wired = wireBots({
      root,
      currentFile: join(root, 'bots.json'),
      model: () => ({ ok: true }),
      runTask: (options) => { seen = options; return { done: Promise.resolve({ status: 'done' }) } },
      runner: () => null,
      log: () => {},
    })
    botHost = wired.botHost
    const routine = botHost.routines.add('desk', { task: '写个摘要', at: '23:59', days: 'daily' })
    assert.equal(wired.botList.runRoutineNow('desk', routine.id), true)
    for (let i = 0; i < 200 && !seen; i += 1) await delay(5)
    assert.ok(seen && typeof seen.allow === 'function', '后台那一期带着放行检查')
    const work = join(botDir(root, 'desk'), 'files')
    assert.equal(seen.allow({ tool: 'write', target: join(work, 'scheduled', 'r1', 'summary.md'), outside: false }), true, '自己资料里的照放')
    assert.equal(seen.allow({ tool: 'write', target: 'scheduled\\r1\\summary.md', outside: false }), true, '相对路径按资料算')
    assert.equal(seen.allow({ tool: 'write', target: join(root, 'elsewhere', 'a.md'), outside: true }), false, '资料外面没放行过的照拒')
    assert.equal(seen.allow({ tool: 'write', target: join(botDir(root, 'desk'), 'grants.json'), outside: true }), false, '桌伴的记录照拒')
  } finally {
    try { await botHost?.stop?.() } catch { /* 收场收不干净就算了 */ }
    rmSync(root, { recursive: true, force: true })
  }
})