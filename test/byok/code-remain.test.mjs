// 体验码少输一位：不用按按钮，四个格子下面就写着「还差几位」。
// 首次运行（app/byok）和设置里输码（app/settings）共用 app/settings/code-boxes.js 这一套，两处都要摆上。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const boxes = readFileSync(new URL('../../app/settings/code-boxes.js', import.meta.url), 'utf8')
const byok = readFileSync(new URL('../../app/byok/page.js', import.meta.url), 'utf8')
const settings = readFileSync(new URL('../../app/settings/user-view.js', import.meta.url), 'utf8')

test('四格下面那一句：跟着输入走，输满了就没了', () => {
  assert.match(boxes, /codeRemaining/, '要照着还有几位算')
  assert.match(boxes, /code-remain/)
  assert.match(boxes, /refreshHint\(\); el\.dispatchEvent/, '一有输入就更新')
})

test('首次运行：写在「用这个码」按钮下面', () => {
  assert.match(byok, /#code \.keyrow'\)\.after\(boxes\.hint\)/)
})

test('设置里输码的弹窗：写在四格下面', () => {
  assert.match(settings, /boxes\.el, boxes\.hint, msg/)
})
