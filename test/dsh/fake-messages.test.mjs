// 假服务那点事：端口要挑 fetch 发得了的。
// WHATWG fetch（undici）不往坏端口发请求（https://fetch.spec.whatwg.org/#block-bad-port）：
// 挑到就报 bad port，请求连都不发。假服务让系统随机给端口，偶尔就挑中那些（4045、4190……），
// 那一轮 dsh 报的是「transport failed」（网络错），看着像连不上模型服务，其实跟回包没关系。

import assert from 'node:assert/strict'
import test from 'node:test'
import { portIsUsable, startFake } from './fake-messages.mjs'

test('坏端口名单里的端口不能用，别的能', () => {
  assert.equal(portIsUsable(4045), false)
  assert.equal(portIsUsable(4190), false)
  assert.equal(portIsUsable(1), false)
  assert.equal(portIsUsable(6667), false)
  assert.equal(portIsUsable(6288), true)
})

test('假服务挑的端口 fetch 够得着：真发一次请求，回包到', async () => {
  const fake = await startFake({
    expectKey: 'k',
    respond: () => ({ kind: 'status', status: 401, body: '{"error":{"type":"x","message":"x"}}' }),
  })
  try {
    assert.equal(portIsUsable(new URL(fake.url).port), true)
    const response = await fetch(`${fake.url}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': 'k' },
      body: JSON.stringify({ hello: 'world' }),
    })
    assert.equal(response.status, 401)
  } finally {
    await fake.close()
  }
})
