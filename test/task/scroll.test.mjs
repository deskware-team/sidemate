// 滚动该往哪去：
// - 发完消息、来了新回答，都滚到底
// - 用户自己往上翻着看的时候，来了新内容不硬拽（离底超过 80px 就不动）
// 纯函数，好测；页面那边照着这个决定做。

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { GAP, scrollDecision } from '../../app/task/scroll.mjs'
import { elapsedText } from '../../app/task/timing.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const page = readFileSync(join(here, '../../app/task/task.js'), 'utf8')

test('离底不远：滚到底', () => {
  assert.equal(scrollDecision({ distance: 0 }), 'bottom')
  assert.equal(scrollDecision({ distance: 10 }), 'bottom')
  assert.equal(scrollDecision({ distance: GAP }), 'bottom')
  assert.equal(scrollDecision({}), 'bottom')
})

test('用户往上翻着看：不硬拽', () => {
  assert.equal(scrollDecision({ distance: GAP + 1 }), 'keep')
  assert.equal(scrollDecision({ distance: 400 }), 'keep')
})

test('发完消息：一定滚到底', () => {
  assert.equal(scrollDecision({ distance: 400, force: true }), 'bottom')
  assert.equal(scrollDecision({ distance: 0, force: true }), 'bottom')
})

test('秒数：小岛和任务窗一个写法', () => {
  assert.equal(elapsedText(0), '0 秒')
  assert.equal(elapsedText(14000), '14 秒')
  assert.equal(elapsedText(20000), '20 秒')
  assert.equal(elapsedText(80000), '1 分 20 秒')
  assert.equal(elapsedText(94000), '1 分 34 秒')
})

test('回车发消息不跳顶：重画时记住滚动位置，发完一定到底', () => {
  // 重画对话流时先把滚动位置记下来，没滚到底的就放回去，别跳顶
  assert.match(page, /const back = el\.scrollTop[\s\S]*?el\.scrollTop = back/)
  // 发完消息滚到底：干活中发出去的是插进去的那一句，不干活时是新的一轮
  // （交出去走 ./send.mjs 的 sender：主进程收下了才清输入框）
  assert.match(page, /forceBottom = true[^\n]*\n(?:[^\n]*\n){0,2}[^\n]*sender\.send\(text, view\.phase === 'working' \? 'steer' : 'send'\)/)
  // 来了新内容：原本贴着底的接着到底，往上翻着的按离底多远决定（12-10 回归：横幅、小签行撑开时一下矮 96px）
  assert.match(page, /scrollDecision\(\{ distance, force: forceBottom \|\| stick \}\)/)
})

test('只有真往上滚才松开贴底：对话区自己变矮时程序滚到底那次晚到的 scroll 不算用户翻看', () => {
  assert.match(page, /if \(atBottom\(\)\) stick = true\s+else if \(top < lastTop - 1\) stick = false/)
  assert.equal(/stick = atBottom\(\)/.test(page), false)
})
