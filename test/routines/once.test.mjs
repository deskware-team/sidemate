// 只做一次的定时任务（12-17 P0：「设置一个 2 分钟后的任务，帮我查一下北京天气」原来回「做不了」）
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createRoutines } from '../../app/routines/engine.mjs'
import { dueOccurrence, nextAllowedRun } from '../../app/routines/schedule.mjs'
import { normalizeRoutine, routineLine } from '../../app/routines/routine.mjs'
import { onceFrom } from '../../app/routines/tools.mjs'
import { t } from '../../app/copy/copy.mjs'

const at = (y, mo, d, h, mi, s = 0) => new Date(y, mo - 1, d, h, mi, s, 0).getTime()
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function make(start) {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-once-'))
  let current = start
  const ran = []
  const events = []
  const engine = createRoutines({ dir, now: () => current, run: async (routine, info) => { ran.push({ routine, info }); return { text: '北京今天晴' } }, onEvent: (e) => events.push(e) })
  return { engine, ran, events, set: (ms) => { current = ms }, clean: () => { engine.stop(); rmSync(dir, { recursive: true, force: true }) } }
}

test('工具参数换成那一刻：in_minutes 是几分钟后（进到整分）、once_at 是本地时间；过去的、写错的都回中文错', () => {
  const now = at(2026, 12, 17, 16, 21, 30)
  assert.equal(onceFrom({ in_minutes: 2 }, now), at(2026, 12, 17, 16, 24), '16:21:30 的两分钟后 → 16:24 整（不早于说好的时间）')
  assert.equal(onceFrom({ in_minutes: '60' }, now), at(2026, 12, 17, 17, 22))
  assert.equal(onceFrom({ once_at: '2026-12-18 15:00' }, now), at(2026, 12, 18, 15, 0))
  assert.equal(onceFrom({ once_at: '2026-12-18T09:05' }, now), at(2026, 12, 18, 9, 5))
  assert.equal(onceFrom({ once_at: '2027-01-31 09:00' }, now), at(2027, 1, 31, 9, 0), '明年 1 月 31 号（45 天后）也能设')
  assert.equal(onceFrom({ at: '09:00' }, now), undefined, '没给就不是只做一次的')
  for (const bad of [{ in_minutes: 0 }, { in_minutes: -5 }, { in_minutes: 'abc' }, { once_at: '明天下午' }, { once_at: '2026-02-30 10:00' }]) {
    assert.throws(() => onceFrom(bad, now), new RegExp(t('routines.badOnce').slice(0, 8)), JSON.stringify(bad))
  }
  assert.throws(() => onceFrom({ once_at: '2026-12-17 16:00' }, now), /已经过去了/)
})

test('最远到明年的今天：一年零一天（相对、绝对两种说法）都设不了，一年内照常（12-18 Codex P1 /）', () => {
  const far = new RegExp(t('routines.onceFar').slice(0, 8))
  const now = at(2026, 12, 18, 2, 37, 13)
  // rc.21 那一句原样：一年零一天 = 366 天 = 527040 分钟，原来正好压在 366 天的线上，建成了 2027-12-19 02:38
  assert.throws(() => onceFrom({ in_minutes: 527040 }, now), far, '相对时间：一年零一天')
  assert.throws(() => onceFrom({ once_at: '2027-12-19 02:38' }, now), far, '绝对日期：同一刻')
  assert.throws(() => onceFrom({ in_minutes: 600000 }, now), far)
  assert.throws(() => onceFrom({ once_at: '2028-01-01 09:00' }, now), far)
  // 一年以内：整一年、明年的今天最后一分钟都还能设
  assert.equal(onceFrom({ in_minutes: 525600 }, now), at(2027, 12, 18, 2, 38), '一年后（进到整分）')
  assert.equal(onceFrom({ once_at: '2027-12-18 23:59' }, now), at(2027, 12, 18, 23, 59), '明年的今天 23:59')
  assert.throws(() => onceFrom({ once_at: '2027-12-19 00:00' }, now), far, '过了明年的今天就不行')
  // 跨闰年（2028 是闰年）：一年是 366 天，一年零一天是 367 天
  const leap = at(2027, 12, 18, 10, 0)
  assert.equal(onceFrom({ in_minutes: 527040 }, leap), at(2028, 12, 18, 10, 0), '闰年：366 天正好是明年今天')
  assert.throws(() => onceFrom({ in_minutes: 528480 }, leap), far, '闰年：一年零一天（367 天）')
  // 2 月 29 日建的：明年没有 29 号，到 2 月 28 日为止
  const feb = at(2028, 2, 29, 10, 0)
  assert.equal(onceFrom({ once_at: '2029-02-28 23:59' }, feb), at(2029, 2, 28, 23, 59))
  assert.throws(() => onceFrom({ once_at: '2029-03-01 00:00' }, feb), far)
})

test('改：超过一年的只做一次被拒，原来的那条一点没动（不偷偷建、也不改近）', async () => {
  const box = make(at(2026, 12, 18, 2, 37, 13))
  try {
    const added = await box.engine.callRoutineTool('desk', 'add_routine', { task: '提醒用户喝水', name: '喝水提醒', in_minutes: 5 })
    assert.equal(added.isError, undefined, added.text)
    const id = box.engine.list('desk')[0].id
    const before = box.engine.get(id).once
    const far = await box.engine.callRoutineTool('desk', 'update_routine', { id, in_minutes: 527040 })
    assert.equal(far.isError, true)
    assert.match(far.text, /太远/)
    assert.equal(box.engine.get(id).once, before, '没被改掉')
    assert.equal(box.engine.list('desk').length, 1)
  } finally { box.clean() }
})

