// 「可能没话说」的那一轮：模型回 HEARTBEAT_OK 就不出声，流式先吐的半截也不能画出来。
// 这里测那个小模块本身（app/task/quiet-reply.mjs）：前缀怎么认、话怎么攒、画过的怎么抽掉。

import assert from 'node:assert/strict'
import test from 'node:test'
import { createQuietGuard, dropQuietReplies, quietPrefix } from '../../app/task/quiet-reply.mjs'

test('前缀：大小写、前后空白、引号、末尾的句号都宽松；出了不是前缀的字就不是', () => {
  assert.equal(quietPrefix('HE'), true)
  assert.equal(quietPrefix('  HEART  '), true)
  assert.equal(quietPrefix('heartbeat_ok'), true)
  assert.equal(quietPrefix('HEARTBEAT_OK'), true)
  assert.equal(quietPrefix('HEARTBEAT_OK。'), true)
  assert.equal(quietPrefix('`HEARTBEAT_OK`'), true)
  assert.equal(quietPrefix('Hello'), false)
  assert.equal(quietPrefix('HEARTBEAT_OK 别的'), false)
  assert.equal(quietPrefix(''), false)
})

test('收话：同一段里长出来的整段换新的；换了一段另起一段', () => {
  const guard = createQuietGuard()
  assert.equal(guard.push('H'), 'H')
  assert.equal(guard.push('Hello'), 'Hello')
  assert.equal(guard.last(), 'Hello')
  assert.equal(guard.all(), 'Hello')
  assert.equal(guard.quiet(), false)
  guard.push('World')
  assert.equal(guard.last(), 'World')
  assert.equal(guard.all(), 'HelloWorld')
})

test('quiet：说的还只是 HEARTBEAT_OK 的前缀就压着；整句也是 quiet', () => {
  const guard = createQuietGuard()
  guard.push('HE')
  assert.equal(guard.quiet(), true)
  guard.push('HEART')
  assert.equal(guard.quiet(), true)
  guard.push('HEARTBEAT_OK')
  assert.equal(guard.quiet(), true)
  guard.push('HEARTBEAT_OK 别的')
  assert.equal(guard.quiet(), false)
})

test('抽掉画过的：只动这一轮的话，别的一轮不动', () => {
  const state = { flow: [{ kind: 'reply', text: 'HE', round: 2 }, { kind: 'user', text: '信', round: 2 }, { kind: 'reply', text: '上一轮', round: 1 }] }
  const next = dropQuietReplies(state, 2)
  assert.deepEqual(next.flow.map((one) => one.text), ['信', '上一轮'])
  assert.equal(dropQuietReplies(state, 3), state, '这一轮没画过话：不动')
})
