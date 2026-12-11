import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { EventEmitter } from 'node:events'
import net from 'node:net'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PassThrough } from 'node:stream'
import { WebSocket } from 'ws'
import { createCdpBridge, createPanelServer } from '../../app/browser/proxy.mjs'
import { encodeFrame, encodeJson } from '../../app/browser/frames.mjs'
import { hostEnv } from '../../app/browser/env.mjs'

const here = fileURLToPath(new URL('.', import.meta.url))
const fakeHost = join(here, 'fixtures', 'fake-host.mjs')

// 照真宿主的约定带 --browser-host（假宿主不带这个就当没被拉起来，见 fixtures/fake-host.mjs 开头）
const spawnFakeHost = (env = {}, args = ['--bot', 'bot-a']) =>
  spawn(process.execPath, [fakeHost, '--browser-host', ...args], {
    stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe'],
    env: { ...process.env, ...env },
    windowsHide: true,
  })

const waitFor = async (ok, ms = 10000) => {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (ok()) return
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error('等太久了')
}

// 连上去会怎样：返回 HTTP 状态码，连上了返回 'opened'
const statusOf = (url, options = {}) =>
  new Promise((resolve) => {
    const ws = new WebSocket(url, options)
    ws.on('unexpected-response', (_req, res) => resolve(res.statusCode))
    ws.on('error', () => {})
    ws.on('open', () => {
      ws.close()
      resolve('opened')
    })
  })

// 连一个客户端：上一个连接还在收尾的时候这里会碰到 409，等一下再连
const connectClient = async (url) => {
  for (let i = 0; i < 100; i += 1) {
    const ws = new WebSocket(url)
    ws.on('error', () => {})
    const status = await new Promise((resolve) => {
      ws.on('unexpected-response', (_req, res) => resolve(res.statusCode))
      ws.on('error', () => resolve('error'))
      ws.on('open', () => resolve('opened'))
    })
    if (status === 'opened') return ws
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error('连不上')
}

// 假的宿主对端：代理把 CDP 命令写进 toHost，宿主把回包用 push() 交回去
const fakeHostPipe = () => {
  const child = new EventEmitter()
  const toHost = new PassThrough()
  const fromHost = new EventEmitter()
  child.stdio = [null, null, null, toHost, fromHost]
  const commands = []
  let buf = Buffer.alloc(0)
  toHost.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk])
    let i
    while ((i = buf.indexOf(0)) >= 0) {
      const text = buf.subarray(0, i).toString('utf8')
      buf = buf.subarray(i + 1)
      commands.push(JSON.parse(text))
    }
  })
  const reply = (message) => fromHost.emit('data', Buffer.concat([Buffer.from(JSON.stringify(message), 'utf8'), Buffer.from([0])]))
  const push = (chunk) => fromHost.emit('data', chunk)
  return { child, commands, reply, push }
}

test('给宿主的环境变量里没有钥匙', () => {
  const env = hostEnv(
    { PATH: 'C:\\bin', DEEPSEEK_API_KEY: 'a', GITHUB_TOKEN: 'b', my_secret: 'c', PASSWORD: 'd' },
    { pipe: '\\\\.\\pipe\\p', token: 'tok' },
  )
  assert.deepEqual(Object.keys(env).sort(), ['PATH', 'SIDEMATE_PANEL_PIPE', 'SIDEMATE_PANEL_TOKEN'])
  assert.equal(env.PATH, 'C:\\bin')
  assert.equal(env.SIDEMATE_PANEL_PIPE, '\\\\.\\pipe\\p')
  assert.equal(env.SIDEMATE_PANEL_TOKEN, 'tok')
})

test('调试管道上的消息原样来回，中文和长消息也不乱', async () => {
  const bridge = await createCdpBridge()
  const child = spawnFakeHost()
  bridge.attach(child)
  const ws = new WebSocket(bridge.url)
  ws.on('error', () => {})
  await once(ws, 'open')
  ws.send(JSON.stringify({ id: 1, method: 'Browser.getVersion' }))
  const [first] = await once(ws, 'message')
  const reply = JSON.parse(first.toString())
  assert.equal(reply.id, 1)
  assert.equal(reply.result.method, 'Browser.getVersion')

  const big = `中文${'x'.repeat(1024 * 1024)}`
  ws.send(JSON.stringify({ id: 2, method: 'Runtime.evaluate', text: big }))
  const [second] = await once(ws, 'message')
  const back = JSON.parse(second.toString())
  assert.equal(back.id, 2)
  assert.equal(back.result.text, big)

  ws.close()
  await bridge.close()
  child.kill()
})

