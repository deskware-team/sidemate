// 日期的统一写法：今年的「12 月 3 日」，不是今年的「2027 年 1 月 2 日」，北京时间可选
import assert from 'node:assert/strict'
import test from 'node:test'
import { dayText } from '../../app/settings/day.mjs'

const now = new Date(2026, 11, 3, 10).getTime()

test('今年的不带年，不是今年的带年', () => {
  assert.equal(dayText(new Date(2026, 11, 3, 9).getTime(), { now }), '12 月 3 日')
  assert.equal(dayText(new Date(2026, 0, 2).getTime(), { now }), '1 月 2 日')
  assert.equal(dayText(new Date(2027, 0, 2).getTime(), { now }), '2027 年 1 月 2 日')
  assert.equal(dayText(new Date(2025, 11, 31).getTime(), { now }), '2025 年 12 月 31 日')
})

test('服务器给的到期日按北京时间算：12-10 00:00（北京）不会因为时区写成 12 月 9 日', () => {
  const dec10 = Date.UTC(2026, 11, 9, 16)
  assert.equal(dayText(dec10, { now, bj: true }), '12 月 10 日')
})

test('认不出的时间回空串，不写错的', () => {
  for (const bad of [0, -1, NaN, undefined, null, 'x']) assert.equal(dayText(bad, { now }), '')
})
