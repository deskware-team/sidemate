// 公式套得太深就不画（12-17 x21 P2：\frac 套 140 层左右排版时任务窗爆栈崩掉、自己重开）
import assert from 'node:assert/strict'
import test from 'node:test'
import { MATH_MAX_DEPTH, tooDeep } from '../../app/task/math-view.js'

const frac = (n) => '\\frac{1}{'.repeat(n) + '1' + '}'.repeat(n)

test('套得太深的不画、原样留着；正常公式照画', () => {
  assert.equal(tooDeep('\\frac{a}{b} + \\sqrt{x^{2}}'), false)
  assert.equal(tooDeep(frac(20)), false, '二十层还画')
  assert.equal(tooDeep(frac(MATH_MAX_DEPTH)), false)
  assert.equal(tooDeep(frac(MATH_MAX_DEPTH + 1)), true)
  assert.equal(tooDeep(frac(140)), true, 'x21 崩的那个深度')
  assert.equal(tooDeep('}'.repeat(500) + '{x}'), false, '多出来的右括号不算深')
  assert.equal(tooDeep('{'.repeat(1000)), true, '只有左括号也算')
})
