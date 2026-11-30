// node --test test/feedback/client.test.mjs
// 问题反馈的网络部分：先传图再交正文、请求头带对、状态码分对类、密钥不出现在返回值里
import test from 'node:test'
import assert from 'node:assert/strict'

import { feedbackImage, listFeedback, submitFeedback } from '../../app/feedback/client.mjs'

const KEY = 'sm-secret-credential'
const BASE = 'https://api.deskware.cn'
const PASS_HEADERS = { 'X-Sidemate-Device': 'dev-1', 'X-Sidemate-Computer': 'SLOW-PC', 'X-Sidemate-Client': '0.4.2' }

// 假服务器：按脚本回话，记下每一次请求
const fakeServer = (script) => {
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init })
    const step = script[Math.min(calls.length - 1, script.length - 1)]
    if (typeof step === 'function') return step()
    if (step.throw) throw new Error('连不上')
    return {
      status: step.status ?? 200,
      json: async () => step.body ?? {},
      arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
      headers: { get: () => step.contentType || 'image/png' },
    }
  }
  return { calls, fetchImpl }
}

const png = () => ({ bytes: new Uint8Array([137, 80, 78, 71]), type: 'image/png' })

test('交一条反馈：先逐张传图，再交正文、图编号、诊断信息', async () => {
  const server = fakeServer([{ status: 200, body: { id: 'img-1' } }, { status: 200, body: { list: [{ id: 'fb-1' }] } }])
  const back = await submitFeedback({
    base: BASE,
    key: KEY,
    headers: PASS_HEADERS,
    text: '任务窗点开始没反应',
    images: [png()],
    diagnostics: { env: { version: '0.4.2' } },
    fetchImpl: server.fetchImpl,
  })

  assert.equal(back.ok, true)
  assert.deepEqual(back.list, [{ id: 'fb-1' }])
  assert.deepEqual(back.images, ['img-1'])
  assert.equal(server.calls.length, 2)

  // 第一下：传图，multipart，字段名 file
  const upload = server.calls[0]
  assert.equal(upload.url, `${BASE}/v1/sidemate/feedback/upload`)
  assert.equal(upload.init.method, 'POST')
  assert.equal(upload.init.body instanceof FormData, true)
  assert.equal(upload.init.body.get('file') instanceof Blob, true)
  assert.equal(upload.init.body.get('file').type, 'image/png')

  // 第二下：交正文
  const post = server.calls[1]
  assert.equal(post.url, `${BASE}/v1/sidemate/feedback`)
  const body = JSON.parse(post.init.body)
  assert.equal(body.text, '任务窗点开始没反应')
  assert.deepEqual(body.images, ['img-1'])
  assert.deepEqual(body.diagnostics, { env: { version: '0.4.2' } })
  assert.equal(body.client, '0.4.2')
})

test('请求头：凭据和通行证那几个头都带上', async () => {
  const server = fakeServer([{ status: 200, body: { id: 'img-1' } }, { status: 200, body: { list: [] } }])
  await submitFeedback({ base: BASE, key: KEY, headers: PASS_HEADERS, text: 'x', images: [png()], fetchImpl: server.fetchImpl })
  for (const call of server.calls) {
    assert.equal(call.init.headers.Authorization, `Bearer ${KEY}`)
    assert.equal(call.init.headers['X-Sidemate-Device'], 'dev-1')
    assert.equal(call.init.headers['X-Sidemate-Computer'], 'SLOW-PC')
    assert.equal(call.init.headers['X-Sidemate-Client'], '0.4.2')
  }
  assert.equal(server.calls[0].init.headers['content-type'], undefined, '传图那下让 fetch 自己带 boundary')
  assert.equal(server.calls[1].init.headers['content-type'], 'application/json')
})