test('口令错、带 Origin 连不上；第二个客户端来了顶掉第一个（同时还是只有一个）', async () => {
  const bridge = await createCdpBridge()
  const wrong = bridge.url.replace(/\/devtools\/browser\/.*$/, '/devtools/browser/wrongtoken')
  assert.equal(await statusOf(wrong), 400)
  const sameLength = bridge.url.slice(0, -1) + (bridge.url.endsWith('0') ? '1' : '0') // 一样长、就差一个字符
  assert.equal(await statusOf(sameLength), 400)
  assert.equal(await statusOf(bridge.url, { origin: 'https://evil.example' }), 403)
  const first = new WebSocket(bridge.url)
  first.on('error', () => {})
  await once(first, 'open')
  const firstClosed = once(first, 'close')
  // dsh 每段会话一个 Playwright MCP：清空对话以后新会话连上来，旧的那个一直不走
  const second = new WebSocket(bridge.url)
  second.on('error', () => {})
  await once(second, 'open')
  await firstClosed
  second.close()
  await bridge.close()
})

test('顶掉旧客户端：先让宿主摘下页面，再转新客户端的命令（顺序不能反）', async () => {
  const bridge = await createCdpBridge()
  const host = fakeHostPipe()
  bridge.attach(host.child)
  const first = await connectClient(bridge.url)
  first.send(JSON.stringify({ id: 1, method: 'Target.setAutoAttach', params: { autoAttach: true } }))
  await waitFor(() => host.commands.length === 1)
  const second = await connectClient(bridge.url)
  second.send(JSON.stringify({ id: 1, method: 'Target.setAutoAttach', params: { autoAttach: true } }))
  await waitFor(() => host.commands.length === 3)
  assert.deepEqual(host.commands.map((one) => [one.method, one.params?.autoAttach]), [
    ['Target.setAutoAttach', true],
    ['Target.setAutoAttach', false], // 代理替旧客户端摘页面
    ['Target.setAutoAttach', true],
  ])
  // 旧客户端那条命令的迟到回包：不给新客户端；新客户端自己的照给
  const got = []
  second.on('message', (data) => got.push(JSON.parse(data.toString())))
  host.reply({ id: 1, result: { stale: true } })
  host.reply({ id: 1, result: { fresh: true } })
  await waitFor(() => got.length === 1)
  assert.deepEqual(got[0].result, { fresh: true })
  second.close()
  await bridge.close()
})

test('地址在关掉之前一直不变', async () => {
  const bridge = await createCdpBridge()
  const url = bridge.url
  const child = spawnFakeHost()
  bridge.attach(child)
  bridge.detach()
  assert.equal(bridge.url, url)
  await bridge.close()
  child.kill()
})

test('面板线：口令不对的连接被断开，对口的才通', async () => {
  const panel = createPanelServer({ bot: 'bot-a' })
  const frames = []
  const pages = []
  panel.onFrame((frame) => frames.push(frame))
  panel.onPages((list) => pages.push(list))

  const bad = spawnFakeHost({ SIDEMATE_PANEL_PIPE: panel.pipe, SIDEMATE_PANEL_TOKEN: 'wrong' })
  const [badCode] = await once(bad, 'exit')
  assert.equal(badCode, 0) // 口令不对：主进程断开，宿主自己退

  const good = spawnFakeHost({ SIDEMATE_PANEL_PIPE: panel.pipe, SIDEMATE_PANEL_TOKEN: panel.token })
  await panel.ready
  await waitFor(() => pages.length > 0)
  assert.equal(pages[0][0].url, 'about:blank')

  panel.view(true, 1280)
  await waitFor(() => frames.length > 0)
  assert.equal(frames[0].width, 640)
  assert.equal(frames[0].height, 480)

  const echoes = []
  good.stdout.on('data', (chunk) => {
    for (const line of String(chunk).split('\n')) if (line.trim()) echoes.push(JSON.parse(line))
  })
  panel.input({ type: 'mouseDown', x: 3, y: 4 })
  panel.text('你好，世界')
  await waitFor(() => echoes.length >= 2)
  assert.equal(echoes[0].echo, 'input')
  assert.equal(echoes[0].event.x, 3)
  assert.equal(echoes[1].echo, 'text')
  assert.equal(echoes[1].text, '你好，世界')

  panel.close()
  good.kill()
})

test('没对上 hello 就发画面的连接被断开，画面也没进面板', async () => {
  const panel = createPanelServer({ bot: 'bot-a', helloTimeoutMs: 5000 })
  const frames = []
  panel.onFrame((frame) => frames.push(frame))

  const socket = net.connect(panel.pipe)
  socket.on('error', () => {})
  await once(socket, 'connect')
  socket.write(encodeFrame({ width: 640, height: 480, jpeg: Buffer.from([1, 2, 3]) }))
  await once(socket, 'close')
  assert.equal(frames.length, 0) // 没报口令：画面不往外转
  panel.close()
})

test('连上不报口令，到点就断开', async () => {
  const panel = createPanelServer({ bot: 'bot-a', helloTimeoutMs: 200 })
  const socket = net.connect(panel.pipe)
  socket.on('error', () => {})
  await once(socket, 'connect')
  const start = Date.now()
  await once(socket, 'close')
  assert.ok(Date.now() - start < 3000) // 到点就断，不等它自己超时
  panel.close()
})

