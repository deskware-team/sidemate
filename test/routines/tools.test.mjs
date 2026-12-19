// 给 bot 的四个例行工具：定义的形状、建好当场跑一次、bot 之间互相看不见、参数不对回 isError。

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createRoutines } from '../../app/routines/engine.mjs'
import { createRoutineTools, routineTools, watchLines } from '../../app/routines/tools.mjs'
import { t } from '../../app/copy/copy.mjs'

function at(year, month, day, hour, minute) {
  return new Date(year, month - 1, day, hour, minute, 0, 0).getTime()
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function make() {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-routools-'))
  const ran = []
  const engine = createRoutines({
    dir,
    now: () => at(2026, 12, 7, 7, 0),
    run: async (routine, info) => {
      ran.push({ routine, info })
      return { text: '做完了' }
    },
  })
  const { callRoutineTool } = createRoutineTools(engine)
  const clean = () => {
    engine.stop()
    rmSync(dir, { recursive: true, force: true })
  }
  return { dir, engine, ran, callRoutineTool, clean }
}

test('routineTools：四个工具，带说明和参数表', () => {
  const tools = routineTools()
  assert.deepEqual(tools.map((one) => one.name), ['list_routines', 'add_routine', 'update_routine', 'remove_routine'])
  for (const one of tools) {
    assert.equal(typeof one.description, 'string')
    assert.ok(one.description.length > 10)
    assert.equal(one.inputSchema.type, 'object')
  }
  const add = tools.find((one) => one.name === 'add_routine')
  // 0.5.1 起 at / days 不是必填：「来了新文件就做」的给 folder（引擎那头核：两样都没有就报没给时间）
  assert.deepEqual(add.inputSchema.required, ['task'])
  assert.ok(add.inputSchema.properties.folder)
  assert.ok(add.description.includes('folder'))
  // 说明里把规矩写给了模型：用户说了才建、看出重复先问、task 写完整
  assert.ok(add.description.includes('先问用户'))
  assert.ok(add.description.includes('看不到现在这段对话'))
  // 只做一次（12-17）：几分钟后、某天某时用 in_minutes / once_at；每个整点、每月某天这类照实说还做不了，不拆成好几条
  assert.ok(add.inputSchema.properties.in_minutes && add.inputSchema.properties.once_at)
  assert.ok(add.description.includes('in_minutes') && add.description.includes('还做不了') && add.description.includes('别拆成好几条'))
  // run_now 的说明写清了默认不跑、要马上看一期怎么办
  assert.ok(add.inputSchema.properties.run_now.description.includes('试一次'))
})

test('list_routines：老记录里的 blocked（0.5.2 之前的「卡住了」）照旧说得出，当成做成了', async () => {
  const box = make()
  try {
    await box.callRoutineTool('botA', 'add_routine', { task: '看 AI 行业新闻', at: '08:00', days: 'daily' })
    const id = box.engine.list('botA')[0].id
    // 以前记的一行「卡住了」：照旧显示得出来，当成做好了
    const row = { runId: 'rn_old', routineId: id, botId: 'botA', day: '2026-12-06', startedAt: at(2026, 12, 6, 8, 0), endedAt: at(2026, 12, 6, 8, 1), status: 'blocked', text: '' }
    writeFileSync(join(box.dir, 'runs.jsonl'), `${JSON.stringify(row)}\n`, 'utf8')
    const reply = await box.callRoutineTool('botA', 'list_routines', {})
    assert.ok(reply.text.includes(t('routines.lastDone', { day: '2026-12-06' })), reply.text)
  } finally {
    box.clean()
  }
})

test('list_routines：runs.jsonl 中间夹一条坏 runId（toString/valueOf 都是 null），照样列得出两条、上次跑得怎样也对', async () => {
  const box = make()
  try {
    await box.callRoutineTool('botA', 'add_routine', { task: '看 AI 行业新闻', at: '08:00', days: 'daily' })
    await box.callRoutineTool('botA', 'add_routine', { task: '整理下载文件夹', at: '09:00', days: 'daily' })
    const [one, two] = box.engine.list('botA')
    const good = (runId, routineId, day) => JSON.stringify({ runId, routineId, botId: 'botA', day, startedAt: at(2026, 12, 6, 8, 0), endedAt: at(2026, 12, 6, 8, 1), status: 'done', text: '' })
    const bad = JSON.stringify({ runId: { toString: null, valueOf: null }, routineId: one.id, botId: 'botA', day: '2026-12-01', startedAt: at(2026, 12, 6, 9, 0), status: 'failed' })
    writeFileSync(join(box.dir, 'runs.jsonl'), `${good('rn_a', one.id, '2026-12-05')}\n${bad}\n${good('rn_b', two.id, '2026-12-06')}\n`, 'utf8')
    const reply = await box.callRoutineTool('botA', 'list_routines', {})
    assert.equal(reply.isError, undefined, reply.text)
    assert.ok(reply.text.includes(one.id) && reply.text.includes(two.id), reply.text)
    assert.ok(reply.text.includes(t('routines.lastDone', { day: '2026-12-05' })), reply.text)
    assert.ok(reply.text.includes(t('routines.lastDone', { day: '2026-12-06' })), reply.text)
    assert.equal(box.engine.runsOf(one.id).length, 1)
    assert.equal(box.engine.lastRun(two.id).runId, 'rn_b')
  } finally {
    box.clean()
  }
})

test('add_routine：建好不当场跑，回话带下一次到点的时间', async () => {
  const box = make()
  try {
    const reply = await box.callRoutineTool('botA', 'add_routine', { task: '看 AI 行业新闻', at: '08:00', days: 'daily' })
    assert.equal(reply.isError, undefined)
    assert.match(reply.text, /^建好了：每天 08:00 · 看 AI 行业新闻（id r_\d{8}_[a-z0-9]+）。下一次到点：\d{1,2} 月 \d{1,2} 日 08:00$/)
    await sleep(50)
    assert.equal(box.ran.length, 0, '建好不当场跑，等下一次到点')
  } finally {
    box.clean()
  }
})

test('add_routine：run_now 给 true 才当场跑一次', async () => {
  const box = make()
  try {
    const reply = await box.callRoutineTool('botA', 'add_routine', { task: '看 AI 行业新闻', at: '08:00', days: 'daily', run_now: true })
    assert.equal(reply.isError, undefined)
    assert.match(reply.text, /下一次到点：\d{1,2} 月 \d{1,2} 日 08:00$/)
    await sleep(50)
    assert.equal(box.ran.length, 1, '明确说了当场跑才跑')
    const routine = box.engine.list('botA')[0]
    assert.equal(box.ran[0].routine.id, routine.id)
    assert.equal(box.engine.lastRun(routine.id).status, 'done')
  } finally {
    box.clean()
  }
})

test('add_routine / update_routine：可以带个给人看的短名字（name），侧栏卡上写它', async () => {
  const box = make()
  try {
    const add = routineTools().find((one) => one.name === 'add_routine')
    assert.equal(add.inputSchema.properties.name.type, 'string')
    assert.ok(!add.inputSchema.required.includes('name'), '可不给')
    assert.ok(routineTools().find((one) => one.name === 'update_routine').inputSchema.properties.name)
    const reply = await box.callRoutineTool('botA', 'add_routine', { name: 'AI 新闻早报', task: '每天早上 7:30 给用户出一期 AI 新闻……', at: '07:30', days: 'daily', run_now: false })
    assert.match(reply.text, /^建好了：每天 07:30 · AI 新闻早报（id /)
    const id = box.engine.list('botA')[0].id
    assert.equal(box.engine.get(id).name, 'AI 新闻早报')
    await box.callRoutineTool('botA', 'update_routine', { id, name: '早报' })
    assert.equal(box.engine.get(id).name, '早报')
    await box.callRoutineTool('botA', 'update_routine', { id, at: '08:00' })
    assert.equal(box.engine.get(id).name, '早报', '没给 name 不动它')
  } finally {
    box.clean()
  }
})

test('add_routine：run_now 给 false 不当场跑', async () => {
  const box = make()
  try {
    const reply = await box.callRoutineTool('botA', 'add_routine', { task: '看新闻', at: '08:00', days: 'daily', run_now: false })
    assert.match(reply.text, /^建好了：/)
    await sleep(50)
    assert.equal(box.ran.length, 0)
  } finally {
    box.clean()
  }
})

test('update_routine：run_now 给 true 才马上按这条跑一期（默认不跑）', async () => {
  const box = make()
  try {
    await box.callRoutineTool('botA', 'add_routine', { task: '看新闻', at: '08:00', days: 'daily' })
    const id = box.engine.list('botA')[0].id
    await box.callRoutineTool('botA', 'update_routine', { id, at: '07:30' })
    await sleep(50)
    assert.equal(box.ran.length, 0, '不给 run_now 不跑')
    const again = await box.callRoutineTool('botA', 'update_routine', { id, run_now: true })
    assert.equal(again.isError, undefined)
    await sleep(50)
    assert.equal(box.ran.length, 1, '给了 run_now 马上跑一期')
    assert.equal(box.ran[0].routine.id, id)
    await box.callRoutineTool('botA', 'update_routine', { id, run_now: false })
    await sleep(50)
    assert.equal(box.ran.length, 1, '传 false 也不跑')
  } finally {
    box.clean()
  }
})

test('update_routine：工具表里有 run_now，说明里写清改了哪条照实说、用户没提到的不动', () => {
  const update = routineTools().find((one) => one.name === 'update_routine')
  assert.ok(update.inputSchema.properties.run_now, '有 run_now')
  assert.ok(update.inputSchema.properties.run_now.description.includes('默认不跑'))
  assert.ok(update.description.includes('照实说'), '改了哪条照实说')
  assert.ok(update.description.includes('不要动'), '用户没提到的不要动')
})

test('定时任务那几段话：这类时间照实说做不了（不绕成每天）、后台删文件说清做不完、试一次和 run_now 一起给', () => {
  const rules = t('bots.agentsCommon')
  assert.match(rules, /现在还做不了/, '这类时间：照实说做不了')
  assert.match(rules, /做不到/, '说做不到')
  // 不绕成「每个工作日 + 提醒完自己删」，也不给名字加后缀
  assert.equal(rules.includes('每个工作日'), false, '不绕成每个工作日')
  assert.equal(rules.includes('（只要一次）'), false, '不加后缀')
  assert.equal(rules.includes('他自己去侧栏删'), false, '不让他自己去删')
  assert.match(rules, /后台/, '后台那期没人点允许')
  assert.match(rules, /做不完/, '说清这条自己做不完')
  assert.match(rules, /『试一次』/, '叫用户点试一次')
  assert.match(rules, /run_now/, '也给了 run_now 这条路')
  // 新闻那句 HEARTBEAT_OK 只用在定时任务到点跑的那一期，收信那一轮不这么回
  assert.match(t('bots.news.role'), /定时任务到点跑的那一期/)
})

test('add_routine：参数不对回 isError 和中文', async () => {
  const box = make()
  try {
    const bad = await box.callRoutineTool('botA', 'add_routine', { task: '看新闻', at: '25:00', days: 'daily' })
    assert.equal(bad.isError, true)
    assert.match(bad.text, /时间/)
    const badDays = await box.callRoutineTool('botA', 'add_routine', { task: '看新闻', at: '08:00', days: '哪天' })
    assert.equal(badDays.isError, true)
    assert.match(badDays.text, /days/)
    assert.equal(box.engine.list().length, 0, '没建进去')
  } finally {
    box.clean()
  }
})

test('list_routines：每条一行，有 id、那句话、开没开、上次跑得怎样', async () => {
  const box = make()
  try {
    assert.equal((await box.callRoutineTool('botA', 'list_routines', {})).text, t('routines.noneListed'))
    const routine = box.engine.add('botA', { task: '看 AI 行业新闻', at: '08:00', days: 'daily' })
    await box.engine.runNow(routine.id)
    const reply = await box.callRoutineTool('botA', 'list_routines', {})
    assert.equal(reply.isError, undefined)
    assert.equal(reply.text, `${routine.id} · 每天 08:00 · 看 AI 行业新闻 · 开着 · 上次：做成（2026-12-07）`)
    // 停用了写停了
    box.engine.update(routine.id, { enabled: false })
    const stopped = await box.callRoutineTool('botA', 'list_routines', {})
    assert.ok(stopped.text.includes('停了'))
  } finally {
    box.clean()
  }
})

test('list_routines：上次没成成的，带上原因；没跑过的说还没跑过', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-routools-fail-'))
  const engine = createRoutines({ dir, now: () => at(2026, 12, 7, 7, 0), run: async () => ({ error: '连不上模型服务' }) })
  const { callRoutineTool } = createRoutineTools(engine)
  try {
    const routine = engine.add('botA', { task: '看新闻', at: '08:00', days: 'daily' })
    await engine.runNow(routine.id)
    const text = (await callRoutineTool('botA', 'list_routines', {})).text
    assert.match(text, /上次：没做成（2026-12-07）：连不上模型服务/, text)
    // 没跑过的那一条：说还没跑过
    const other = engine.add('botA', { task: '写周报', at: '09:00', days: 'daily' })
    const two = (await callRoutineTool('botA', 'list_routines', {})).text
    assert.ok(two.includes(t('routines.lastNever')), two)
    assert.ok(two.includes('看新闻') && two.includes('写周报'), '名字和时间都写上')
  } finally {
    engine.stop()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('bot 之间互相看不见：list 空着，改和删都当没有这条', async () => {
  const box = make()
  try {
    const reply = await box.callRoutineTool('botA', 'add_routine', { task: '起草周报', at: '09:00', days: [1], run_now: false })
    const id = box.engine.list('botA')[0].id
    // bot B 看不到内容，只知道别的伙伴名下还有几条（别跟用户说成一条都没有，12-10 r8）
    assert.equal((await box.callRoutineTool('botB', 'list_routines', {})).text, `${t('routines.noneListed')}\n${t('routines.othersHave', { count: 1 })}`)
    assert.doesNotMatch((await box.callRoutineTool('botB', 'list_routines', {})).text, /起草周报/)
    // bot B 改不了、删不掉
    const update = await box.callRoutineTool('botB', 'update_routine', { id, at: '10:00' })
    assert.equal(update.isError, true)
    assert.equal(update.text, t('routines.notFound'))
    const remove = await box.callRoutineTool('botB', 'remove_routine', { id })
    assert.equal(remove.isError, true)
    assert.equal(remove.text, t('routines.notFound'))
    // bot A 自己改得了
    const own = await box.callRoutineTool('botA', 'update_routine', { id, at: '10:00' })
    assert.match(own.text, /^改好了：每周一 10:00 · 起草周报/)
    assert.equal(box.engine.get(id).at, '10:00')
    // 不存在的 id 也是没有这条
    const ghost = await box.callRoutineTool('botA', 'remove_routine', { id: 'r_20990101_zzzz' })
    assert.equal(ghost.isError, true)
    assert.equal(ghost.text, t('routines.notFound'))
  } finally {
    box.clean()
  }
})

test('update_routine：改内容、停用、重新开；参数不对回 isError', async () => {
  const box = make()
  try {
    const routine = box.engine.add('botA', { task: '看新闻', at: '08:00', days: 'daily' })
    const stop = await box.callRoutineTool('botA', 'update_routine', { id: routine.id, enabled: false })
    assert.match(stop.text, /^改好了：每天 08:00 · 看新闻（id /)
    assert.equal(box.engine.get(routine.id).enabled, false)
    await box.callRoutineTool('botA', 'update_routine', { id: routine.id, enabled: true })
    assert.equal(box.engine.get(routine.id).enabled, true)
    const bad = await box.callRoutineTool('botA', 'update_routine', { id: routine.id, at: '几点' })
    assert.equal(bad.isError, true)
    assert.match(bad.text, /时间/)
    assert.equal(box.engine.get(routine.id).at, '08:00', '没改坏')
  } finally {
    box.clean()
  }
})

test('remove_routine：删掉了；不认的工具名回 isError', async () => {
  const box = make()
  try {
    const routine = box.engine.add('botA', { task: '看新闻', at: '08:00', days: 'daily' })
    const reply = await box.callRoutineTool('botA', 'remove_routine', { id: routine.id })
    assert.equal(reply.isError, undefined)
    assert.equal(reply.text, '删掉了：每天 08:00 · 看新闻')
    assert.equal(box.engine.list().length, 0)
    const unknown = await box.callRoutineTool('botA', 'fly_routine', {})
    assert.equal(unknown.isError, true)
    assert.match(unknown.text, /没有这个工具/)
  } finally {
    box.clean()
  }
})

test('add_routine：一个 bot 最多 20 件，超了回 isError 和中文', async () => {
  const box = make()
  try {
    for (let i = 0; i < 20; i += 1) {
      const reply = await box.callRoutineTool('botA', 'add_routine', { task: `做事${i}`, at: '08:00', days: 'daily', run_now: false })
      assert.equal(reply.isError, undefined, reply.text)
    }
    const over = await box.callRoutineTool('botA', 'add_routine', { task: '再多一件', at: '09:00', days: 'daily', run_now: false })
    assert.equal(over.isError, true)
    assert.match(over.text, /20/)
    assert.equal(box.engine.list('botA').length, 20, '没建进去')
  } finally {
    box.clean()
  }
})

test('list_routines 后面接的那段：盯文件夹的几条现在盯成什么样、最近一期做了哪几份', () => {
  const list = [{ id: 'r1', botId: 'botA', task: '整理成纪要', folder: 'D:\\录音稿', enabled: true }]
  const text = watchLines(list, {
    stateOf: () => 'missing',
    lastRunOf: () => ({ day: '2026-12-15', startedAt: at(2026, 12, 15, 0, 58) }),
    lastFireOf: () => ({ at: 0, files: ['D:\\录音稿\\年终表彰名单.docx', 'D:\\录音稿\\一月值班表.docx'] }),
  })
  assert.match(text, /r1 · 暂停：文件夹不在了/, text)
  assert.match(text, /最近一期：12 月 15 日 00:58，做了 2 份（年终表彰名单.docx、一月值班表.docx）/, text)
  // 一期都没做过：说还没做过；在盯的时候说在盯着哪个文件夹
  const none = watchLines(list, { stateOf: () => 'watching' })
  assert.match(none, /盯着『录音稿』/, none)
  assert.match(none, /最近一期：还没做过/, none)
  // 不是按文件夹做的那些：不带盯的状态
  assert.equal(watchLines([{ id: 'r2', botId: 'botA', task: '看新闻', at: '08:00' }], { stateOf: () => 'watching' }), '')
})

test('list_routines 的说明里写清：问定时任务为什么没动，先看状态和记录，别猜', () => {
  const list = routineTools().find((one) => one.name === 'list_routines')
  assert.ok(list.description.includes('别猜'), list.description)
  assert.ok(list.description.includes('为什么没动'), list.description)
})

test('engine 上就带这两个：routineTools() 和 callRoutineTool', async () => {
  const box = make()
  try {
    assert.equal(typeof box.engine.routineTools, 'function')
    assert.equal(typeof box.engine.callRoutineTool, 'function')
    assert.equal(box.engine.routineTools().length, 4)
    const reply = await box.engine.callRoutineTool('botA', 'list_routines', {})
    assert.equal(reply.text, t('routines.noneListed'))
  } finally {
    box.clean()
  }
})

test('别的伙伴名下的定时任务：叫得出名字就按伙伴分开说，名字、什么时候、开没开都写上（12-10 r9）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-routools-named-'))
  const engine = createRoutines({ dir, now: () => at(2026, 12, 7, 7, 0), run: async () => ({ text: '做完了' }) })
  const names = { desk: '桌伴', news: '新闻' }
  const { callRoutineTool } = createRoutineTools(engine, { nameOf: (id) => names[id] || '' })
  try {
    await callRoutineTool('desk', 'add_routine', { task: '提醒交周报', at: '08:00', days: [1], run_now: false })
    await callRoutineTool('news', 'add_routine', { task: '看新闻', at: '09:00', days: 'daily', run_now: false })
    await callRoutineTool('news', 'add_routine', { task: '看政策', at: '10:00', days: 'weekdays', run_now: false })
    const text = (await callRoutineTool('writer', 'list_routines', {})).text
    const sep = t('routines.othersSep')
    const want = `${t('routines.othersItem', { name: '桌伴', list: '每周一 08:00 · 提醒交周报 · 开着' })}${sep}${t('routines.othersItem', { name: '新闻', list: `每天 09:00 · 看新闻 · 开着${sep}工作日 10:00 · 看政策 · 开着` })}`
    assert.equal(text, `${t('routines.noneListed')}\n${t('routines.othersNamed', { list: want })}`)
    // 叫不出名字（伙伴被删了）就只说总数
    const bare = createRoutineTools(engine, { nameOf: () => '' })
    assert.equal((await bare.callRoutineTool('writer', 'list_routines', {})).text, `${t('routines.noneListed')}\n${t('routines.othersHave', { count: 3 })}`)
  } finally {
    engine.stop()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('list_routines：上次那一期被用户停了，写「被停了」（不算没做成）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-routools-stop-'))
  let release = null
  const engine = createRoutines({ dir, now: () => at(2026, 12, 7, 7, 0), run: async () => new Promise((resolve) => { release = () => resolve({ text: '做完了' }) }) })
  const { callRoutineTool } = createRoutineTools(engine)
  try {
    const routine = engine.add('botA', { task: '看新闻', at: '08:00', days: 'daily' })
    const running = engine.runNow(routine.id)
    await sleep(30)
    engine.setCancel(routine.id, () => release())
    assert.ok(engine.stop(routine.id), '停下来了')
    await running
    const text = (await callRoutineTool('botA', 'list_routines', {})).text
    assert.match(text, /被停了（2026-12-07）/, text)
    assert.doesNotMatch(text, /没做成/, '停了不算没做成')
  } finally {
    engine.stop()
    rmSync(dir, { recursive: true, force: true })
  }
})