test('密钥不出现在返回值里', async () => {
  const server = fakeServer([{ status: 200, body: { list: [{ id: 'fb-1', text: '问题' }] } }])
  const back = await submitFeedback({ base: BASE, key: KEY, headers: PASS_HEADERS, text: 'x', fetchImpl: server.fetchImpl })
  assert.equal(JSON.stringify(back).includes(KEY), false)
  assert.equal(JSON.stringify(back).includes('Bearer'), false)
})

test('状态码分对类：401/403→auth，429→limit，413→too_big，400→bad，别的→other，连不上→net', async () => {
  const cases = [
    [401, 'auth'],
    [403, 'auth'],
    [429, 'limit'],
    [413, 'too_big'],
    [400, 'bad'],
    [500, 'other'],
    [404, 'other'],
  ]
  for (const [status, kind] of cases) {
    const server = fakeServer([{ status, body: { error: { type: 'some_type', message: '不给用户看的中文' } } }])
    const back = await submitFeedback({ base: BASE, key: KEY, headers: PASS_HEADERS, text: 'x', fetchImpl: server.fetchImpl })
    assert.equal(back.ok, false)
    assert.equal(back.kind, kind, `${status} 应该是 ${kind}`)
    assert.equal(back.status, status)
    assert.equal(back.type, 'some_type')
    assert.equal(JSON.stringify(back).includes('不给用户看的中文'), false)
  }
  const down = fakeServer([{ throw: true }])
  const net = await submitFeedback({ base: BASE, key: KEY, headers: PASS_HEADERS, text: 'x', fetchImpl: down.fetchImpl })
  assert.equal(net.ok, false)
  assert.equal(net.kind, 'net')
  assert.equal(net.status, 0)
})

test('传图那步失败就不交正文了', async () => {
  const server = fakeServer([{ status: 429, body: { error: { type: 'busy' } } }])
  const back = await submitFeedback({ base: BASE, key: KEY, headers: PASS_HEADERS, text: 'x', images: [png()], fetchImpl: server.fetchImpl })
  assert.equal(back.ok, false)
  assert.equal(back.kind, 'limit')
  assert.equal(server.calls.length, 1)
})

test('图太大、类型不对：本机就拦下，不发出去', async () => {
  const server = fakeServer([{ status: 200, body: { list: [] } }])
  const big = await submitFeedback({
    base: BASE,
    key: KEY,
    headers: PASS_HEADERS,
    text: 'x',
    images: [{ bytes: new Uint8Array(3 * 1024 * 1024), type: 'image/png' }],
    fetchImpl: server.fetchImpl,
  })
  assert.equal(big.ok, false)
  assert.equal(big.kind, 'too_big')
  const wrong = await submitFeedback({
    base: BASE,
    key: KEY,
    headers: PASS_HEADERS,
    text: 'x',
    images: [{ bytes: new Uint8Array([1]), type: 'application/pdf' }],
    fetchImpl: server.fetchImpl,
  })
  assert.equal(wrong.ok, false)
  assert.equal(wrong.kind, 'bad')
  assert.equal(server.calls.length, 0)
})

test('看已有的反馈', async () => {
  const server = fakeServer([{ status: 200, body: { list: [{ id: 'fb-1' }] } }])
  const back = await listFeedback({ base: BASE, key: KEY, headers: PASS_HEADERS, fetchImpl: server.fetchImpl })
  assert.equal(back.ok, true)
  assert.deepEqual(back.list, [{ id: 'fb-1' }])
  assert.equal(server.calls[0].url, `${BASE}/v1/sidemate/feedback`)
  assert.equal(server.calls[0].init.method, 'GET')
})

test('看一张图：回图片字节', async () => {
  const server = fakeServer([{ status: 200, contentType: 'image/png' }])
  const back = await feedbackImage({ base: BASE, key: KEY, headers: PASS_HEADERS, name: 'img 1.png', fetchImpl: server.fetchImpl })
  assert.equal(back.ok, true)
  assert.equal(back.contentType, 'image/png')
  assert.deepEqual([...back.bytes], [1, 2, 3])
  assert.equal(server.calls[0].url, `${BASE}/v1/sidemate/feedback/image?name=img%201.png`)
})
