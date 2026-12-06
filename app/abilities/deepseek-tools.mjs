// 识别扫描件和图片（OCR）、读打不开的网页：桌伴主进程里自己起一个小型 MCP 服务（只听
// 127.0.0.1，Streamable HTTP、只回 JSON、不开推送那条流），把这两个工具交给模型。
// 上游是 DeepSeek 的两个接口（或桌伴通行证那条线），密钥只留在主进程内存里，转发时才带上，
// 不进 dsh 的配置——dsh 只拿到一个带随机令牌的本机地址。仓库里没有 MCP SDK，那几条
// JSON-RPC（initialize、通知、tools/list、tools/call）手写，不加依赖。
import { randomBytes } from 'node:crypto'
import { realpathSync, statSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { basename, dirname, extname, isAbsolute, join, relative, sep } from 'node:path'
import { t } from '../copy/copy.mjs'
import { hasKeyOf } from '../models/resolve.mjs'
import { SIDEPASS_BASE_URL, SIDEPASS_ENTRY_ID, isSidepass } from '../models/sidepass.mjs'

// 交给 dsh 的服务名（模型那边看到的工具叫 mcp__<这个名字>__<工具名>）
const SERVER_NAME = 'sidemate-tools'
// 扫描件认的类型 → 发给上游的 MIME
const SCAN_TYPES = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', bmp: 'image/bmp' }
const SCAN_MAX_BYTES = 50 * 1024 * 1024
// 通行证的识别每人同时 1 个、排队最多等 2 分钟（sidemate-server 的 OCR_LIMITS）：模型一下识别几份时后面的要排队，留够 5 分钟
const OCR_TIMEOUT_MS = 300_000
const FETCH_TIMEOUT_MS = 30_000
const URL_MAX = 8192

// 给模型看的两个工具（说明照实说：什么时候先用别的，什么时候才用这个；字都在 app/copy 的 harness）
const TOOLS = [
  {
    name: 'read_scanned_file',
    description: t('deskTools.scanDescription'),
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string', description: t('deskTools.scanPath') } },
      required: ['path'],
    },
  },
  {
    name: 'fetch_blocked_page',
    description: t('deskTools.fetchDescription'),
    inputSchema: {
      type: 'object',
      properties: { url: { type: 'string', description: t('deskTools.fetchUrl') } },
      required: ['url'],
    },
  },
]

// ─── 走哪条线 ────────────────────────────────────────────

// 这两个工具的密钥走哪条：跟着模型页的默认模型走。
//   默认模型是桌伴通行证（登着）→ 'sidepass'：走 sidemate 服务器，钥匙用通行证那把；
//   默认模型是 DeepSeek（有密钥）→ 'deepseek'：走官方；
//   其余（自己配的别的模型、没密钥）→ null：这一轮不挂这两个工具。
// 跟联网搜索（app/models/sidepass.mjs 的 searchRoute）规矩不同：搜索在自定义模型时会退回
// DeepSeek / 通行证，这两个工具不退——转发用的是那条线的钥匙，线路和钥匙得对得上。
export function toolsRoute({ catalog, hasKey } = {}) {
  const has = typeof hasKey === 'function' ? hasKey : () => false
  const entries = Array.isArray(catalog?.entries) ? catalog.entries : []
  const pass = entries.some(isSidepass) && has(SIDEPASS_ENTRY_ID)
  if (catalog?.default?.entry === SIDEPASS_ENTRY_ID && pass) return 'sidepass'
  const entry = entries.find((one) => one && one.id === catalog?.default?.entry)
  if (entry?.kind === 'deepseek' && has('deepseek')) return 'deepseek'
  return null
}

// ─── 本机的小服务 ────────────────────────────────────────

// 整个进程一个监听：每轮任务登记一个随机令牌（地址 http://127.0.0.1:<端口>/mcp/<令牌>），
// 令牌 → 这一轮的 { workspace, base, key, headers }，收场时注销。
let server = null
let listening = null
const rounds = new Map()
// 工作区 → 上一轮用的令牌：同一条对话每轮地址不变，dsh 的服务表指纹对得上就不用关了会话再接（app/dsh/daemon.mjs 的 open）。
// 两轮之间令牌已注销，照样 404。一个进程里开过几条对话就几条，不会大
const tokens = new Map()

function startServer() {
  listening = new Promise((resolve, reject) => {
    const one = createServer((req, res) => { void onRequest(req, res) })
    one.once('error', reject)
    one.listen(0, '127.0.0.1', () => {
      // 起来以后连接坏了之类不再当启动失败：别让一个 socket 的错把进程带倒
      one.removeListener('error', reject)
      one.on('error', () => {})
      server = one
      resolve(one.address().port)
    })
  })
  return listening
}

