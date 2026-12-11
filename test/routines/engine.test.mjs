// 例行引擎：存、到点跑、错过补跑、往期。假时钟 + 假 run，定时器是真的但只留几十毫秒。
// 2026-12-04 周五，12-05 周六，12-06 周日，12-07 周一，12-08 周二，12-14 下周一。

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createRoutines } from '../../app/routines/engine.mjs'
import { ROUTINE_OUT } from '../../app/bots/index.mjs'

function at(year, month, day, hour, minute) {
  return new Date(year, month - 1, day, hour, minute, 0, 0).getTime()
}

function clock(start) {
  let current = start
  return { now: () => current, set: (ms) => { current = ms } }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

// 一个引擎一份：假时钟 start，run 记进 ran，handler 决定每次回什么。
// timerMax 平时用默认的 30 分钟，测定时器醒来时才传入小值。
// exists 模拟 bot 的文件夹还在不在（默认都在）。
function make({ start = 0, handler, timerMax, exists } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-routines-'))
  const time = clock(start)
  const ran = []
  const events = []
  const engine = createRoutines({
    dir,
    now: time.now,
    timerMax,
    exists,
    run: async (routine, info) => {
      ran.push({ routine, info })
      if (handler) return handler(routine, info)
      return { text: '做完了' }
    },
    onEvent: (event) => events.push(event),
  })
  const clean = () => {
    engine.stop()
    rmSync(dir, { recursive: true, force: true })
  }
  return { dir, engine, time, ran, events, clean }
}

test('每周一 09:00：周日 23:00 建好，下次到点是周一 09:00，今天不跑', async () => {
  const box = make({ start: at(2026, 12, 6, 23, 0) })
  try {
    box.engine.add('desk', { task: '起草本周周报', at: '09:00', days: [1] })
    box.engine.start()
    assert.equal(box.engine.nextDue().at, at(2026, 12, 7, 9, 0))
    await sleep(60)
    assert.equal(box.ran.length, 0)
  } finally {
    box.clean()
  }
})

test('到点：定时器到时调一次 run，runs.jsonl 里一行 done', async () => {
  const due = at(2026, 12, 7, 9, 0)
  const box = make({ start: due - 30 })
  try {
    const routine = box.engine.add('desk', { task: '起草本周周报', at: '09:00', days: [1] })
    box.engine.start()
    // 快进到刚过 09:00：挂着的定时器几十毫秒后就到
    box.time.set(due + 5)
    await sleep(150)
    assert.equal(box.ran.length, 1)
    assert.equal(box.ran[0].routine.id, routine.id)
    assert.equal(box.ran[0].info.day, '2026-12-07')
    // 放进 bot「资料」里的 定时任务\<id>\<日期>\（不跟它自己的规矩、记忆放一起）
    assert.equal(box.ran[0].info.outputDir, `${ROUTINE_OUT}/${routine.id}/2026-12-07/`)
    assert.ok(box.ran[0].info.runId)
    const rows = box.engine.runsOf(routine.id)
    assert.equal(rows.length, 1, 'running 和最终那行归成一条')
    assert.equal(rows[0].status, 'done')
    assert.equal(rows[0].text, '做完了')
    assert.equal(rows[0].botId, 'desk')
    // 下次推到下周一
    assert.equal(box.engine.nextDue().at, at(2026, 12, 14, 9, 0))
    assert.equal(box.events.length, 1)
    assert.equal(box.events[0].type, 'done')
    assert.equal(box.events[0].run.status, 'done')
  } finally {
    box.clean()
  }
})

test('回答正好是 HEARTBEAT_OK（带空白）记 quiet，事件是 quiet 不是 done', async () => {
  const box = make({ start: at(2026, 12, 7, 8, 0), handler: () => ({ text: '  HEARTBEAT_OK \n' }) })
  try {
    const routine = box.engine.add('desk', { task: '看一眼通知', at: '08:00', days: 'daily' })
    await box.engine.runNow(routine.id)
    const rows = box.engine.runsOf(routine.id)
    assert.equal(rows.length, 1)
    assert.equal(rows[0].status, 'quiet')
    assert.deepEqual(box.events.map((one) => one.type), ['quiet'])
  } finally {
    box.clean()
  }
})

test('回答 HEARTBEAT_OK 加了别的话，算 done', async () => {
  const box = make({ start: at(2026, 12, 7, 8, 0), handler: () => ({ text: 'HEARTBEAT_OK，另外有一条新通知' }) })
  try {
    const routine = box.engine.add('desk', { task: '看一眼通知', at: '08:00', days: 'daily' })
    await box.engine.runNow(routine.id)
    assert.equal(box.engine.runsOf(routine.id)[0].status, 'done')
  } finally {
    box.clean()
  }
})

test('run 抛错记 failed，error 写进 text', async () => {
  const box = make({ start: at(2026, 12, 7, 8, 0), handler: () => { throw new Error('会话起不来') } })
  try {
    const routine = box.engine.add('desk', { task: '看一眼通知', at: '08:00', days: 'daily' })
    await box.engine.runNow(routine.id)
    const row = box.engine.runsOf(routine.id)[0]
    assert.equal(row.status, 'failed')
    assert.equal(row.text, '会话起不来')
    assert.deepEqual(box.events.map((one) => one.type), ['failed'])
  } finally {
    box.clean()
  }
})

test('run 回 blocked 记 blocked', async () => {
  const box = make({ start: at(2026, 12, 7, 8, 0), handler: () => ({ blocked: true, text: '网页要登录' }) })
  try {
    const routine = box.engine.add('desk', { task: '看一眼通知', at: '08:00', days: 'daily' })
    await box.engine.runNow(routine.id)
    const row = box.engine.runsOf(routine.id)[0]
    assert.equal(row.status, 'blocked')
    assert.equal(row.text, '网页要登录')
    assert.deepEqual(box.events.map((one) => one.type), ['blocked'])
  } finally {
    box.clean()
  }
})

test('runNow：马上跑一次，不改下次到点的时间', async () => {
  const box = make({ start: at(2026, 12, 7, 7, 0) })
  try {
    const routine = box.engine.add('desk', { task: '起草周报', at: '09:00', days: [1] })
    box.engine.start()
    assert.equal(box.engine.nextDue().at, at(2026, 12, 7, 9, 0))
    await box.engine.runNow(routine.id)
    assert.equal(box.ran.length, 1)
    // 下次还是今天 09:00，没被这次顶掉
    assert.equal(box.engine.nextDue().at, at(2026, 12, 7, 9, 0))
    const rows = box.engine.runsOf(routine.id)
    assert.equal(rows.length, 1)
    assert.equal(rows[0].status, 'done')
    assert.equal(rows[0].day, '2026-12-07')
  } finally {
    box.clean()
  }
})

test('关机三天再开：catchUp 为真只补跑一次，记成正常的一次', async () => {
  const box = make({ start: at(2026, 12, 4, 7, 55) })
  try {
    const routine = box.engine.add('desk', { task: '看一眼通知', at: '08:00', days: 'daily' })
    box.time.set(at(2026, 12, 4, 8, 0))
    box.engine.start()
    await sleep(50)
    assert.equal(box.ran.length, 1)
    // 三天后（12-07 周一 10:00）才开机
    box.time.set(at(2026, 12, 7, 10, 0))
    box.engine.start()
    await sleep(50)
    assert.equal(box.ran.length, 2, '只补最近那一次')
    const rows = box.engine.runsOf(routine.id)
    assert.equal(rows.filter((one) => one.status === 'done').length, 2)
    assert.equal(rows.some((one) => one.status === 'missed'), false)
    assert.equal(rows[0].note, '错过了，这次补跑')
    // 再对一次账不重复补
    box.engine.start()
    await sleep(30)
    assert.equal(box.engine.runsOf(routine.id).length, 2)
  } finally {
    box.clean()
  }
})

test('关机三天再开：catchUp 为假记一行 missed、发 missed 事件，不跑', async () => {
  const box = make({ start: at(2026, 12, 4, 7, 55) })
  try {
    const routine = box.engine.add('desk', { task: '看一眼通知', at: '08:00', days: 'daily', catchUp: false })
    box.time.set(at(2026, 12, 4, 8, 0))
    box.engine.start()
    await sleep(50)
    assert.equal(box.ran.length, 1)
    box.time.set(at(2026, 12, 7, 10, 0))
    box.engine.start()
    await sleep(50)
    assert.equal(box.ran.length, 1, '没补跑')
    const rows = box.engine.runsOf(routine.id)
    const missed = rows.find((one) => one.status === 'missed')
    assert.equal(missed.day, '2026-12-07')
    assert.equal(missed.note, '到点的时候桌伴没开着')
    assert.deepEqual(box.events.map((one) => one.type), ['done', 'missed'])
    assert.equal(box.events[1].routine.id, routine.id)
  } finally {
    box.clean()
  }
})

test('新建的例行第一次到点没赶上：建好以后到的点照补跑', async () => {
  // 周日 20:00 建「每周一 09:00」，周一 11:00 才开机：09:00 在建好之后，补一次
  const box = make({ start: at(2026, 12, 6, 20, 0) })
  try {
    const routine = box.engine.add('desk', { task: '起草本周周报', at: '09:00', days: [1] })
    box.time.set(at(2026, 12, 7, 11, 0))
    box.engine.start()
    await sleep(50)
    assert.equal(box.ran.length, 1, '补跑一次')
    const rows = box.engine.runsOf(routine.id)
    assert.equal(rows[0].status, 'done')
    assert.equal(rows[0].note, '错过了，这次补跑')
    assert.equal(box.engine.nextDue().at, at(2026, 12, 14, 9, 0))
  } finally {
    box.clean()
  }
})

test('新建的例行第一次到点没赶上：catchUp 为假记一行 missed', async () => {
  const box = make({ start: at(2026, 12, 6, 20, 0) })
  try {
    const routine = box.engine.add('desk', { task: '起草本周周报', at: '09:00', days: [1], catchUp: false })
    box.time.set(at(2026, 12, 7, 11, 0))
    box.engine.start()
    await sleep(50)
    assert.equal(box.ran.length, 0, '不补跑')
    const missed = box.engine.runsOf(routine.id).find((one) => one.status === 'missed')
    assert.equal(missed.day, '2026-12-07')
    assert.equal(missed.note, '到点的时候桌伴没开着')
    assert.equal(box.engine.nextDue().at, at(2026, 12, 14, 9, 0))
  } finally {
    box.clean()
  }
})

test('新建的例行：建好当天的时间点过了才 start，也补跑', async () => {
  // 周一 08:00 建、周一 11:00 才 start：今天的 09:00 在建好之后
  const box = make({ start: at(2026, 12, 7, 8, 0) })
  try {
    const routine = box.engine.add('desk', { task: '起草本周周报', at: '09:00', days: [1] })
    box.time.set(at(2026, 12, 7, 11, 0))
    box.engine.start()
    await sleep(50)
    assert.equal(box.ran.length, 1, '09:00 在建好之后，补跑')
    assert.equal(box.engine.runsOf(routine.id)[0].status, 'done')
  } finally {
    box.clean()
  }
})

test('新建的例行：建好之前就过去的时间点不补，从下一个起算', async () => {
  const box = make({ start: at(2026, 12, 7, 11, 0) })
  try {
    const routine = box.engine.add('desk', { task: '起草本周周报', at: '09:00', days: [1] })
    box.engine.start()
    await sleep(50)
    assert.equal(box.ran.length, 0, '今天的 09:00 在建好之前')
    assert.equal(box.engine.runsOf(routine.id).length, 0)
    assert.equal(box.engine.nextDue().at, at(2026, 12, 14, 9, 0))
  } finally {
    box.clean()
  }
})

test('上一次还没做完又到点：记 missed，不重叠调 run', async () => {
  let release = null
  const gate = new Promise((resolve) => { release = resolve })
  const box = make({
    start: at(2026, 12, 7, 7, 55),
    handler: () => gate.then(() => ({ text: '慢慢做完了' })),
  })
  try {
    const routine = box.engine.add('desk', { task: '看一眼通知', at: '08:00', days: 'daily' })
    box.time.set(at(2026, 12, 7, 8, 0))
    box.engine.start()
    assert.equal(box.ran.length, 1)
    // 第二天 08:00 又到点，第一次还挂着
    box.time.set(at(2026, 12, 8, 8, 0))
    box.engine.start()
    await sleep(30)
    assert.equal(box.ran.length, 1, '没重叠调 run')
    const missed = box.engine.runsOf(routine.id).find((one) => one.status === 'missed')
    assert.equal(missed.note, '上一次还没做完')
    assert.equal(missed.day, '2026-12-08')
    release()
    await sleep(30)
    assert.equal(box.engine.runsOf(routine.id).filter((one) => one.status === 'done').length, 1)
  } finally {
    box.clean()
  }
})

test('同一个 bot 的两件例行：排队一件一件来', async () => {
  let release = null
  const gate = new Promise((resolve) => { release = resolve })
  const box = make({ start: at(2026, 12, 7, 7, 55), handler: () => gate.then(() => ({ text: '做完了' })) })
  try {
    box.engine.add('desk', { task: '看通知', at: '08:00', days: 'daily' })
    box.engine.add('desk', { task: '看行情', at: '08:00', days: 'daily' })
    box.time.set(at(2026, 12, 7, 8, 0))
    box.engine.start()
    assert.equal(box.ran.length, 1, '同一个 bot 一次只跑一件')
    release()
    await sleep(30)
    assert.equal(box.ran.length, 2, '前一件跑完了才跑第二件')
  } finally {
    box.clean()
  }
})

test('不同 bot 的例行：同时跑，不互相挡', async () => {
  let release = null
  const gate = new Promise((resolve) => { release = resolve })
  const box = make({ start: at(2026, 12, 7, 7, 55), handler: () => gate.then(() => ({ text: '做完了' })) })
  try {
    box.engine.add('desk', { task: '看通知', at: '08:00', days: 'daily' })
    box.engine.add('pet', { task: '喂猫', at: '08:00', days: 'daily' })
    box.time.set(at(2026, 12, 7, 8, 0))
    box.engine.start()
    assert.equal(box.ran.length, 2, '不同 bot 可以同时跑')
    release()
    await sleep(30)
    assert.equal(box.ran.length, 2)
  } finally {
    box.clean()
  }
})

test('stop() 以后到点不再调 run', async () => {
  const due = at(2026, 12, 7, 9, 0)
  const box = make({ start: due - 30 })
  try {
    box.engine.add('desk', { task: '做事', at: '09:00', days: 'daily' })
    box.engine.start()
    box.engine.stop()
    box.time.set(due + 5)
    await sleep(150)
    assert.equal(box.ran.length, 0)
  } finally {
    box.clean()
  }
})

test('定时器一次最多等一小段：没到点醒来不跑，再设下一个', async () => {
  // 下次到点在 3 小时后；假时钟往前拤 30 分钟，定时器到段醒一次：还没到点，不跑，又设下一个
  const box = make({ start: at(2026, 12, 7, 9, 0), timerMax: 40 })
  try {
    const routine = box.engine.add('desk', { task: '看一眼通知', at: '12:00', days: 'daily' })
    box.engine.start()
    box.time.set(at(2026, 12, 7, 9, 30))
    await sleep(120)
    assert.equal(box.ran.length, 0, '还没到点，不跑')
    assert.equal(box.engine.nextDue().at, at(2026, 12, 7, 12, 0))
    // 醒来又设了下一个：把假时钟拤过 12:00，等它再醒就跑
    box.time.set(at(2026, 12, 7, 12, 1))
    await sleep(120)
    assert.equal(box.ran.length, 1)
    assert.equal(box.engine.runsOf(routine.id)[0].status, 'done')
  } finally {
    box.clean()
  }
})

test('重建 createRoutines：例行和往期都读得回来', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-routines-'))
  const time = clock(at(2026, 12, 7, 8, 0))
  const ran = []
  try {
    const first = createRoutines({
      dir,
      now: time.now,
      run: async () => { ran.push(1); return { text: '做完了' } },
    })
    const routine = first.add('desk', { task: '起草周报', at: '09:00', days: [1] })
    await first.runNow(routine.id)
    first.stop()
    const second = createRoutines({
      dir,
      now: time.now,
      run: async () => ({ text: '做完了' }),
    })
    assert.equal(second.list().length, 1)
    assert.equal(second.get(routine.id).task, '起草周报')
    assert.deepEqual(second.get(routine.id).days, [1])
    assert.equal(second.lastRun(routine.id).status, 'done')
    assert.equal(second.lastRun(routine.id).runId, first.lastRun(routine.id).runId)
    assert.equal(second.runsOf(routine.id).length, 1)
    // runNow 那次没把下次顶掉，回来还是今天 09:00
    assert.equal(second.nextDue().at, at(2026, 12, 7, 9, 0))
    assert.equal(ran.length, 1)
    second.stop()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('往期：新的在前，limit 取前几条', async () => {
  const box = make({ start: at(2026, 12, 7, 7, 0) })
  try {
    const routine = box.engine.add('desk', { task: '做事', at: '09:00', days: 'daily' })
    box.time.set(at(2026, 12, 7, 7, 0))
    await box.engine.runNow(routine.id)
    box.time.set(at(2026, 12, 7, 7, 30))
    await box.engine.runNow(routine.id)
    box.time.set(at(2026, 12, 7, 7, 45))
    await box.engine.runNow(routine.id)
    const rows = box.engine.runsOf(routine.id)
    assert.equal(rows.length, 3)
    assert.deepEqual(rows.map((one) => one.day), ['2026-12-07', '2026-12-07', '2026-12-07'])
    assert.deepEqual(rows.map((one) => one.startedAt), [
      at(2026, 12, 7, 7, 45),
      at(2026, 12, 7, 7, 30),
      at(2026, 12, 7, 7, 0),
    ], '新的在前')
    assert.equal(box.engine.runsOf(routine.id, { limit: 2 }).length, 2)
    assert.equal(box.engine.lastRun(routine.id).startedAt, at(2026, 12, 7, 7, 45))
  } finally {
    box.clean()
  }
})

test('list 只看这个 bot 的；停用的不排进下次到点', async () => {
  const box = make({ start: at(2026, 12, 7, 7, 0) })
  try {
    box.engine.add('desk', { task: '起草周报', at: '09:00', days: [1] })
    const other = box.engine.add('pet', { task: '喂猫提醒', at: '12:00', days: 'daily' })
    box.engine.add('desk', { task: '看新闻', at: '08:00', days: 'daily', enabled: false })
    assert.deepEqual(box.engine.list('desk').map((one) => one.task), ['起草周报', '看新闻'])
    assert.deepEqual(box.engine.list().length, 3)
    assert.equal(box.engine.get(other.id).botId, 'pet')
    box.engine.start()
    // 停用的不跑：下次到点是 desk 的 09:00，不是停用那条的 08:00
    assert.equal(box.engine.nextDue().routineId, box.engine.list('desk')[0].id)
    assert.equal(box.engine.nextDue().at, at(2026, 12, 7, 9, 0))
  } finally {
    box.clean()
  }
})

test('update 改时间和开关；remove 删掉', async () => {
  const box = make({ start: at(2026, 12, 7, 7, 0) })
  try {
    const routine = box.engine.add('desk', { task: '看新闻', at: '08:00', days: 'daily' })
    box.engine.update(routine.id, { at: '10:30', task: '看行业新闻' })
    const changed = box.engine.get(routine.id)
    assert.equal(changed.at, '10:30')
    assert.equal(changed.task, '看行业新闻')
    box.engine.update(routine.id, { enabled: false })
    assert.equal(box.engine.get(routine.id).enabled, false)
    assert.equal(box.engine.nextDue(), null, '唯一一条停了就没有下次到点')
    box.engine.update(routine.id, { enabled: true })
    assert.equal(box.engine.nextDue().at, at(2026, 12, 7, 10, 30))
    box.engine.remove(routine.id)
    assert.equal(box.engine.get(routine.id), null)
    assert.equal(box.engine.remove(routine.id), null, '再删就没什么可删')
  } finally {
    box.clean()
  }
})

test('写盘失败：例行不停摆，也不重跑', async () => {
  const box = make({ start: at(2026, 12, 7, 7, 55), timerMax: 40 })
  try {
    box.engine.add('desk', { task: '做事', at: '08:00', days: 'daily' })
    // 从此写盘都失败（临时文件那个位置被目录占了）
    mkdirSync(join(box.dir, 'routines.json.tmp'))
    box.time.set(at(2026, 12, 7, 8, 0))
    box.engine.start()
    await sleep(80)
    assert.equal(box.ran.length, 1, '跑了一次')
    assert.ok(box.events.some((one) => one.type === 'error'), '写盘失败报出来了')
    // 再对一次账：不重跑（内存里记着这天跑过了）
    box.engine.start()
    await sleep(60)
    assert.equal(box.ran.length, 1, '不重跑')
    // 定时器还在：第二天照跑
    box.time.set(at(2026, 12, 8, 8, 0))
    await sleep(150)
    assert.equal(box.ran.length, 2, '定时器没停摆')
  } finally {
    box.clean()
  }
})

test('routines.json 坏了：改名留底，不拿空列表盖掉', async () => {
  const box = make({ start: at(2026, 12, 7, 7, 0) })
  try {
    box.engine.add('desk', { task: '看通知', at: '08:00', days: 'daily' })
    writeFileSync(join(box.dir, 'routines.json'), '{"routines": [{"id": "r_1"')
    assert.equal(box.engine.list().length, 0, '坏文件当没有例行')
    const bad = readdirSync(box.dir).filter((one) => one.startsWith('routines.json.bad-'))
    assert.equal(bad.length, 1, '坏文件改名留底了')
    assert.ok(readFileSync(join(box.dir, bad[0]), 'utf8').includes('r_1'), '坏文件里的东西还在')
  } finally {
    box.clean()
  }
})

test('改了时间或者开关：不马上补跑', async () => {
  const box = make({ start: at(2026, 12, 7, 7, 0) })
  try {
    const routine = box.engine.add('desk', { task: '看通知', at: '08:00', days: 'daily' })
    // 10:00 把 08:00 改成 09:00（今天 09:00 已经过了），不该马上补跑
    box.time.set(at(2026, 12, 7, 10, 0))
    box.engine.update(routine.id, { at: '09:00' })
    box.engine.start()
    await sleep(50)
    assert.equal(box.ran.length, 0, '改了时间不补跑')
    // 停用再启用也一样
    const other = box.engine.add('desk', { task: '看行情', at: '11:00', days: 'daily' })
    box.time.set(at(2026, 12, 7, 12, 0))
    box.engine.update(other.id, { enabled: false })
    box.engine.update(other.id, { enabled: true })
    box.engine.start()
    await sleep(50)
    assert.equal(box.ran.length, 0, '改了开关不补跑')
  } finally {
    box.clean()
  }
})

test('系统时间跳到未来又改回来：不会一直不跑到那天', async () => {
  const box = make({ start: at(2026, 12, 7, 7, 0), timerMax: 40 })
  try {
    const routine = box.engine.add('desk', { task: '看通知', at: '08:00', days: 'daily' })
    // lastRuns 里留着将来的时刻（系统时间跳到 2027 又改回来留下的）
    const file = join(box.dir, 'routines.json')
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    saved.lastRuns[routine.id] = at(2027, 6, 1, 8, 5)
    writeFileSync(file, JSON.stringify(saved, null, 2))
    box.time.set(at(2026, 12, 8, 9, 0))
    box.engine.start()
    await sleep(60)
    assert.equal(box.ran.length, 0, '今天 08:00 那次已经过了')
    // 第二天照跑，没一直等到 2027 年
    box.time.set(at(2026, 12, 9, 8, 0))
    await sleep(150)
    assert.equal(box.ran.length, 1, '第二天照跑')
  } finally {
    box.clean()
  }
})

test('周五错过、周一 7:30 开机：补跑不跑，记成错过；周一 8:00 照跑', async () => {
  const box = make({ start: at(2026, 12, 10, 7, 0), timerMax: 40 })
  try {
    const routine = box.engine.add('desk', { task: '看通知', at: '08:00', days: 'weekdays' })
    box.time.set(at(2026, 12, 10, 8, 0))
    box.engine.start()
    await sleep(80)
    assert.equal(box.ran.length, 1, '周四跑了一次')
    // 电脑关到周一 7:30 才开
    box.time.set(at(2026, 12, 14, 7, 30))
    box.engine.start()
    await sleep(80)
    assert.equal(box.ran.length, 1, '快到 8:00 了，不补周五那次')
    const missed = box.engine.runsOf(routine.id).find((one) => one.status === 'missed')
    assert.ok(missed, '记了一行错过')
    assert.equal(missed.day, '2026-12-11', '记的是该跑的那一天')
    // 周一 8:00 照跑
    box.time.set(at(2026, 12, 14, 8, 0))
    await sleep(150)
    assert.equal(box.ran.length, 2, '周一 8:00 照跑')
    const monday = box.engine.runsOf(routine.id).find((one) => one.status === 'done' && one.day === '2026-12-14')
    assert.ok(monday, '周一那次标的是周一')
  } finally {
    box.clean()
  }
})

test('补跑的那次：标它该跑的那一天，不是今天', async () => {
  const box = make({ start: at(2026, 12, 10, 7, 0), timerMax: 40 })
  try {
    const routine = box.engine.add('desk', { task: '看通知', at: '12:00', days: 'weekdays' })
    box.time.set(at(2026, 12, 10, 12, 0))
    box.engine.start()
    await sleep(80)
    assert.equal(box.ran.length, 1, '周四跑了一次')
    // 周一 7:30 开机：下一次到点是 12:00，还早，补周五那次
    box.time.set(at(2026, 12, 14, 7, 30))
    box.engine.start()
    await sleep(80)
    assert.equal(box.ran.length, 2, '补跑周五那次')
    const catchup = box.engine.runsOf(routine.id).find((one) => one.note.includes('补跑'))
    assert.ok(catchup, '补跑那行在')
    assert.equal(catchup.day, '2026-12-11', '标该跑的那一天')
  } finally {
    box.clean()
  }
})

test('bot 的文件夹没了：到点跳过，不跑也不记失败', async () => {
  const box = make({ start: at(2026, 12, 7, 7, 55), timerMax: 40, exists: (botId) => botId !== 'gone' })
  try {
    box.engine.add('gone', { task: '看通知', at: '08:00', days: 'daily' })
    box.engine.add('desk', { task: '看行情', at: '08:00', days: 'daily' })
    box.time.set(at(2026, 12, 7, 8, 0))
    box.engine.start()
    await sleep(80)
    assert.equal(box.ran.length, 1, '只跑还在的那个 bot')
    assert.equal(box.ran[0].routine.botId, 'desk')
    const gone = box.engine.list('gone')[0]
    assert.equal(box.engine.runsOf(gone.id).length, 0, '没记失败')
  } finally {
    box.clean()
  }
})

test('跑到一半关了桌伴：重新开始时记成中断', async () => {
  const box = make({ start: at(2026, 12, 7, 7, 0) })
  try {
    const routine = box.engine.add('desk', { task: '看通知', at: '08:00', days: 'daily' })
    // 上次跑了一半就关了桌伴：文件里留着 running
    writeFileSync(join(box.dir, 'runs.jsonl'), `${JSON.stringify({
      runId: 'rn_old',
      routineId: routine.id,
      botId: 'desk',
      day: '2026-12-07',
      startedAt: at(2026, 12, 7, 7, 0),
      endedAt: null,
      status: 'running',
      text: '',
      files: [],
      note: '',
    })}\n`)
    box.engine.start()
    assert.equal(box.engine.lastRun(routine.id).status, 'interrupted')
    const reply = await box.engine.callRoutineTool('desk', 'list_routines', {})
    assert.ok(reply.text.includes('没跑完'), reply.text)
  } finally {
    box.clean()
  }
})

test('马上跑的那次不吃掉当天正常到点的那次', async () => {
  let release = null
  const gate = new Promise((resolve) => { release = resolve })
  const box = make({ start: at(2026, 12, 7, 7, 59), handler: () => gate.then(() => ({ text: '做完了' })) })
  try {
    const routine = box.engine.add('desk', { task: '看通知', at: '08:00', days: 'daily' })
    void box.engine.runNow(routine.id)
    await sleep(20)
    assert.equal(box.ran.length, 1, '马上跑了一次')
    // 08:00 到点：那次还在跑，不算错过，等它跑完再跑
    box.time.set(at(2026, 12, 7, 8, 0))
    box.engine.start()
    await sleep(30)
    assert.equal(box.ran.length, 1, '没重叠跑')
    release()
    await sleep(50)
    assert.equal(box.ran.length, 2, '手动那次跑完，08:00 那次照跑')
    const rows = box.engine.runsOf(routine.id)
    assert.equal(rows.filter((one) => one.status === 'done').length, 2)
    assert.equal(rows.some((one) => one.status === 'missed'), false, '不算错过')
  } finally {
    box.clean()
  }
})

test('start() 可以重复调：到点只跑一次', async () => {
  const box = make({ start: at(2026, 12, 7, 7, 55), timerMax: 40 })
  try {
    box.engine.add('desk', { task: '看通知', at: '08:00', days: 'daily' })
    box.time.set(at(2026, 12, 7, 8, 0))
    box.engine.start()
    box.engine.start()
    box.engine.wake()
    await sleep(100)
    assert.equal(box.ran.length, 1, '到点只跑一次')
  } finally {
    box.clean()
  }
})

test('回答带反引号、句号也算「没什么好报的」', async () => {
  const box = make({ start: at(2026, 12, 7, 8, 0), handler: () => ({ text: '`HEARTBEAT_OK`。' }) })
  try {
    const routine = box.engine.add('desk', { task: '看一眼通知', at: '08:00', days: 'daily' })
    await box.engine.runNow(routine.id)
    assert.equal(box.engine.runsOf(routine.id)[0].status, 'quiet')
    assert.deepEqual(box.events.map((one) => one.type), ['quiet'])
  } finally {
    box.clean()
  }
})
