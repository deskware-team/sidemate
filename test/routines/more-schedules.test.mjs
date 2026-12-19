// 定时任务另外两种时间（12-17 用户：「每隔两小时提醒我站起来」「每月 1 号提醒我交房租」原来做不了）
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createRoutines } from '../../app/routines/engine.mjs'
import { dayAllowed, dueOccurrence, nextAllowedRun } from '../../app/routines/schedule.mjs'
import { normalizeRoutine, routineLine } from '../../app/routines/routine.mjs'
import { t } from '../../app/copy/copy.mjs'

const at = (y, mo, d, h, mi, s = 0) => new Date(y, mo - 1, d, h, mi, s, 0).getTime()
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function make(start) {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-more-'))
  let current = start
  const ran = []
  const events = []
  const engine = createRoutines({ dir, now: () => current, run: async (routine, info) => { ran.push({ routine, info }); return { text: '到点办好了' } }, onEvent: (e) => events.push(e) })
  return { engine, ran, events, set: (ms) => { current = ms }, clean: () => { engine.stop(); rmSync(dir, { recursive: true, force: true }) } }
}

test('每隔 N 分钟：从建好那一刻起算第一次；下一个点、该跑的那个点都对', () => {
  const created = new Date(at(2026, 12, 17, 10, 0)).toISOString()
  const r = { every: 120, createdAt: created }
  assert.equal(nextAllowedRun(r, at(2026, 12, 17, 10, 0)), at(2026, 12, 17, 12, 0))
  assert.equal(nextAllowedRun(r, at(2026, 12, 17, 12, 0)), at(2026, 12, 17, 14, 0))
  assert.equal(dueOccurrence(r, at(2026, 12, 17, 10, 0), at(2026, 12, 17, 11, 59)), null, '没到点')
  assert.deepEqual(dueOccurrence(r, at(2026, 12, 17, 10, 0), at(2026, 12, 17, 12, 0, 5)), { dueAt: at(2026, 12, 17, 12, 0), late: false, fresh: false })
  assert.equal(dueOccurrence(r, at(2026, 12, 17, 12, 0), at(2026, 12, 17, 12, 1)), null, '这次做过了')
  // 昨晚 10 点建、每 2 小时：错过 00:00，02:00 打开
  assert.deepEqual(dueOccurrence({ every: 120, createdAt: new Date(at(2026, 12, 16, 22, 0)).toISOString() }, at(2026, 12, 16, 22, 0), at(2026, 12, 17, 2, 0, 30)), { dueAt: at(2026, 12, 17, 2, 0), late: false, fresh: false })
  assert.equal(normalizeRoutine({ task: '活动一下', every: 120, createdAt: created }).every, 120)
  assert.equal(normalizeRoutine({ task: '活动一下', every: 120, createdAt: created }).at, '')
  assert.equal(routineLine(normalizeRoutine({ task: '提醒喝水', every: 30 })), '每隔 30 分钟 · 提醒喝水')
  assert.equal(routineLine(normalizeRoutine({ task: '站起来活动', every: 120 })), '每隔 2 小时 · 站起来活动')
  assert.equal(routineLine(normalizeRoutine({ task: '复盘', every: 2880 })), '每隔 2 天 · 复盘')
})

test('每月几号：小月没有 31 号就在最后一天；2 月平年 28、闰年 29；隔月也能找到下一次', () => {
  const m = (monthDay, atTime = '09:00') => ({ days: 'monthly', monthDay, at: atTime })
  assert.equal(dayAllowed('monthly', new Date(2026, 11, 31), 31), true)
  assert.equal(dayAllowed('monthly', new Date(2026, 3, 30), 31), true, '4 月 30 号：31 号的在 4 月最后一天做')
  assert.equal(dayAllowed('monthly', new Date(2026, 3, 29), 31), false)
  assert.equal(dayAllowed('monthly', new Date(2026, 1, 28), 31), true, '2026 平年 2 月最后一天')
  assert.equal(dayAllowed('monthly', new Date(2026, 1, 28), 30), true)
  assert.equal(dayAllowed('monthly', new Date(2028, 1, 29), 31), true, '2028 闰年 2 月 29')
  assert.equal(dayAllowed('monthly', new Date(2028, 1, 28), 31), false)
  assert.equal(dayAllowed('monthly', new Date(2026, 11, 5), 1), false)
  assert.equal(dayAllowed('monthly', new Date(2026, 11, 31)), false, '没给号哪天都不跑')
  // 12 月 2 日 → 下一次是 1 月 1 日（隔了 30 天，也得找得到）
  assert.equal(nextAllowedRun(m(1), at(2026, 12, 2, 10, 0)), at(2027, 1, 1, 9, 0))
  assert.equal(nextAllowedRun(m(1), at(2026, 12, 1, 9, 0)), at(2027, 1, 1, 9, 0), '刚好到点算下一次')
  assert.equal(nextAllowedRun(m(1), at(2026, 12, 1, 8, 59)), at(2026, 12, 1, 9, 0))
  assert.equal(nextAllowedRun(m(31), at(2026, 2, 1, 0, 0)), at(2026, 2, 28, 9, 0))
  assert.deepEqual(dueOccurrence(m(1), at(2026, 11, 1, 9, 0), at(2026, 12, 1, 9, 0, 5)), { dueAt: at(2026, 12, 1, 9, 0), late: false, fresh: false })
  assert.equal(routineLine(normalizeRoutine({ task: '交房租', days: 'monthly', monthDay: 1, at: '09:00' })), '每月 1 号 09:00 · 交房租')
  const back = normalizeRoutine({ task: '交房租', days: 'monthly', monthDay: 1, at: '09:00' })
  assert.equal(back.monthDay, 1)
  assert.equal(back.days, 'monthly')
})

