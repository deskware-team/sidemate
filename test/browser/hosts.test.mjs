import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn as nodeSpawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocket } from 'ws'
import { createHosts } from '../../app/browser/hosts.mjs'

const here = fileURLToPath(new URL('.', import.meta.url))
const fakeHost = join(here, 'fixtures', 'fake-host.mjs')

const waitFor = async (ok, ms = 15000) => {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (ok()) return
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error('等太久了')
}

function makeHosts(over = {}) {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-browser-'))
  const children = []
  const writes = [] // 往宿主调试管道里写的东西
  const spawn = (command, args, options) => {
    const child = nodeSpawn(command, args, options)
    children.push(child)
    const sock = child.stdio[3]
    const write = sock.write.bind(sock)
    sock.write = (chunk, ...rest) => {
      writes.push(chunk.toString('utf8'))
      return write(chunk, ...rest)
    }
    return child
  }
  const hosts = createHosts({
    command: process.execPath,
    baseArgs: [fakeHost],
    profileDir: (id) => join(root, id, 'profile'),
    downloadsDir: (id) => join(root, id, 'downloads'),
    spawn,
    ...over,
  })
  return { hosts, children, root, writes }
}

const dead = (child) => child.exitCode !== null || child.signalCode !== null

// 连上去的结果：连上了是 'opened'，被挡了是 HTTP 状态码
const connect = (url) =>
  new Promise((resolve) => {
    const ws = new WebSocket(url)
    ws.on('error', () => {})
    ws.on('unexpected-response', (_req, res) => resolve({ ws, status: res.statusCode }))
    ws.on('open', () => resolve({ ws, status: 'opened' }))
  })

test('地址先给出来，宿主等客户端连进来才起', async () => {
  const { hosts, children } = makeHosts()
  const url = await hosts.endpointFor('bot1')
  assert.match(url, /^ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[0-9a-f]{48}$/)
  assert.equal(children.length, 0) // 只建了桥，没起宿主

  const ws = new WebSocket(url)
  ws.on('error', () => {})
  await once(ws, 'open')
  ws.send(JSON.stringify({ id: 1, method: 'Browser.getVersion' }))
  const [data] = await once(ws, 'message')
  assert.equal(JSON.parse(data.toString()).id, 1)
  assert.equal(children.length, 1)
  ws.close()
  await hosts.stopAll()
})

test('同一个 bot 并发要两次只起一个宿主', async () => {
  const { hosts, children } = makeHosts()
  await Promise.all([hosts.ensure('bot1'), hosts.ensure('bot1')])
  assert.equal(children.length, 1)
  await hosts.stopAll()
})

test('同时只留一个 WebSocket 客户端（后来的顶掉先来的），宿主也只起一个', async () => {
  const { hosts, children } = makeHosts()
  const url = await hosts.endpointFor('bot1')
  const a = await connect(url)
  assert.equal(a.status, 'opened')
  const aClosed = once(a.ws, 'close')
  const b = await connect(url)
  assert.equal(b.status, 'opened')
  await aClosed
  const opened = b
  opened.ws.send(JSON.stringify({ id: 1, method: 'Browser.getVersion' }))
  const [data] = await once(opened.ws, 'message')
  assert.equal(JSON.parse(data.toString()).id, 1)
  assert.equal(children.length, 1)
  opened.ws.close()
  await hosts.stopAll()
})

test('MCP 那项里口令只在环境变量里，两次给的地址一样', async () => {
  const { hosts } = makeHosts()
  const one = await hosts.mcpServerFor('bot1', { nodePath: 'node', cliPath: 'cli.mjs', outputDir: 'out' })
  const two = await hosts.mcpServerFor('bot1', { nodePath: 'node', cliPath: 'cli.mjs', outputDir: 'out' })
  assert.equal(one.name, 'browser')
  assert.equal(one.command, 'node')
  assert.deepEqual(one.args, ['cli.mjs', '--browser', 'chromium', '--output-dir', 'out', '--image-responses', 'omit'])
  assert.equal(one.env.length, 1)
  assert.equal(one.env[0].name, 'PLAYWRIGHT_MCP_CDP_ENDPOINT')
  assert.match(one.env[0].value, /devtools\/browser\/[0-9a-f]{48}$/)
  assert.ok(!one.args.join(' ').includes('devtools')) // 口令不进命令行
  assert.equal(one.env[0].value, two.env[0].value)
  await hosts.stopAll()
})

