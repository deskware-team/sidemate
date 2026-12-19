import { appendFileSync } from 'node:fs'
import { createServer } from 'node:http'

// 临时排查用的日志（FAKE_LOG 指向文件时才写）：下次再冒出「连接断了」，这里有现场
const LOG = process.env.FAKE_LOG || ''
function log(...parts) {
  if (!LOG) return
  try { appendFileSync(LOG, `[${new Date().toISOString()}] pid ${process.pid} ${parts.join(' ')}\n`) } catch { /* 写不动就算了 */ }
}

function frame(event) {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`
}

function messageStream({ id = 'm', usage, blocks, stop }) {
  const counts = usage ?? { input_tokens: 3, output_tokens: 2 }
  const stopReason = stop ?? (blocks.some(block => block.type === 'tool') ? 'tool_use' : 'end_turn')
  let body = frame({
    type: 'message_start',
    message: {
      id,
      type: 'message',
      role: 'assistant',
      content: [],
      model: 'deepseek-flash',
      usage: { ...counts, output_tokens: 0 },
    },
  })
  blocks.forEach((block, index) => {
    if (block.type === 'tool') {
      body += frame({
        type: 'content_block_start',
        index,
        content_block: { type: 'tool_use', id: block.id, name: block.name, input: block.input ?? {} },
      })
    } else {
      body += frame({
        type: 'content_block_start',
        index,
        content_block: { type: 'text', text: '' },
      }) + frame({
        type: 'content_block_delta',
        index,
        delta: { type: 'text_delta', text: block.text ?? '' },
      })
    }
    body += frame({ type: 'content_block_stop', index })
  })
  body += frame({
    type: 'message_delta',
    delta: { stop_reason: stopReason },
    usage: { output_tokens: counts.output_tokens },
  }) + frame({ type: 'message_stop' })
  return body
}

function blocksFor(step, nth) {
  if (Array.isArray(step.blocks)) {
    return step.blocks.map((block, index) => (
      block.type === 'tool' ? { ...block, id: block.id ?? `tool-${nth}-${index}` } : block
    ))
  }
  if (step.kind === 'tool') {
    return [{ type: 'tool', name: step.name, input: step.input, id: step.id ?? `tool-${nth}` }]
  }
  const texts = step.chunks ?? [step.text]
  return texts.map(text => ({ type: 'text', text }))
}

function bodyFor(step, nth) {
  if (step.kind !== 'text' && step.kind !== 'tool' && step.kind !== 'script') return ''
  const usage = step.usage ?? (step.kind === 'tool'
    ? { input_tokens: 5, output_tokens: 4 }
    : { input_tokens: 3, output_tokens: 2 })
  return messageStream({
    id: step.kind === 'tool' ? (step.messageId ?? 'm') : (step.id ?? 'm'),
    usage,
    blocks: blocksFor(step, nth),
    stop: step.stop,
  })
}

function isSearch(body) {
  return Array.isArray(body?.tools) && body.tools.some(tool => tool?.type === 'web_search_20250305')
}

// rc.3 的搜索走 DeepSeek 的 Search API：dsh 往 {searchBaseURL}/search 发一个 POST，
// 回 {"results":[{url,title,snippet}]}。请求头是 Authorization: Bearer 钥匙。
function isSearchApi(url) {
  return String(url ?? '').split('?')[0].endsWith('/search')
}

const SEARCH_API_BODY = JSON.stringify({
  results: [{ url: 'https://example.com/a', title: '资料', snippet: '一段摘要' }],
})

const SEARCH_BODY = JSON.stringify({
  content: [{
    type: 'web_search_tool_result',
    content: [{ type: 'web_search_result', url: 'https://example.com/a', title: '资料' }],
  }],
})

// dsh 给会话起名字的那次额外调用：系统提示是它自己的那几句英文
function isTitle(body) {
  return JSON.stringify(body?.system ?? '').includes('concise title')
}

// 假服务不要自己把连接掐断：
// dsh 那头把连接 pooled 起来（同一个连接连着发好几次请求）。服务端把空闲连接关掉（Node 默认 5 秒）
// 或者把慢请求掐掉的话，客户端下一次请求可能就撞上一条已经关掉的连接 → 那边报「连接断了」（TRANSPORT）。
// 所以这里：空闲连接不关、慢请求不掐；客户端自己掐掉的连接只是 socket error，不把整个测试带崩。
function keepAliveForever(server) {
  server.keepAliveTimeout = 0
  server.requestTimeout = 0
  server.on('clientError', (error, socket) => {
    log('clientError', error?.code || error?.message || 'error')
    try { socket.destroy() } catch { /* 已经断了就算了 */ }
  })
}

// WHATWG fetch（undici）不往这些端口发请求：算「坏端口」，请求连都不发，直接报 bad port
// （https://fetch.spec.whatwg.org/#block-bad-port；undici lib/web/fetch/constants.js 的 badPorts）。
// 假服务让系统随机给一个端口，偶尔就落在这些端口上（4045、4190 这些）：
// dsh 的请求发不出去 → dsh 报「transport failed」（网络错）→ 这一轮看着像连不上模型服务，
// 其实跟回包没关系。所以挑端口的时候把这些跳掉。
const BAD_PORTS = new Set([
  '1', '7', '9', '11', '13', '15', '17', '19', '20', '21', '22', '23', '25', '37', '42', '43', '53', '69', '77', '79',
  '87', '95', '101', '102', '103', '104', '109', '110', '111', '113', '115', '117', '119', '123', '135', '137',
  '139', '143', '161', '179', '389', '427', '465', '512', '513', '514', '515', '526', '530', '531', '532',
  '540', '548', '554', '556', '563', '587', '601', '636', '989', '990', '993', '995', '1719', '1720', '1723',
  '2049', '3659', '4045', '4190', '5060', '5061', '6000', '6566', '6665', '6666', '6667', '6668', '6669', '6679',
  '6697', '10080',
])

// 端口在 fetch 的坏端口名单里吗（在名单里：请求发不出去，不能用）
export function portIsUsable(port) {
  return !BAD_PORTS.has(String(port))
}

// title：起名字那次回什么（不算进 calls，剧本照旧只看干活的那几次请求）
export function startFake({ respond, expectKey, title = '测试任务名' } = {}) {
  const calls = []
  const titles = []
  const sockets = new Set()
  const server = createServer((req, res) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      let body
      try {
        body = raw ? JSON.parse(raw) : {}
      } catch {
        body = { raw }
      }
      const bearer = String(req.headers['authorization'] ?? '')
      const keyed = req.headers['x-api-key'] === expectKey || bearer === `Bearer ${expectKey}`
      if (expectKey !== undefined && !keyed) {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end('{"error":{"type":"authentication_error","message":"unauthorized"}}')
        return
      }
      // Search API 的请求不算干活那几次请求：不让它占掉剧本的步数。
      if (isSearchApi(req.url)) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(SEARCH_API_BODY)
        return
      }
      if (isSearch(body)) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(SEARCH_BODY)
        return
      }
      if (isTitle(body)) {
        titles.push(body)
        log('title request peer', req.socket.remotePort)
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
        res.end(messageStream({ id: 'title', usage: { input_tokens: 1, output_tokens: 1 }, blocks: [{ type: 'text', text: title }] }))
        return
      }
      calls.push(body)
      log('request', req.method, req.url, 'peer', req.socket.remotePort, 'calls', calls.length)
      let step = { kind: 'text', text: '好了' }
      try {
        step = respond?.(body, calls.length) ?? step
      } catch (error) {
        // 剧本自己出错：回一个 500，别把这一次请求晾着（晾着的话客户端那边是「连接断了」）
        log('respond failed', error?.message || 'error')
        res.writeHead(500, { 'content-type': 'application/json' })
        res.end('{"error":{"type":"api_error","message":"fake failed"}}')
        return
      }
      if (step.kind === 'hang') return
      if (step.kind === 'status') {
        res.writeHead(step.status, { 'content-type': 'application/json' })
        res.end(step.body ?? '{"error":{"type":"api_error","message":"no"}}')
        return
      }
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      res.end(bodyFor(step, calls.length))
      log('answered peer', req.socket.remotePort, 'calls', calls.length)
    })
  })
  keepAliveForever(server)
  server.on('connection', (socket) => {
    sockets.add(socket)
    log('connection peer', socket.remotePort)
    // 客户端自己掐掉的连接（它不要了）：只是 socket error，不当作没处理的事件把整个测试带崩
    socket.on('error', (error) => log('socket error', error?.code || error?.message || 'error', 'peer', socket.remotePort))
    socket.on('close', () => sockets.delete(socket))
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    // 端口让系统随机给；落在 fetch 的坏端口名单里就换一个再听（见上面的 BAD_PORTS）
    const listen = () => {
      server.listen(0, '127.0.0.1', () => {
        const { port } = server.address()
        if (!portIsUsable(port)) {
          log('bad port, listen again', port)
          server.close(() => listen())
          return
        }
        log('listen port', port)
        resolve({
          url: `http://127.0.0.1:${port}`,
          calls,
          titles,
          close() {
            // 收服务分两步：先不接新请求，给在路上的响应一点时间，再掐剩下的连接。
            // 一上来就掐，客户端那边看到的是「连接断了」（TRANSPORT），不是干净的结束。
            log('close port', port)
            server.close()
            return new Promise((done) => {
              setTimeout(() => {
                for (const socket of sockets) socket.destroy()
                server.close(() => done())
              }, 100)
            })
          },
        })
      })
    }
    listen()
  })
}