// 端口要等一拍：这一轮没起来（比如端口占不上）就当没有，下一轮再试
async function serverPort() {
  try {
    return await (listening ?? startServer())
  } catch (error) {
    listening = null
    server = null
    throw error
  }
}

// 把服务收掉（测试用；平时进程退出自然带走）
export function stopToolsServer() {
  const one = server
  server = null
  listening = null
  rounds.clear()
  if (!one) return Promise.resolve()
  tokens.clear()
  const closed = new Promise((done) => one.close(() => done()))
  one.closeAllConnections() // 连着的（dsh 的长连接）一起断，不然 close 一直等
  return closed
}

// 每轮任务登记一次：回交给 dsh 的那一条（形状跟 app/abilities/mcp.mjs 给用户的外部工具
// 服务生成的同一个样）+ 要打码的令牌 + 注销。
export async function register({ workspace, base, key, headers } = {}) {
  if (typeof workspace !== 'string' || workspace === '') throw new TypeError('workspace missing')
  if (typeof base !== 'string' || base === '') throw new TypeError('base missing')
  if (typeof key !== 'string' || key === '') throw new TypeError('key missing')
  const port = await serverPort()
  const old = tokens.get(workspace)
  const token = old && !rounds.has(old) ? old : randomBytes(16).toString('hex')
  tokens.set(workspace, token)
  // 这一轮停下或收场：还在路上的上游请求一起掐掉（不然停了还在传、还扣额度，传完还往工作区写文件）
  const stop = new AbortController()
  rounds.set(token, { workspace, base, key, headers: headers && typeof headers === 'object' ? headers : {}, signal: stop.signal })
  const url = `http://127.0.0.1:${port}/mcp/${token}`
  return {
    url,
    server: { type: 'http', name: SERVER_NAME, url, headers: [] },
    // 令牌要打码：dsh 带不上这些服务时，报错里会把 mcpServers 整个带出来（地址里有令牌）
    secrets: [token],
    drop() { rounds.delete(token); stop.abort() },
  }
}

// 请求体最多 1 MB：JSON-RPC 只带文件路径和网址，用不着更多；超了就断开，不往内存里攒
const MAX_BODY = 1024 * 1024
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (one) => {
      size += one.length
      if (size > MAX_BODY) { req.destroy(); reject(new Error('body too large')); return }
      chunks.push(one)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

// 只认 POST /mcp/<令牌>；推送那条流不开（GET 回 405，规矩允许）；别的地址、不认识的令牌 404。
// 通知（notifications/initialized 这种不带 id）照规矩回 202。
async function onRequest(req, res) {
  const found = /^\/mcp\/([0-9a-f]+)$/.exec(String(req.url || ''))
  const round = found ? rounds.get(found[1]) : undefined
  if (!round) { res.writeHead(404); res.end(); return }
  if (req.method !== 'POST') { res.writeHead(405); res.end(); return }
  let msg = null
  try { msg = JSON.parse((await readBody(req)).toString('utf8')) } catch { msg = null }
  if (!msg || typeof msg !== 'object') { res.writeHead(400); res.end(); return }
  if (msg.id === undefined) { res.writeHead(202); res.end(); return }
  let result = null
  try {
    if (msg.method === 'initialize') result = initializeResult(msg)
    else if (msg.method === 'tools/list') result = { tools: TOOLS.map((one) => ({ ...one })) }
    else if (msg.method === 'tools/call') result = await callTool(round, msg.params)
    else if (msg.method === 'ping') result = {}
  } catch {
    result = null
  }
  const answer = { jsonrpc: '2.0', id: msg.id, ...(result === null ? { error: { code: -32601, message: 'method not found' } } : { result }) }
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify(answer))
}

function initializeResult(msg) {
  return {
    protocolVersion: msg.params?.protocolVersion || '2025-06-18',
    capabilities: { tools: {} },
    serverInfo: { name: SERVER_NAME, version: '1.0.0' },
  }
}

// ─── 两个工具 ────────────────────────────────────────────

const failed = (text) => ({ content: [{ type: 'text', text }], isError: true })

