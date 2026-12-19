// 用本机真起服务验「测一下」的几件事：
// 网页不是模型接口、地址写了 http 服务端要 https、上游过载（529）、回了 200 但正文截断或迟迟不来。
// 服务只听 127.0.0.1，整个文件跑完一起关（中途不关，免得端口被下一个服务捡回去）。

import assert from 'node:assert/strict'
import http from 'node:http'
import test, { after } from 'node:test'
import { probeEndpoint } from '../../app/models/probe.mjs'

const KEY = 'kt-http-probe-sample'

// 起一个本机服务，handler 收到 (req, res)
const servers = []

function serve(handler) {
  const hits = []
  const server = http.createServer((req, res) => {
    hits.push({ method: req.method, url: req.url, auth: Boolean(req.headers.authorization) })
    handler(req, res)
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      const entry = {
        hits,
        port,
        url: (path = '') => `http://127.0.0.1:${port}${path}`,
        close: () => new Promise((done) => server.close(() => done())),
      }
      servers.push(entry)
      resolve(entry)
    })
  })
}

after(async () => {
  for (const one of servers) await one.close()
})

test('返回 HTML 的网页：200 也不算通，说回的不是聊天接口', async () => {
  const site = await serve((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end('<!doctype html><html><body>你 好，这里是个网页</body></html>')
  })
  const result = await probeEndpoint({
    protocol: 'openai',
    baseUrl: site.url('/v1'),
    key: KEY,
    model: 'side-chat',
  })
  assert.equal(result.ok, false)
  assert.equal(result.kind, 'reply')
  assert.equal(result.message, '接口返回的内容不完整，或不是所选格式的聊天接口')
  assert.equal(JSON.stringify(result).includes(KEY), false)
})

test('地址写成 http、服务端要 https，说清楚要用 https，而且不跟着跳转走', async () => {
  const site = await serve((req, res) => {
    res.writeHead(301, { location: 'https://upstream.invalid/v1/chat/completions' })
    res.end()
  })
  const result = await probeEndpoint({
    protocol: 'openai',
    baseUrl: site.url('/v1'),
    key: KEY,
    model: 'side-chat',
  })
  assert.equal(result.ok, false)
  assert.equal(result.kind, 'https')
  assert.equal(result.message, '地址无效')
  // 只探了一次，没有跟着跳转再发一次
  assert.equal(site.hits.length, 1)
  assert.equal(JSON.stringify(result).includes(KEY), false)
})

test('上游过载（529）说那边忙，不说连不上', async () => {
  const site = await serve((req, res) => {
    res.writeHead(529, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: { code: '1305', message: '该模型当前访问量过大' } }))
  })
  const result = await probeEndpoint({
    protocol: 'openai',
    baseUrl: site.url('/v1'),
    key: KEY,
    model: 'side-chat',
  })
  assert.equal(result.ok, false)
  assert.equal(result.kind, 'busy')
  assert.equal(result.message, '服务繁忙：该模型当前访问量过大', '服务商回的 JSON 只摆里面那句话')
  // 钥匙只发给了用户填的那个地址，没往别处发
  assert.equal(site.hits.every((hit) => hit.url.startsWith('/v1')), true)
})

// Codex 复现：回 200 + application/json + 半截正文，过一会儿断开
test('聊天回 200 + 半截 JSON 再断开：不说「测试成功」', async () => {
  const site = await serve((req, res) => {
    if (req.method === 'GET') { res.writeHead(404); res.end(); return }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.write('{"choices":[')
    setTimeout(() => res.destroy(), 200)
  })
  const result = await probeEndpoint({ protocol: 'openai', baseUrl: site.url('/v1'), key: KEY, model: 'side-chat' })
  assert.equal(result.ok, false)
  assert.notEqual(result.message, '测试成功')
  assert.equal(JSON.stringify(result).includes(KEY), false)
})

test('聊天回 200 头、正文迟迟不来：到 timeoutMs 就算没测通', async () => {
  const site = await serve((req, res) => {
    if (req.method === 'GET') { res.writeHead(404); res.end(); return }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.write('{"choices":')
    // 30 秒后才补完（这边到点就断开了，close 时把定时器清掉）
    const late = setTimeout(() => res.end('[{"message":{"content":"hi"}}]}'), 30_000)
    res.on('close', () => clearTimeout(late))
  })
  const started = Date.now()
  const result = await probeEndpoint({ protocol: 'openai', baseUrl: site.url('/v1'), key: KEY, model: 'side-chat', timeoutMs: 300 })
  assert.equal(result.ok, false)
  assert.equal(result.kind, 'network')
  assert.ok(Date.now() - started < 5000, '到点就停')
})

test('真服务回一个完整的 OpenAI 聊天回复：测试成功', async () => {
  const site = await serve((req, res) => {
    if (req.method === 'GET') { res.writeHead(404); res.end(); return }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ id: 'x', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: 'hi' } }] }))
  })
  const result = await probeEndpoint({ protocol: 'openai', baseUrl: site.url('/v1'), key: KEY, model: 'side-chat' })
  assert.equal(result.ok, true)
  assert.equal(result.message, '测试成功')
})