test('每隔两小时：到点跑一次，再过一个间隔再跑；不会连跑也不会漏', async () => {
  const box = make(at(2026, 12, 17, 10, 0))
  try {
    const added = await box.engine.callRoutineTool('desk', 'add_routine', { task: '提醒用户站起来活动一下', name: '活动提醒', every: 120 })
    assert.equal(added.isError, undefined, added.text)
    assert.match(added.text, /每隔 2 小时 · 活动提醒/)
    assert.match(added.text, /下一次到点：12 月 17 日 12:00/)
    box.engine.start()
    await sleep(30)
    assert.equal(box.ran.length, 0)
    box.set(at(2026, 12, 17, 12, 0, 1))
    box.engine.wake()
    await sleep(60)
    assert.equal(box.ran.length, 1)
    assert.equal(box.engine.list('desk').length, 1, '周期任务不拿掉')
    box.set(at(2026, 12, 17, 13, 59, 59))
    box.engine.wake()
    await sleep(40)
    assert.equal(box.ran.length, 1, '没到点不跑')
    box.set(at(2026, 12, 17, 14, 0, 2))
    box.engine.wake()
    await sleep(60)
    assert.equal(box.ran.length, 2)
  } finally { box.clean() }
})

test('每月 1 号：建在 12 月 31 日 → 下一次 1 月 1 日 09:00，那天到点跑一次；再到 2 月 1 日', async () => {
  const box = make(at(2026, 12, 31, 22, 0))
  try {
    const added = await box.engine.callRoutineTool('desk', 'add_routine', { task: '提醒用户交房租', name: '交房租', month_day: 1, at: '09:00' })
    assert.equal(added.isError, undefined, added.text)
    assert.match(added.text, /每月 1 号 09:00 · 交房租/)
    assert.match(added.text, /下一次到点：1 月 1 日 09:00/)
    box.engine.start()
    await sleep(30)
    assert.equal(box.ran.length, 0)
    box.set(at(2027, 1, 1, 9, 0, 1))
    box.engine.wake()
    await sleep(60)
    assert.equal(box.ran.length, 1)
    assert.equal(box.ran[0].info.day, '2027-01-01')
    assert.equal(box.engine.nextDue().at, at(2027, 2, 1, 9, 0), '下一次 2 月 1 日')
  } finally { box.clean() }
})

test('写法不对的、换做法的：every 越界、month_day 越界或没给号都拦；改参数后旧做法清干净', async () => {
  const box = make(at(2026, 12, 17, 10, 0))
  try {
    assert.equal((await box.engine.callRoutineTool('desk', 'add_routine', { task: 'x', every: 0 })).isError, true)
    assert.equal((await box.engine.callRoutineTool('desk', 'add_routine', { task: 'x', every: 20000 })).isError, true)
    assert.equal((await box.engine.callRoutineTool('desk', 'add_routine', { task: 'x', every: 12.5 })).isError, true)
    const noDay = await box.engine.callRoutineTool('desk', 'add_routine', { task: 'x', at: '09:00', days: 'monthly' })
    assert.equal(noDay.isError, true)
    assert.match(noDay.text, /month_day/)
    const badDay = await box.engine.callRoutineTool('desk', 'add_routine', { task: 'x', at: '09:00', month_day: 32 })
    assert.equal(badDay.isError, true)
    // 每隔 → 按时间 → 每月 → 只做一次，旧字段都清掉
    const r = (await box.engine.callRoutineTool('desk', 'add_routine', { task: '提醒', every: 60 })).text
    const id = /id ([a-z0-9_]+)/.exec(r)[1]
    let one = box.engine.update(id, { at: '08:00', days: 'daily' })
    assert.equal(one.every, undefined); assert.equal(one.at, '08:00')
    await box.engine.callRoutineTool('desk', 'update_routine', { id, month_day: 15 })
    one = box.engine.get(id)
    assert.equal(one.days, 'monthly'); assert.equal(one.monthDay, 15); assert.equal(one.every, undefined)
    one = box.engine.update(id, { at: '08:00', days: 'daily' })
    assert.equal(one.monthDay, undefined); assert.equal(one.days, 'daily')
    await box.engine.callRoutineTool('desk', 'update_routine', { id, in_minutes: 5 })
    one = box.engine.get(id)
    assert.equal(typeof one.once, 'number'); assert.equal(one.at, ''); assert.equal(one.days, 'daily')
    one = box.engine.update(id, { every: 30 })
    assert.equal(one.every, 30); assert.equal(one.once, undefined)
    assert.throws(() => box.engine.update(id, { days: 'monthly' }), new RegExp(t('routines.badMonthDay').slice(0, 8)))
  } finally { box.clean() }
})
