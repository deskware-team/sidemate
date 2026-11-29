// node --test test/pet/tween.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { mix } from '../../app/pet/tween.mjs'

test('：张开收起的每一步中心都在同一条线上，不左右差 1 像素来回跳；最后一步正好到位', () => {
  const rest = { x: 664, y: 0, width: 112, height: 36 }
  const open = { x: 563, y: 0, width: 315, height: 36 }
  const center = (b) => b.x + b.width / 2
  for (let i = 0; i < 30; i++) {
    const b = mix(rest, open, i / 30)
    assert.ok(Math.abs(center(b) - center(rest)) <= 0.5, `第 ${i} 步中心 ${center(b)}`)
    assert.equal((b.width - rest.width) % 2, 0, '宽度两边一样长')
  }
  assert.deepEqual(mix(rest, open, 1), open)
  assert.deepEqual(mix(open, rest, 1), rest)
  // 贴着屏幕边、中心本来就要挪的（夹在屏幕里）：照样一步步挪过去，到头正好到位
  const edge = { x: 0, y: 0, width: 315, height: 36 }
  assert.deepEqual(mix({ x: 10, y: 0, width: 112, height: 36 }, edge, 1), edge)
})