test('排时间：到点前下一次就是它；到点了该跑一次；做过以后不再到点', () => {
  const once = at(2026, 12, 17, 16, 24)
  const r = { once }
  assert.equal(nextAllowedRun(r, once - 60_000), once)
  assert.equal(nextAllowedRun(r, once + 1), null, '过了就没有下一次')
  assert.equal(dueOccurrence(r, once - 120_000, once - 1), null, '没到点')
  assert.deepEqual(dueOccurrence(r, once - 120_000, once + 5_000), { dueAt: once, late: false, fresh: false })
  assert.equal(dueOccurrence(r, once, once + 5_000), null, '做过了')
  assert.equal(normalizeRoutine({ id: 'r', botId: 'desk', task: '查天气', once }).once, once)
  assert.equal(normalizeRoutine({ id: 'r', botId: 'desk', task: '查天气', at: '09:00' }).once, undefined, '按时间的不带 once')
  assert.match(routineLine(normalizeRoutine({ task: '查北京天气', once })), /^12 月 17 日 16:24 做一次 · 查北京天气$/)
})

test('建一条两分钟后的：工具回「下一次到点」；到点跑一次、送出那一期，然后从列表里拿掉；不会再跑', async () => {
  const box = make(at(2026, 12, 17, 16, 21, 30))
  try {
    const tools = box.engine
    const added = await tools.callRoutineTool('desk', 'add_routine', { task: '查一下北京市天气，说给用户听', name: '北京天气', in_minutes: 2 })
    assert.equal(added.isError, undefined, added.text)
    assert.match(added.text, /12 月 17 日 16:24 做一次 · 北京天气/)
    assert.match(added.text, /下一次到点：12 月 17 日 16:24/)
    const id = tools.list('desk')[0].id
    tools.start()
    await sleep(30)
    assert.equal(box.ran.length, 0, '没到点不跑')
    box.set(at(2026, 12, 17, 16, 24, 1))
    tools.wake()
    await sleep(60)
    assert.equal(box.ran.length, 1, '到点跑了一次')
    assert.ok(box.events.some((e) => e.type === 'done' && e.routine?.id === id), '那一期照常送出（来信走 done 事件）')
    assert.deepEqual(tools.list('desk'), [], '做完从列表里拿掉')
    assert.ok(box.events.some((e) => e.type === 'removed' && e.routineId === id), '侧栏收到「拿掉了」重画')
    assert.equal(tools.runsOf(id).length, 1, '那一期的记录留着')
    box.set(at(2026, 12, 18, 16, 24, 1))
    tools.wake()
    await sleep(60)
    assert.equal(box.ran.length, 1, '第二天不会再跑')
  } finally { box.clean() }
})

test('「试一次」不算到点那一次：照常留着，到点再跑', async () => {
  const box = make(at(2026, 12, 17, 16, 0))
  try {
    const r = box.engine.add('desk', { task: '查天气', once: at(2026, 12, 17, 17, 0) })
    box.engine.start()
    await box.engine.runNow(r.id)
    assert.equal(box.ran.length, 1)
    assert.equal(box.engine.list('desk').length, 1, '试一次以后还在')
    box.set(at(2026, 12, 17, 17, 0, 5))
    box.engine.wake()
    await sleep(60)
    assert.equal(box.ran.length, 2)
    assert.equal(box.engine.list('desk').length, 0)
  } finally { box.clean() }
})

test('到点时桌伴没开着：下次打开补做（「明天三点提醒我交报告」晚了也比丢了强），做完拿掉', async () => {
  const late = make(at(2026, 12, 17, 16, 0))
  try {
    late.engine.add('desk', { task: '提醒用户交报告', once: at(2026, 12, 17, 16, 2) })
    late.set(at(2026, 12, 18, 9, 0))
    late.engine.start()
    await sleep(60)
    assert.equal(late.ran.length, 1, '第二天打开：补做')
    assert.equal(late.ran[0].info.day, '2026-12-17', '记的是该做的那天')
    assert.equal(late.engine.list('desk').length, 0)
  } finally { late.clean() }
  // 关掉「错过了补跑」的（catchUp 为假）：记错过，也拿掉
  const off = make(at(2026, 12, 17, 16, 0))
  try {
    const r = off.engine.add('desk', { task: '查天气', once: at(2026, 12, 17, 16, 2), catchUp: false })
    off.set(at(2026, 12, 17, 17, 0))
    off.engine.start()
    await sleep(60)
    assert.equal(off.ran.length, 0)
    assert.ok(off.events.some((e) => e.type === 'missed' && e.routine?.id === r.id))
    assert.equal(off.engine.list('desk').length, 0, '错过了也拿掉')
  } finally { off.clean() }
})

test('改：给 at 就变回按时间（不再只做一次）；给 once 就变成只做一次', () => {
  const box = make(at(2026, 12, 17, 16, 0))
  try {
    const r = box.engine.add('desk', { task: '查天气', once: at(2026, 12, 17, 17, 0) })
    const daily = box.engine.update(r.id, { at: '08:00', days: 'daily' })
    assert.equal(daily.once, undefined)
    assert.equal(daily.at, '08:00')
    const back = box.engine.update(r.id, { once: at(2026, 12, 18, 9, 0) })
    assert.equal(back.once, at(2026, 12, 18, 9, 0))
    assert.equal(back.at, '')
  } finally { box.clean() }
})
