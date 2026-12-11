// 给 bot 的四个例行工具：定义的形状、建好当场跑一次、bot 之间互相看不见、参数不对回 isError。

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createRoutines } from '../../app/routines/engine.mjs'
import { createRoutineTools, routineTools } from '../../app/routines/tools.mjs'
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
  return { engine, ran, callRoutineTool, clean }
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
})

test('add_routine：建好并当场跑一次，回话带那一行和 id', async () => {
  const box = make()
  try {
    const reply = await box.callRoutineTool('botA', 'add_routine', { task: '看 AI 行业新闻', at: '08:00', days: 'daily' })
    assert.equal(reply.isError, undefined)
    assert.match(reply.text, /^建好了：每天 08:00 · 看 AI 行业新闻（id r_\d{8}_[a-z0-9]+）。下一次到点：\d{1,2} 月 \d{1,2} 日 08:00$/)
    await sleep(50)
    assert.equal(box.ran.length, 1, '建好当场先跑一次')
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

test('别的伙伴名下的定时任务：叫得出名字就按伙伴分开说几条（12-10 r9）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-routools-named-'))
  const engine = createRoutines({ dir, now: () => at(2026, 12, 7, 7, 0), run: async () => ({ text: '做完了' }) })
  const names = { desk: '桌伴', news: '新闻' }
  const { callRoutineTool } = createRoutineTools(engine, { nameOf: (id) => names[id] || '' })
  try {
    await callRoutineTool('desk', 'add_routine', { task: '提醒交周报', at: '08:00', days: [1], run_now: false })
    await callRoutineTool('news', 'add_routine', { task: '看新闻', at: '09:00', days: 'daily', run_now: false })
    await callRoutineTool('news', 'add_routine', { task: '看政策', at: '10:00', days: 'weekdays', run_now: false })
    const text = (await callRoutineTool('writer', 'list_routines', {})).text
    assert.equal(text, `${t('routines.noneListed')}\n${t('routines.othersNamed', { list: `${t('routines.othersItem', { name: '桌伴', count: 1 })}${t('routines.othersSep')}${t('routines.othersItem', { name: '新闻', count: 2 })}` })}`)
    // 叫不出名字（伙伴被删了）就只说总数
    const bare = createRoutineTools(engine, { nameOf: () => '' })
    assert.equal((await bare.callRoutineTool('writer', 'list_routines', {})).text, `${t('routines.noneListed')}\n${t('routines.othersHave', { count: 3 })}`)
  } finally {
    engine.stop()
    rmSync(dir, { recursive: true, force: true })
  }
})