test('面板：开着画面能收到帧，人的操作宿主收到了', async () => {
  const { hosts, children } = makeHosts()
  await hosts.endpointFor('bot1')
  const panel = hosts.panelOf('bot1')
  const frames = []
  panel.onFrame((frame) => frames.push(frame))
  panel.view(true, 1280) // 开着画面就自动起宿主
  await waitFor(() => children.length === 1)

  const echoes = []
  children[0].stdout.on('data', (chunk) => {
    for (const line of String(chunk).split('\n')) if (line.trim()) echoes.push(JSON.parse(line))
  })
  await waitFor(() => frames.length > 0)
  assert.equal(frames[0].width, 640)

  panel.input({ type: 'mouseDown', x: 3, y: 4 })
  panel.text('你好，世界')
  await waitFor(() => echoes.length >= 2)
  assert.equal(echoes[0].echo, 'input')
  assert.equal(echoes[0].event.x, 3)
  assert.equal(echoes[1].echo, 'text')
  assert.equal(echoes[1].text, '你好，世界')
  await hosts.stopAll()
})

test('页签和地址栏那几条：activate、open、navigate 都发到宿主；宿主没起时 open 先把它起起来', async () => {
  const { hosts, children } = makeHosts()
  await hosts.endpointFor('bot1')
  const panel = hosts.panelOf('bot1')
  const frames = []
  panel.onFrame((frame) => frames.push(frame))
  panel.view(true, 1280) // 开着画面就自动起宿主
  await waitFor(() => frames.length > 0) // 有帧了：宿主连上面板线了
  const echoes = []
  children[0].stdout.on('data', (chunk) => {
    for (const line of String(chunk).split('\n')) if (line.trim()) echoes.push(JSON.parse(line))
  })
  panel.activate(12)
  panel.open('about:blank')
  panel.navigate('https://www.gov.cn/')
  await waitFor(() => echoes.length >= 3)
  assert.deepEqual(echoes.map((one) => one.echo), ['activate', 'open', 'navigate'])
  assert.equal(echoes[0].id, 12)
  assert.equal(echoes[1].url, 'about:blank')
  assert.equal(echoes[2].url, 'https://www.gov.cn/')
  // 宿主没起（地址栏回车、网页卡点开）：open 先把宿主起起来，再开那一页
  const cold = hosts.panelOf('bot2')
  cold.open('https://example.com/')
  await waitFor(() => children.length === 2)
  const coldEchoes = []
  children[1].stdout.on('data', (chunk) => {
    for (const line of String(chunk).split('\n')) if (line.trim()) coldEchoes.push(JSON.parse(line))
  })
  await waitFor(() => coldEchoes.some((one) => one.echo === 'open'))
  assert.equal(coldEchoes.find((one) => one.echo === 'open').url, 'https://example.com/')
  await hosts.stopAll()
})

test('闲着没人用就把宿主收了，地址不变，再连又起来', async () => {
  const { hosts, children } = makeHosts({ idleMs: 300 })
  const url = await hosts.endpointFor('bot1')
  const ws = new WebSocket(url)
  ws.on('error', () => {})
  await once(ws, 'open')
  ws.send(JSON.stringify({ id: 1, method: 'Browser.getVersion' }))
  await once(ws, 'message')
  assert.equal(children.length, 1)
  ws.close()

  await waitFor(() => dead(children[0])) // 没人用了，宿主自己被收掉
  assert.equal(await hosts.endpointFor('bot1'), url) // 地址不变

  const again = new WebSocket(url)
  again.on('error', () => {})
  await once(again, 'open')
  again.send(JSON.stringify({ id: 2, method: 'Browser.getVersion' }))
  const [data] = await once(again, 'message')
  assert.equal(JSON.parse(data.toString()).id, 2)
  assert.equal(children.length, 2) // 再连又起来了
  again.close()
  await hosts.stopAll()
})

test('宿主不退就杀进程树', async () => {
  const { hosts, children } = makeHosts({
    closeWaitMs: 500,
    env: { ...process.env, FAKE_HOST_STUBBORN: '1' },
  })
  await hosts.ensure('bot1')
  assert.equal(children.length, 1)
  await hosts.stop('bot1')
  assert.ok(dead(children[0])) // 不听 close 的宿主被杀了
  await hosts.stopAll()
})

