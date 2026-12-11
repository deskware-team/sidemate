// 时刻算法：到点、错过、下次什么时候跑。假时钟直接喂时刻，不碰文件。
// 2026-12-06 是周日，12-07 周一，12-08 周二，12-09 周三，12-10 周四，12-11 周五，12-12 周六。

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  CATCHUP_MS,
  MISSED_MAX_DAYS,
  dayAllowed,
  dueOccurrence,
  lastAllowedRun,
  nextAllowedRun,
  parseAt,
  todayString,
} from '../../app/routines/schedule.mjs'

function at(year, month, day, hour, minute) {
  return new Date(year, month - 1, day, hour, minute, 0, 0).getTime()
}

function routine(at, days, extra = {}) {
  return { id: 'r_x', botId: 'desk', task: '做事', at, days, enabled: true, ...extra }
}

test('时间点：认 HH:MM，不认越界和别的写法', () => {
  assert.deepEqual(parseAt('09:00'), { hour: 9, minute: 0 })
  assert.deepEqual(parseAt('23:59'), { hour: 23, minute: 59 })
  assert.deepEqual(parseAt('0:05'), { hour: 0, minute: 5 })
  assert.equal(parseAt('25:00'), null)
  assert.equal(parseAt('09:60'), null)
  assert.equal(parseAt('上午九点'), null)
  assert.equal(parseAt(''), null)
})

test('dayAllowed：每天、工作日、星期数组', () => {
  const sunday = new Date(2026, 11, 6)
  const monday = new Date(2026, 11, 7)
  const tuesday = new Date(2026, 11, 8)
  const wednesday = new Date(2026, 11, 9)
  const saturday = new Date(2026, 11, 12)
  const friday = new Date(2026, 11, 11)
  assert.equal(dayAllowed('daily', sunday), true)
  assert.equal(dayAllowed(undefined, saturday), true)
  assert.equal(dayAllowed('weekdays', monday), true)
  assert.equal(dayAllowed('weekdays', friday), true)
  assert.equal(dayAllowed('weekdays', sunday), false)
  assert.equal(dayAllowed('weekdays', saturday), false)
  assert.equal(dayAllowed([1], monday), true)
  assert.equal(dayAllowed([1], tuesday), false)
  assert.equal(dayAllowed([1, 3], monday), true)
  assert.equal(dayAllowed([1, 3], wednesday), true)
  assert.equal(dayAllowed([1, 3], tuesday), false)
  assert.equal(dayAllowed([0, 6], sunday), true)
  assert.equal(dayAllowed([0, 6], saturday), true)
  assert.equal(dayAllowed([0, 6], monday), false)
})

test('下次到点：周日 23:00 的每周一 09:00，是周一 09:00', () => {
  const now = at(2026, 12, 6, 23, 0)
  assert.equal(nextAllowedRun(routine('09:00', [1]), now), at(2026, 12, 7, 9, 0))
})

test('下次到点：每天的，今天过了就是明天', () => {
  assert.equal(nextAllowedRun(routine('08:00', 'daily'), at(2026, 12, 7, 7, 0)), at(2026, 12, 7, 8, 0))
  assert.equal(nextAllowedRun(routine('08:00', 'daily'), at(2026, 12, 7, 8, 0)), at(2026, 12, 8, 8, 0))
  assert.equal(nextAllowedRun(routine('08:00', 'daily'), at(2026, 12, 6, 23, 0)), at(2026, 12, 7, 8, 0))
})

test('下次到点：工作日的，周五晚上跳到下周一', () => {
  assert.equal(nextAllowedRun(routine('18:00', 'weekdays'), at(2026, 12, 11, 17, 0)), at(2026, 12, 11, 18, 0))
  assert.equal(nextAllowedRun(routine('18:00', 'weekdays'), at(2026, 12, 11, 19, 0)), at(2026, 12, 14, 18, 0))
  assert.equal(nextAllowedRun(routine('18:00', 'weekdays'), at(2026, 12, 12, 10, 0)), at(2026, 12, 14, 18, 0))
})

test('下次到点：[1, 3] 周二看周三，周三过了看下周一', () => {
  assert.equal(nextAllowedRun(routine('09:00', [1, 3]), at(2026, 12, 8, 10, 0)), at(2026, 12, 9, 9, 0))
  assert.equal(nextAllowedRun(routine('09:00', [1, 3]), at(2026, 12, 9, 10, 0)), at(2026, 12, 14, 9, 0))
})

