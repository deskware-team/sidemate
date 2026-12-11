// 小岛的颜色（app/pet/ink.mjs）：跟着你最后跟哪个 bot 说话；桌伴墨色；不认的颜色回默认
import assert from 'node:assert/strict'
import test from 'node:test'
import { createInk } from '../../app/pet/ink.mjs'
import { COLORS, DEFAULT_BOTS } from '../../app/bots/templates.mjs'

test('换 bot 送一次颜色；同一个颜色不重复送；不认的颜色回默认墨色；别的事件不管', () => {
  const sent = []
  const ink = createInk((payload) => sent.push(payload.ink))
  assert.equal(ink.take({ type: 'running', count: 1 }), false)
  assert.equal(ink.take({ type: 'bot', color: COLORS.song }), true)
  ink.take({ type: 'bot', color: COLORS.song })
  ink.take({ type: 'bot', color: 'red; background: url(x)' })
  assert.deepEqual(sent, [COLORS.song, ''])
  assert.equal(ink.current(), '')
})

test('0.5 定稿：默认那个桌伴照旧墨色', () => {
  assert.equal(DEFAULT_BOTS.find((one) => one.id === 'desk').color, COLORS.mo)
  assert.equal(COLORS.mo.toLowerCase(), '#1f1d1a', '跟 0.4 小岛的墨色一样')
})