test('宿主自己崩了会报 exited，下次用到再起', async () => {
  const { hosts, children } = makeHosts()
  const events = []
  hosts.onEvent((event) => events.push(event))
  await hosts.ensure('bot1')
  children[0].kill()
  await waitFor(() => events.some((e) => e.type === 'exited' && e.botId === 'bot1'))
  await hosts.ensure('bot1')
  assert.equal(children.length, 2)
  await hosts.stopAll()
})

test('宿主起不来：客户端被断开，并报 start-failed', async () => {
  const { hosts, children } = makeHosts({
    startTimeoutMs: 1000,
    env: { ...process.env, FAKE_HOST_NO_PANEL: '1' },
  })
  const events = []
  hosts.onEvent((event) => events.push(event))
  const url = await hosts.endpointFor('bot1')
  const ws = new WebSocket(url)
  ws.on('error', () => {})
  await once(ws, 'open')
  ws.send(JSON.stringify({ id: 1, method: 'Browser.getVersion' }))
  await once(ws, 'close') // 宿主起不来：这个客户端被断开
  await waitFor(() => events.some((e) => e.type === 'start-failed' && e.botId === 'bot1'))
  const failed = events.find((e) => e.type === 'start-failed')
  assert.ok(failed.error)
  assert.equal(children.length, 1)
  await hosts.stopAll()
})

test('stopAll 以后没有残留进程', async () => {
  const { hosts, children } = makeHosts()
  await hosts.ensure('bot1')
  await hosts.ensure('bot2')
  assert.equal(children.length, 2)
  await hosts.stopAll()
  for (const child of children) assert.ok(dead(child))
})

test('宿主没打招呼就退出：马上失败，不用白等 20 秒', async () => {
  const { hosts, children } = makeHosts({
    startTimeoutMs: 20000,
    env: { ...process.env, FAKE_HOST_EXIT: '1' },
  })
  const t0 = Date.now()
  await assert.rejects(() => hosts.ensure('bot1'))
  assert.ok(Date.now() - t0 < 5000) // 宿主退了就知道，不用等满 20 秒
  assert.equal(children.length, 1)
  await hosts.stopAll()
})

test('正在停的时候来的 ensure：等它停完再起新的', async () => {
  const { hosts, children } = makeHosts({
    closeWaitMs: 500,
    env: { ...process.env, FAKE_HOST_STUBBORN: '1' },
  })
  await hosts.ensure('bot1')
  assert.equal(children.length, 1)
  const stopping = hosts.stop('bot1') // 宿主不听 close：会拖一会儿
  await hosts.ensure('bot1') // 这时候来的：要等停完再起新的
  assert.equal(children.length, 2)
  await stopping
  await hosts.stopAll()
})

test('桥起失败：清掉缓存，下次再试', async () => {
  let calls = 0
  const fakeBridge = {
    url: 'ws://127.0.0.1:1/devtools/browser/fake',
    onClient() {},
    onClose() {},
    hasClient() {
      return false
    },
    attach() {},
    detach() {},
    close() {},
  }
  const { hosts } = makeHosts({
    createBridge: () => {
      calls += 1
      return calls === 1 ? Promise.reject(new Error('boom')) : Promise.resolve(fakeBridge)
    },
  })
  await assert.rejects(() => hosts.endpointFor('bot1'))
  assert.equal(await hosts.endpointFor('bot1'), fakeBridge.url) // 第二次成了
  assert.equal(calls, 2)
  await hosts.stopAll()
})

test('收宿主时发的 Browser.close 用保留的 id，不跟客户端的 id 撞', async () => {
  const { hosts, writes } = makeHosts()
  await hosts.ensure('bot1')
  await hosts.stop('bot1')
  const messages = writes
    .filter((w) => w.endsWith('\0'))
    .map((w) => JSON.parse(w.slice(0, -1)))
  const close = messages.find((m) => m.method === 'Browser.close')
  assert.ok(close, '没发 Browser.close')
  assert.ok(close.id < 0, `Browser.close 用的 id 是 ${close.id}，会跟客户端的 id 撞`)
  await hosts.stopAll()
})