// 上游没成功时不抛异常：回 isError 和一句中文（app/copy 的 deskTools），模型自己决定下一步
async function callTool(round, params) {
  const name = String(params?.name ?? '')
  const args = params?.arguments && typeof params?.arguments === 'object' && !Array.isArray(params?.arguments) ? params.arguments : {}
  try {
    if (name === 'read_scanned_file') return await readScanned(round, args)
    if (name === 'fetch_blocked_page') return await fetchBlocked(round, args)
  } catch (error) {
    return failed(t('deskTools.toolCrashed', { error: String(error?.message || error) }))
  }
  return failed(t('deskTools.noTool', { name }))
}

// 路径收进这一轮的工作区（相对路径按工作区算），用 realpath 核：出了工作区（或链接指出去）就不认
function insideWorkspace(workspace, given) {
  try {
    const base = realpathSync(workspace)
    const full = realpathSync(isAbsolute(given) ? given : join(workspace, given))
    if (full !== base && !full.startsWith(`${base}${sep}`)) return null
    return { base, full }
  } catch {
    return null
  }
}

async function readScanned(round, args) {
  const given = typeof args.path === 'string' ? args.path.trim() : ''
  if (given === '') return failed(t('deskTools.needPath'))
  const place = insideWorkspace(round.workspace, given)
  if (!place) return failed(t('deskTools.outside'))
  const type = extname(place.full).slice(1).toLowerCase()
  if (!Object.hasOwn(SCAN_TYPES, type)) return failed(t('deskTools.badType'))
  let info
  try { info = statSync(place.full) } catch { return failed(t('deskTools.notFound')) }
  if (!info.isFile()) return failed(t('deskTools.notFile'))
  if (info.size > SCAN_MAX_BYTES) return failed(t('deskTools.tooBig'))
  let buf
  try { buf = await readFile(place.full) } catch { return failed(t('deskTools.unreadable')) }
  const form = new FormData()
  form.append('purpose', 'text_recognition')
  form.append('file', new Blob([buf], { type: SCAN_TYPES[type] }), basename(place.full))
  const back = await upstream(round, '/v1/tools/ocr', { method: 'POST', body: form }, OCR_TIMEOUT_MS)
  if (typeof back === 'string') return failed(back)
  const pages = Array.isArray(back?.pages) ? back.pages : []
  if (pages.length === 0) return failed(t('deskTools.noResult'))
  const text = pages.map((one) => String(one?.text ?? '')).join('\n\n')
  const count = typeof back?.page_count === 'number' ? back.page_count : pages.length
  // 识别的字存回同一个目录：模型（和用户）用普通的读文件就能接着用
  const out = join(dirname(place.full), `${basename(place.full)}${t('deskTools.scanSuffix')}`)
  try { writeFileSync(out, text, 'utf8') } catch { return failed(t('deskTools.saveFailed')) }
  const rel = relative(place.base, out).split(sep).join('/')
  return { content: [{ type: 'text', text: `${t('deskTools.scanDone', { count, file: rel })}\n\n${text.slice(0, 20_000)}` }] }
}

async function fetchBlocked(round, args) {
  const url = typeof args.url === 'string' ? args.url.trim() : ''
  if (!/^https?:\/\//i.test(url)) return failed(t('deskTools.needUrl'))
  if (url.length > URL_MAX) return failed(t('deskTools.urlTooLong'))
  const back = await upstream(round, '/v1/tools/fetch', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url }),
  }, FETCH_TIMEOUT_MS)
  if (typeof back === 'string') return failed(back)
  const title = String(back?.title ?? '')
  const body = String(back?.content ?? '').slice(0, 30_000)
  return { content: [{ type: 'text', text: title !== '' ? `${title}\n\n${body}` : body }] }
}

// 上游那一回：成功回解析好的 JSON，没成功回一句中文（不抛异常）
async function upstream(round, path, init, timeoutMs) {
  try {
    const res = await fetch(`${round.base}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${round.key}`, ...round.headers, ...(init.headers || {}) },
      signal: AbortSignal.any([round.signal, AbortSignal.timeout(timeoutMs)]),
    })
    let data = null
    try { data = await res.json() } catch { data = null }
    if (!res.ok) return upstreamText(res.status, data, path)
    if (!data || typeof data !== 'object') return t('deskTools.badResponse')
    return data
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return t('deskTools.timeout', { seconds: Math.round(timeoutMs / 1000) })
    return t('deskTools.unreachable', { error: String(error?.message || error) })
  }
}

function upstreamText(status, data, path = '') {
  const message = String(data?.error?.message || '')
  if (status === 401) return t('deskTools.keyRejected')
  if (status === 402 || status === 429) return t('deskTools.quota')
  // 读网页：上游抓不到也回 404，原样转过去模型会说成「页面被删了」（知乎实测）
  if (path === '/v1/tools/fetch') return t('deskTools.fetchFailed')
  // detail 带上原文那一段（没有就空着）
  return t('deskTools.upstreamError', { status, detail: message !== '' ? `：${message}` : '' })
}