test('下次到点：at 写坏了当没有', () => {
  assert.equal(nextAllowedRun(routine('几点', 'daily'), at(2026, 12, 7, 7, 0)), null)
})

test('最近一个该跑的时刻：工作日周一早上 8 点看上周五', () => {
  assert.equal(lastAllowedRun(routine('09:00', 'weekdays'), at(2026, 12, 7, 10, 0)), at(2026, 12, 7, 9, 0))
  assert.equal(lastAllowedRun(routine('09:00', 'weekdays'), at(2026, 12, 7, 8, 0)), at(2026, 12, 4, 9, 0))
})

test('最近一个该跑的时刻：每天的和每周一的', () => {
  assert.equal(lastAllowedRun(routine('08:00', 'daily'), at(2026, 12, 7, 7, 0)), at(2026, 12, 6, 8, 0))
  assert.equal(lastAllowedRun(routine('09:00', [1]), at(2026, 12, 8, 10, 0)), at(2026, 12, 7, 9, 0))
})

test('该跑没跑：按时跑过就没有', () => {
  const now = at(2026, 12, 7, 9, 0)
  assert.equal(dueOccurrence(routine('08:00', 'daily'), at(2026, 12, 7, 8, 0), now), null)
})

test('该跑没跑：错过了，迟过十分钟', () => {
  const now = at(2026, 12, 7, 9, 0)
  const due = dueOccurrence(routine('08:00', 'daily'), at(2026, 12, 6, 8, 5), now)
  assert.deepEqual(due, { dueAt: at(2026, 12, 7, 8, 0), late: true, fresh: false })
})

test('该跑没跑：迟到十分钟以内不算错过', () => {
  const now = at(2026, 12, 7, 8, 5)
  const due = dueOccurrence(routine('08:00', 'daily'), at(2026, 12, 6, 7, 55), now)
  assert.deepEqual(due, { dueAt: at(2026, 12, 7, 8, 0), late: false, fresh: false })
})

test('该跑没跑：工作日的，周一早上不追周五那次（上回跑过周五）', () => {
  const now = at(2026, 12, 7, 8, 0)
  assert.equal(dueOccurrence(routine('09:00', 'weekdays'), at(2026, 12, 4, 9, 0), now), null)
})

test('该跑没跑：从没跑过的只从今天算', () => {
  const now = at(2026, 12, 7, 9, 0)
  const due = dueOccurrence(routine('08:00', 'daily'), undefined, now)
  assert.deepEqual(due, { dueAt: at(2026, 12, 7, 8, 0), late: true, fresh: true })
  // 今天还没到点：不欠
  assert.equal(dueOccurrence(routine('08:00', 'daily'), undefined, at(2026, 12, 7, 7, 0)), null)
})

test('该跑没跑：回看最多七天', () => {
  // 上次跑是二十天前：只看最近七天里最近的一次（今天）
  const now = at(2026, 12, 20, 9, 0)
  const due = dueOccurrence(routine('08:00', 'daily'), at(2026, 12, 1, 8, 5), now)
  assert.equal(due.dueAt, at(2026, 12, 20, 8, 0))
})

test('该跑没跑：记号跑到将来去了（系统时间被改回去），不追', () => {
  const now = at(2026, 12, 7, 9, 0)
  assert.equal(dueOccurrence(routine('08:00', 'daily'), at(2026, 12, 8, 8, 0), now), null)
})

test('该跑没跑：记号在将来：当成现在，今天那次不算欠', () => {
  // 系统时间跳到未来又改回来：lastRuns 里留着将来的时刻
  const now = at(2026, 12, 7, 9, 0)
  assert.equal(dueOccurrence(routine('08:00', 'daily'), at(2027, 6, 1, 8, 5), now), null)
  // 差几分钟的将来还当原来的时刻用
  assert.equal(dueOccurrence(routine('08:00', 'daily'), at(2026, 12, 7, 9, 2), now), null)
  // 差得远的将来当成此刻：此刻之前那次不算欠
  assert.equal(dueOccurrence(routine('08:00', 'daily'), at(2026, 12, 7, 9, 30), now), null)
})

test('todayString：今天的日期', () => {
  assert.equal(todayString(new Date(2026, 11, 7, 8, 0)), '2026-12-07')
  assert.equal(todayString(new Date(2026, 0, 2, 8, 0)), '2026-01-02')
})

test('常量：迟到十分钟算数，回看七天', () => {
  assert.equal(CATCHUP_MS, 10 * 60 * 1000)
  assert.equal(MISSED_MAX_DAYS, 7)
})
