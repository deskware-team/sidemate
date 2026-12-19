// 主进程这一侧跟浏览器宿主之间的两条线。
//
// 1) CDP 调试管道（给模型用的 Playwright MCP）：宿主只开 --remote-debugging-pipe，命令走它的 fd3、回复走 fd4。
//    这里起一个只听 127.0.0.1 的 WebSocket，地址里带一次性口令，把 WebSocket 上的消息跟管道两头对转。
//    宿主不开 TCP 调试端口，只有拿到完整地址（带口令）的人能连上。
//
// 2) 面板线（画面和接管，只有主进程碰得到）：Windows 命名管道，分包用 frames.mjs，网页里的脚本碰不到。

import { randomBytes, timingSafeEqual } from 'node:crypto'
import net from 'node:net'
import { WebSocketServer } from 'ws'
import { createReader, encodeJson, MAX_JSON_PACKET } from './frames.mjs'

// 代理自己用的 id：用负数，跟客户端（Playwright）的正数 id 区间分开。
// （Chromium 只认 32 位有符号的 id：2^31 往上它会报 “Message must have integer 'id' property”。）
export const RESERVED_ID_MAX = -1

// 比口令：长度不同直接不等，同长度用定长比较
function sameToken(given, want) {
  const a = Buffer.from(String(given))
  const b = Buffer.from(String(want))
  return a.length === b.length && timingSafeEqual(a, b)
}

