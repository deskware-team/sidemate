// 信箱的本地服务：给模型发信的三个工具挂在这儿（外加别的模块挂进来的）。
// dsh 的 MCP 客户端会先发 server/discover（新版协议），回 -32601 它才退回 initialize，
// 所以没实现的方法一律回 -32601，别自作主张实现 discover。
// 只回 JSON，不开 SSE；GET 回 405，DELETE 回 200（dsh 会拿这两个探活）。
// 安全：只听 127.0.0.1，口令放请求头里，网页发起的请求（带 Origin）一律拒。
// 口令每个 bot 一个（tokenFor(botId)）：拿着自己的口令改路径冒充别的 bot，对不上回 401。
import { timingSafeEqual } from 'node:crypto'
import { createServer as makeServer } from 'node:http'
import { listenLocal } from '../net/local-port.mjs'

// 比口令：长度不同直接不等，同长度用定长比较
function sameToken(given, want) {
  const a = Buffer.from(String(given))
  const b = Buffer.from(String(want))
  return a.length === b.length && timingSafeEqual(a, b)
}

// 请求体上限 1 MB：超了回 413，别把整份读进内存
const MAX_BODY = 1024 * 1024

// createServer 只给测试换（模拟一次起不来）
export function createMcpServer({ tokenFor, hasBot, listTools, callTool, onEvent = () => {}, createServer = makeServer }) {
  let port = 0
  let ready = null

  const server = createServer((req, res) => {
    handle(req, res).catch(() => {
      try {
        res.writeHead(500)
        res.end()
      } catch { /* 连接已经断了 */ }
    })
  })
  // 常驻监听：起服务、连接上出错都记个事件，别让进程崩
  server.on('error', error => {
    try {
      onEvent({ type: 'server-error', error: String(error?.message ?? error) })
    } catch { /* 记事件也不许砸 */ }
  })

  async function readBody(req) {
    const chunks = []
    let size = 0
    for await (const chunk of req) {
      size += chunk.length
      if (size > MAX_BODY) {
        const error = new Error('request body too large')
        error.tooLarge = true
        throw error
      }
      chunks.push(chunk)
    }
    return Buffer.concat(chunks).toString('utf8')
  }

  // 拒掉一个请求：记个事件（伙伴的工具服务连不上时，日志里看得出是口令不对还是名单里没有这个伙伴；12-10 r8）
  function refuse(status, botId, why) {
    try { onEvent({ type: 'refused', status, bot: botId, why }) } catch { /* 记事件也不许砸 */ }
  }

  async function handle(req, res) {
    // 网页里的脚本发起的连接一律挡掉
    if (req.headers.origin) {
      res.writeHead(403)
      res.end()
      return
    }
    // 先看路径里是哪个 bot，再按它的口令比：口令不对就当没这回事（不认识的 bot 也回 401，不透露有没有这个 bot）
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const match = /^\/mcp\/([A-Za-z0-9_-]+)\/?$/.exec(url.pathname)
    if (!match || !sameToken(req.headers.authorization || '', `Bearer ${tokenFor(match[1])}`)) {
      refuse(401, match ? match[1] : '', req.headers.authorization ? 'token' : 'no-token')
      res.writeHead(401)
      res.end()
      return
    }
    if (!hasBot(match[1])) {
      refuse(404, match[1], 'no-bot')
      res.writeHead(404)
      res.end()
      return
    }
    const botId = match[1]
    if (req.method === 'GET') {
      res.writeHead(405, { allow: 'POST' })
      res.end()
      return
    }
    if (req.method === 'DELETE') {
      res.writeHead(200)
      res.end()
      return
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'POST' })
      res.end()
      return
    }
    if (Number(req.headers['content-length'] || 0) > MAX_BODY) {
      // 请求体照常收掉，不然客户端看到的不是 413，是连接被掐
      req.resume()
      res.writeHead(413)
      res.end()
      return
    }
    let raw
    try {
      raw = await readBody(req)
    } catch (error) {
      if (error?.tooLarge) {
        res.writeHead(413)
        res.end()
        return
      }
      throw error
    }
    let body
    try {
      body = JSON.parse(raw || 'null')
    } catch {
      res.writeHead(400)
      res.end()
      return
    }
    if (!body || typeof body !== 'object') {
      res.writeHead(400)
      res.end()
      return
    }
    const list = Array.isArray(body) ? body : [body]
    const answers = []
    for (const message of list) {
      const answer = await handleRpc(botId, message)
      if (answer) answers.push(answer)
    }
    // 全是通知（没有 id）就不用回内容
    if (!answers.length) {
      res.writeHead(202)
      res.end()
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(Array.isArray(body) ? answers : answers[0]))
  }

  async function handleRpc(botId, message) {
    if (!message || message.id === undefined) return null
    const ok = result => ({ jsonrpc: '2.0', id: message.id, result })
    switch (message.method) {
      case 'initialize':
        return ok({
          protocolVersion: message.params?.protocolVersion ?? '2025-06-18',
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'sidemate', version: '0.1.0' },
        })
      case 'ping':
        return ok({})
      case 'tools/list':
        return ok({ tools: listTools() })
      case 'tools/call': {
        const result = await callTool(botId, message.params?.name, message.params?.arguments ?? {})
        return ok({
          content: [{ type: 'text', text: String(result?.text ?? '') }],
          isError: result?.isError === true,
        })
      }
      default:
        // 包括 server/discover：dsh 靠这个 -32601 退回 initialize
        return { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: `method not found: ${message.method}` } }
    }
  }

  return {
    // 端口由系统分配；端口定下来之后不再变（主进程按服务表指纹判断要不要重开会话）。
    // 失败的结果不缓存：下次 listen() 重来，不然一次没起来以后永远起不来
    listen() {
      if (ready) return ready
      // 随机口避开 fetch 的坏端口名单（../net/local-port.mjs：dsh 用 fetch 连，撞上了整个进程连不上，12-10 r8）
      ready = listenLocal(server).then((got) => { port = got; return got }, (error) => { ready = null; throw error })
      return ready
    },
    get port() {
      return port
    },
    close() {
      return new Promise(resolve => {
        // 不留连接挂住（keep-alive 的 socket 会让 close 一直等）
        server.closeAllConnections?.()
        server.close(() => resolve())
      })
    },
  }
}