// ─── 挂进任务 ────────────────────────────────────────────

function readKey(keyring, id) {
  if (!keyring || typeof keyring.read !== 'function') return ''
  try { return keyring.read(id) || '' } catch { return '' }
}

// 这一轮的登记：走哪条线（toolsRoute）→ 钥匙从钥匙串读 → 登记。挂不上回 null
// （没那条线的钥匙、没配：不算错，不记日志）。
async function roundFor({ workspace, catalog, keyring, passHeaders }) {
  if (typeof workspace !== 'string' || workspace === '') return null
  const route = toolsRoute({ catalog, hasKey: hasKeyOf(keyring) })
  if (!route) return null
  const key = readKey(keyring, route === 'deepseek' ? 'deepseek' : SIDEPASS_ENTRY_ID)
  if (key === '') return null
  return register({
    workspace,
    base: route === 'deepseek' ? 'https://api.deepseek.com' : SIDEPASS_BASE_URL,
    key,
    // 通行证那条带桌伴自己的三个头（设备号、电脑名、版本）；DeepSeek 官方不带
    headers: route === 'deepseek' ? {} : passHeaders,
  })
}

// 给 runTask 包一层（任务窗和新闻都在这儿挂）：起任务前按默认模型算这一轮挂不挂、登记一个
// 令牌并进 mcpServers，这一轮收场（done）时注销。任何一步出错都不能让任务起不来：
// 只记一句不带钥匙的日志，照原来跑。
// catalog / keyring / passHeaders 都是函数，每一轮现读（设置随时会改）；passHeaders 照
// app/main/main.mjs 那边的算法传进来。
export function toolsRunTask(runTask, { catalog, keyring, passHeaders, log } = {}) {
  const say = typeof log === 'function' ? log : () => {}
  return (options = {}) => {
    // 登记要等端口（慢一拍）：句柄先按 runTask 原来的样子交出去，这中间停下、插话都照常管用
    let real = null
    let cancelled = false
    let drop = null
    let resolveDone
    const done = new Promise((resolve) => { resolveDone = resolve })
    const settle = (end) => {
      if (drop) { try { drop() } catch { /* 注销不了也不耽误收场 */ } drop = null }
      resolveDone(end)
    }
    void (async () => {
      let extra = null
      try {
        extra = await roundFor({
          workspace: options.workspace,
          catalog: typeof catalog === 'function' ? catalog() : catalog,
          keyring: typeof keyring === 'function' ? keyring() : keyring,
          passHeaders: typeof passHeaders === 'function' ? passHeaders() : passHeaders,
        })
      } catch (error) {
        say(`abilities tools skipped: ${String(error?.message || error)}`)
      }
      // 这轮已经停了：登记上了也马上注销，一次 runTask 都不起
      if (cancelled) {
        extra?.drop()
        return
      }
      let next = options
      if (extra) {
        drop = extra.drop
        next = {
          ...options,
          mcpServers: [...(Array.isArray(options.mcpServers) ? options.mcpServers : []), extra.server],
          mcpSecrets: [...(Array.isArray(options.mcpSecrets) ? options.mcpSecrets : []), ...extra.secrets],
        }
      }
      try {
        real = runTask(next)
      } catch (error) {
        settle({ type: 'end', taskId: options.taskId, at: Date.now(), status: 'error', detail: String(error?.message || error) })
        return
      }
      real.done.then(
        (end) => settle(end),
        (error) => settle({ type: 'end', taskId: options.taskId, at: Date.now(), status: 'error', detail: String(error?.message || error) }),
      )
    })()
    return {
      get pid() { return real?.pid },
      get sessionId() { return real ? real.sessionId : options.sessionId },
      get logPath() { return real?.logPath ?? '' },
      done,
      cancel(note = '') {
        if (real) return real.cancel(note)
        if (cancelled) return
        cancelled = true
        const end = { type: 'end', taskId: options.taskId, at: Date.now(), status: 'cancelled', ...(note !== '' ? { note } : {}) }
        settle(end)
        options.onEvent?.(end)
      },
      steer: (text, files) => (real ? real.steer(text, files) : Promise.resolve({ ok: false, mode: 'queue' })),
      answerPermission: (id, decision) => (real ? real.answerPermission(id, decision) : Promise.resolve({ ok: false })),
    }
  }
}