// 一条 CDP 消息的 id：Chromium 和 Playwright 都把 id 写在最前面；没有 id 的就是事件
function idOf(text) {
  const m = /^\{"id":\s*(-?\d+)/.exec(text)
  return m ? Number(m[1]) : null
}

// 调试管道这一头的桥：WebSocket ⇄ 宿主进程的 fd3/fd4。
export async function createCdpBridge() {
  const token = randomBytes(24).toString('hex') // 48 位十六进制口令
  const route = `/devtools/browser/${token}`
  let client = null // 当前那一个 WebSocket 客户端
  const taken = new Set() // 已经占了这个名额的连接（握手成功或者正在握手）
  let child = null // 当前宿主进程
  let sink = null // 往宿主写的口（child.stdio[3]）
  let pending = [] // 还没接上宿主时先存着的消息
  let onClientFn = null
  let onCloseFn = null
  const inFlight = new Set() // 当前客户端在等哪些 id 的回包
  const stale = new Map() // 上一个客户端的迟到回包：id -> 什么时候起不再认它

  const wss = new WebSocketServer({
    host: '127.0.0.1',
    port: 0,
    verifyClient(info, cb) {
      const req = info.req
      if (req.headers.origin) return cb(false, 403, 'Origin not allowed') // 网页里发起的连接一律不要
      if (!sameToken(req.url, route)) return cb(false, 400, 'Bad Request') // 口令错、路径不对
      // 同时只一个客户端，后来的顶掉先来的：dsh 每段会话各起一个 Playwright MCP，清空对话、例行单开的那段
      // 都是新客户端，旧的那个一直连着不走。回 409 的话这个 bot 的浏览器就一直用不了；
      // 被顶掉的那个下次调浏览器工具时 Playwright 会自己重连
      if (taken.size) evict()
      taken.add(req.socket) // 占住名额
      req.socket.on('close', () => taken.delete(req.socket))
      cb(true)
    },
  })

  const write = (message) => {
    if (!sink) return
    try {
      sink.write(Buffer.concat([Buffer.from(message, 'utf8'), Buffer.from([0])]))
    } catch {
      // 宿主已经没了：这批消息丢掉
    }
  }

  const send = (message) => {
    if (sink) write(message)
    else pending.push(message) // 宿主还没起来：先存着，接上管道再按顺序送
  }

  wss.on('connection', (ws) => {
    client = ws
    ws.on('message', (data, isBinary) => {
      const text = isBinary ? Buffer.from(data).toString('utf8') : String(data)
      const id = idOf(text)
      if (id !== null) inFlight.add(id) // 记下这个 id 是谁在等
      send(text)
    })
    ws.on('error', () => {})
    ws.on('close', () => {
      if (client === ws) {
        client = null
        dropClient()
      }
      if (onCloseFn) onCloseFn()
    })
    if (!child && onClientFn) onClientFn() // 主进程在这里起宿主、attach
  })

  // 顶掉现在的客户端：这里同步做完摘页面（dropClient），新客户端的命令一定排在它后面到宿主；
  // 等旧连接自己的 close 事件再做就晚了（那时 client 已经是新的，不会再摘）
  function evict() {
    const old = client
    const sockets = [...taken]
    taken.clear()
    if (old) {
      client = null
      dropClient()
      try { old.terminate() } catch { /* 已经断了 */ }
    }
    for (const socket of sockets) { try { socket.destroy() } catch { /* 已经断了 */ } }
  }

  // 客户端走了：宿主那边挂着的页面要摘下来。
  // Chromium 不会把已经挂上的页面再报给下一个客户端：不摘的话，第二个客户端看到的页面是空的。
  function dropClient() {
    const until = Date.now() + 5000
    for (const id of inFlight) stale.set(id, until) // 还没回包的 id：回包来了直接丢掉
    inFlight.clear()
    send(
      JSON.stringify({
        id: RESERVED_ID_MAX, // 代理自己用的 id：这个回包不转给客户端
        method: 'Target.setAutoAttach',
        params: { autoAttach: false, waitForDebuggerOnStart: false, flatten: true },
      }),
    )
  }

  // 宿主发来的一条消息：该不该转给客户端
  function deliver(message) {
    const id = idOf(message)
    if (id === null) {
      sendToClient(message) // 事件（没有 id）：转给当前客户端
      return
    }
    if (id <= RESERVED_ID_MAX) return // 代理自己发的命令的回包：吞掉
    const until = stale.get(id)
    if (until !== undefined) {
      stale.delete(id)
      if (until > Date.now()) return // 上一个客户端的迟到回包：吞掉
    }
    if (!inFlight.has(id)) return // 不认识的 id：吞掉（Playwright 收到会断开）
    inFlight.delete(id)
    sendToClient(message)
  }

  function sendToClient(message) {
    if (client && client.readyState === 1) client.send(message)
  }

  const url = await new Promise((resolve, reject) => {
    wss.once('error', reject)
    wss.on('listening', () => resolve(`ws://127.0.0.1:${wss.address().port}${route}`))
  })

  function attach(next) {
    child = next
    sink = next.stdio[3]
    sink.on('error', () => {})
    const chunks = [] // 还没凑齐一条消息的块
    next.stdio[4].on('data', (chunk) => {
      // 只在新来的块里找 NUL，找到了一次拼起来。
      // 每来一块就从头扫一遍的话，大回包（一整页截图）会把主线程卡住几秒。
      let rest = chunk
      while (rest.length) {
        const i = rest.indexOf(0)
        if (i < 0) {
          chunks.push(rest)
          break
        }
        const parts = chunks.length ? chunks.concat([rest.subarray(0, i)]) : [rest.subarray(0, i)]
        chunks.length = 0
        deliver(Buffer.concat(parts).toString('utf8'))
        rest = rest.subarray(i + 1)
      }
    })
    next.on('exit', () => {
      if (child === next) detach()
    })
    for (const message of pending) write(message) // 按顺序补送
    pending = []
  }

  function detach() {
    child = null
    sink = null
    pending = []
    const old = client
    client = null
    if (old) {
      try {
        old.close()
      } catch {
        // 已经断了
      }
    }
  }

  async function close() {
    detach()
    for (const ws of wss.clients) ws.terminate()
    await new Promise((resolve) => wss.close(resolve))
  }

  return {
    url, // 地址在 close() 之前一直不变：主进程靠它判断要不要重开会话
    attach,
    detach,
    onClient(fn) {
      onClientFn = fn
    },
    onClose(fn) {
      onCloseFn = fn
    },
    hasClient() {
      return !!client
    },
    close,
  }
}

// 面板线这一头：Windows 命名管道服务，只有对得上口令的那个 bot 的宿主能连上。
export function createPanelServer({ bot, helloTimeoutMs = 5000 }) {
  const token = randomBytes(16).toString('hex') // 32 位十六进制
  const pipe = `\\\\.\\pipe\\sidemate-panel-${randomBytes(16).toString('hex')}`
  const frameCbs = []
  const pagesCbs = []
  const downloadCbs = []
  const closeCbs = []
  const sockets = new Set()
  let host = null // 对上口令的那一个连接
  let closed = false
  let readyResolve
  const ready = new Promise((resolve) => {
    readyResolve = resolve
  })

  const server = net.createServer((socket) => {
    if (closed || host) {
      socket.destroy() // 只认一个连接，别的断开
      return
    }
    sockets.add(socket)
    let greeted = false
    // 连上不报口令就断开：5 秒内没 hello 的连接不是宿主
    const helloTimer = setTimeout(() => socket.destroy(), helloTimeoutMs)
    helloTimer.unref?.()
    const reader = createReader(onPacket, () => socket.destroy(), {
      maxJson: MAX_JSON_PACKET, // 控制消息超过 64 KB：丢掉这一包，管道不断、宿主不退
      onLimit: (info) => console.warn('[browser] 面板来的 JSON 包太大，丢掉这一包：' + info.length),
    })
    socket.on('data', (chunk) => reader.push(chunk))
    socket.on('error', () => {})
    socket.on('close', () => {
      clearTimeout(helloTimer)
      sockets.delete(socket)
      if (host === socket) {
        host = null
        for (const fn of closeCbs) fn()
      }
    })

    function onPacket(packet) {
      const message = packet.message
      if (!greeted) {
        // 第一包必须是 hello：不对口（或者干脆是画面）一律断开，本机别的程序不许往面板里塞东西
        greeted = true
        if (packet.kind !== 'json' || !message || message.type !== 'hello' || !sameToken(message.token, token) || message.bot !== bot) {
          socket.destroy() // 口令或 bot 对不上：断开
          return
        }
        clearTimeout(helloTimer)
        host = socket
        for (const other of sockets) if (other !== socket) other.destroy()
        readyResolve()
        return
      }
      if (socket !== host) {
        socket.destroy() // 只认那个对过口令的连接
        return
      }
      if (packet.kind === 'frame') {
        for (const fn of frameCbs) fn({ width: packet.width, height: packet.height, jpeg: packet.jpeg })
        return
      }
      if (!message) return
      if (message.type === 'pages') for (const fn of pagesCbs) fn(message.pages)
      else if (message.type === 'download') for (const fn of downloadCbs) fn(message)
    }
  })
  server.on('error', () => {})
  server.listen(pipe)

  const send = (message) => {
    if (!host || host.destroyed) return
    try {
      host.write(encodeJson(message))
    } catch {
      // 宿主刚断
    }
  }

  return {
    pipe,
    token,
    ready, // 宿主连上、hello 的口令和 bot 都对上才 resolve
    // fit：{ aspect 看画面那一块的高 / 宽, pageWidth 网页按多宽排 }（给了宿主就照它改页面大小：画面填满、缩放）
    view(on, maxWidth = 1280, fit) {
      const aspect = Number(fit?.aspect)
      const pageWidth = Number(fit?.pageWidth)
      send({ type: 'view', on: !!on, maxWidth, ...(aspect > 0 ? { aspect } : {}), ...(pageWidth > 0 ? { pageWidth } : {}) })
    },
    input(event) {
      send({ type: 'input', event })
    },
    text(text) {
      send({ type: 'text', text })
    },
    send,
    close() {
      closed = true
      for (const socket of sockets) socket.destroy()
      sockets.clear()
      host = null
      try {
        server.close()
      } catch {
        // 已经关了
      }
    },
    onFrame(fn) {
      frameCbs.push(fn)
    },
    onPages(fn) {
      pagesCbs.push(fn)
    },
    onDownload(fn) {
      downloadCbs.push(fn)
    },
    onClose(fn) {
      closeCbs.push(fn)
    },
  }
}
