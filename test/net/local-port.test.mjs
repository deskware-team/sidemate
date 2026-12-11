// 本机小服务开随机口避开 fetch 的坏端口（12-10 r6、r8：信箱拿到 3659、4190，dsh 用 fetch 连不上，伙伴的工具整段丢）
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test from 'node:test'
import { BAD_PORTS, listenLocal } from '../../app/net/local-port.mjs'

test('fetch 真的不连坏端口：名单上的口直接 bad port（所以要避开）', async () => {
  for (const port of [3659, 4190, 6000, 10080]) {
    assert.ok(BAD_PORTS.has(port), port)
    const error = await fetch(`http://127.0.0.1:${port}/`).then(() => null, (e) => e)
    assert.match(String(error?.cause?.message || ''), /bad port/i, `${port}`)
  }
})

test('开到名单上的口就关掉重开：回的是名单外的口，服务能用', async () => {
  const seen = []
  // 头一个开出来的口当成坏的
  const bad = { has: (port) => { seen.push(port); return seen.length === 1 } }
  const server = createServer((_req, res) => { res.end('ok') })
  try {
    const port = await listenLocal(server, { bad })
    assert.equal(seen.length, 2, '换过一次')
    assert.equal(server.address().port, port)
    assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), 'ok')
  } finally {
    await new Promise((done) => server.close(done))
  }
})

test('开不起来（不是坏端口）照常抛出去', async () => {
  const server = createServer()
  server.listen = () => { queueMicrotask(() => server.emit('error', Object.assign(new Error('EACCES'), { code: 'EACCES' }))); return server }
  await assert.rejects(listenLocal(server), /EACCES/)
})