test('客户端断开：代理让宿主摘下页面，上一个客户端的迟到回包不给新客户端', async () => {
  const bridge = await createCdpBridge()
  const host = fakeHostPipe()
  bridge.attach(host.child)

  const first = new WebSocket(bridge.url)
  first.on('error', () => {})
  await once(first, 'open')
  first.send(JSON.stringify({ id: 1, method: 'Target.getTargets' }))
  await waitFor(() => host.commands.length === 1)

  first.close()
  await once(first, 'close')
  // 客户端走了：代理得让宿主把挂上的页面摘下来，不然下一个客户端看不到页面
  await waitFor(() => host.commands.some((c) => c.method === 'Target.setAutoAttach'))
  const detach = host.commands.find((c) => c.method === 'Target.setAutoAttach')
  assert.equal(detach.params.autoAttach, false)
  assert.equal(detach.params.waitForDebuggerOnStart, false)
  assert.equal(detach.params.flatten, true)
  assert.ok(detach.id < 0) // 代理自己用的 id：不跟客户端的 id 撞

  const second = await connectClient(bridge.url)
  second.send(JSON.stringify({ id: 1, method: 'Browser.getVersion' }))
  await waitFor(() => host.commands.some((c) => c.method === 'Browser.getVersion')) // 代理把命令交给宿主了

  host.reply({ id: 1, result: { stale: true } }) // 上一个客户端的迟到回包
  host.reply({ id: 1, result: { fresh: true } }) // 新客户端的回包

  const [data] = await once(second, 'message')
  const got = JSON.parse(data.toString())
  assert.equal(got.result.fresh, true)
  assert.equal(got.result.stale, undefined) // 迟到的那条不给新客户端

  second.close()
  await bridge.close()
})

test('代理自己发的命令的回包不给客户端', async () => {
  const bridge = await createCdpBridge()
  const host = fakeHostPipe()
  bridge.attach(host.child)
  const ws = new WebSocket(bridge.url)
  ws.on('error', () => {})
  await once(ws, 'open')
  ws.send(JSON.stringify({ id: 5, method: 'Browser.getVersion' }))
  await waitFor(() => host.commands.some((c) => c.method === 'Browser.getVersion')) // 代理把命令交给宿主了
  host.reply({ id: -1, result: { mine: true } }) // 代理自己的回包
  host.reply({ id: 5, result: { ok: true } })
  const [data] = await once(ws, 'message')
  assert.equal(JSON.parse(data.toString()).result.ok, true)
  ws.close()
  await bridge.close()
})

test('大回包：拼包是线性的，不会把主线程卡住', async () => {
  const bridge = await createCdpBridge()
  const host = fakeHostPipe()
  bridge.attach(host.child)
  const ws = new WebSocket(bridge.url)
  ws.on('error', () => {})
  await once(ws, 'open')

  ws.send(JSON.stringify({ id: 1, method: 'Page.captureScreenshot' }))
  await waitFor(() => host.commands.some((c) => c.method === 'Page.captureScreenshot')) // 代理把命令交给宿主了

  const text = `{"id":1,"result":{"blob":"${'a'.repeat(64 * 1024 * 200)}"}}`
  const stream = Buffer.concat([Buffer.from(text, 'utf8'), Buffer.from([0])])
  const origConcat = Buffer.concat
  let bigConcat = 0
  Buffer.concat = (list, total) => {
    const out = origConcat(list, total)
    if (out.length > 1024 * 1024) bigConcat += 1
    return out
  }
  const t0 = performance.now()
  try {
    for (let off = 0; off < stream.length; off += 64 * 1024) {
      host.push(stream.subarray(off, Math.min(off + 64 * 1024, stream.length)))
    }
  } finally {
    Buffer.concat = origConcat
  }
  const elapsed = performance.now() - t0
  const [data] = await once(ws, 'message')
  assert.equal(data.toString(), text) // 拼出来的东西一个字不差
  assert.ok(bigConcat <= 3, `大回包拼了 ${bigConcat} 次（应该就一两次）`)
  assert.ok(elapsed < 1000, `拼包花了 ${Math.round(elapsed)} 毫秒`)
  ws.close()
  await bridge.close()
})

test('面板：巨大的 JSON 包丢掉这一包，管道不断', async () => {
  const panel = createPanelServer({ bot: 'bot-a' })
  const pages = []
  panel.onPages((list) => pages.push(list))
  const socket = net.connect(panel.pipe)
  socket.on('error', () => {})
  await once(socket, 'connect')
  socket.write(encodeJson({ type: 'hello', token: panel.token, bot: 'bot-a' }))
  await panel.ready

  socket.write(encodeJson({ type: 'pages', pages: [{ id: 'p1', url: 'x'.repeat(2 * 1024 * 1024) }] }))
  socket.write(encodeJson({ type: 'pages', pages: [{ id: 'p2', url: 'about:blank' }] }))
  await waitFor(() => pages.length > 0)
  assert.equal(pages[0][0].url, 'about:blank') // 后面这一包照样收到：管道没断
  socket.destroy()
  panel.close()
})
