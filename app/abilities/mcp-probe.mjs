// 外部工具服务的「测试」：照 dsh 那份配置（网址 + 请求头 / 程序 + 参数 + 环境变量）连一遍，
// 走 initialize → notifications/initialized → tools/list，说通了几个工具，或者说清哪儿不通。
// 只测不存；钥匙不出现在任何返回值里。
import { spawn } from 'node:child_process'
import { extname } from 'node:path'
import { t } from '../copy/copy.mjs'
import { errorLineText } from '../copy/line.mjs'
import { ENV_NAME_RE, HEADER_NAME_RE, NO_COMMAND_MESSAGE, SECRET_ENV_RE, resolveCommand, stringMap } from './mcp.mjs'

// 「测试」失败的几句，各配一个 Si 码：显示成「前一句 · Si 码 错误」，前一句只说密钥无效 / 地址无效 / 连接失败，
// 不带网址（网址就在弹窗那一格里）。
// 能复用的码不另起：钥匙不对用 Si401、地址不对用 Si404、连不上用 Si601；
// 那边自己回了 HTTP 码又说不清是哪儿，就用它回的那个码（Si500 这样）；都没有才用 Si110。
const FAIL_CODES = { key: 'Si401', address: 'Si404', network: 'Si601', other: 'Si110' }
const FAIL_STOPS = { key: t('stops.mcpKey'), address: t('stops.mcpAddress'), network: t('stops.mcpDown'), other: t('stops.mcpOther') }
// 本机程序跑起来要等一会儿（npx / uvx 第一次跑还要下包），给得比网址型宽
const STDIO_TIMEOUT_MS = 60000

function failKind(status) {
  if (status === 401 || status === 403) return 'key'
  if (status === 404) return 'address'
  return null
}

// 「测试」没通：前一句按种类说（密钥无效 / 地址无效 / 连接失败），码跟在后面；status 交给调用方记日志
function fail(kind, status = 0) {
  let code = FAIL_CODES[kind] || FAIL_CODES.other
  // 那边自己回了 HTTP 码：码就是它回的那个（Si500、Si503 这样）
  if (kind === 'other' && Number(status) >= 400 && Number(status) < 600) code = `Si${status}`
  return { ok: false, kind, code, status: Number(status) || 0, message: errorLineText(FAIL_STOPS[kind] || FAIL_STOPS.other, code) }
}

// 有的服务钥匙不对也回 200，正文里写 { "code": 401, "msg": "令牌已过期" }（智谱就是）：按正文里的码分
function bodyKind(body) {
  try {
    const obj = JSON.parse(body)
    return failKind(Number(obj?.code ?? obj?.status ?? obj?.error?.code))
  } catch {
    return null
  }
}

// 回包可能是 JSON，也可能是 SSE（一行一行的 data:），都要解
function jsonResult(obj, wantId) {
  if (!obj || typeof obj !== 'object') return null
  if (obj.id !== undefined && obj.id !== wantId) return null
  if (obj.error) return { error: obj.error }
  if (obj.result !== undefined) return { result: obj.result }
  return null
}

function readPayload(body, contentType, wantId) {
  const isSse = typeof contentType === 'string' && contentType.includes('text/event-stream')
  if (!isSse) {
    try {
      return jsonResult(JSON.parse(body), wantId)
    } catch {
      return null
    }
  }
  for (const line of body.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue
    const payload = line.slice(5).trim()
    if (payload === '') continue
    let obj
    try {
      obj = JSON.parse(payload)
    } catch {
      continue
    }
    const found = jsonResult(obj, wantId)
    if (found) return found
  }
  return null
}

// tools/list 回来的工具：只留名字和说明
function toolList(result) {
  const out = []
  for (const tool of result && Array.isArray(result.tools) ? result.tools : []) {
    if (!tool || typeof tool !== 'object' || typeof tool.name !== 'string' || tool.name === '') continue
    out.push({ name: tool.name, description: typeof tool.description === 'string' ? tool.description : '' })
  }
  return out
}

// 按网址型（Streamable HTTP）连一遍，请求头照配置原样带上（跟 dsh 发的一样）。
// 成功回 { ok: true, tools, message }；失败回 { ok: false, kind, message }。
export async function probeMcp(options) {
  const opts = options && typeof options === 'object' ? options : {}
  const fetchImpl = typeof opts.fetchImpl === 'function' ? opts.fetchImpl : fetch
  const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : 20000
  const target = typeof opts.url === 'string' ? opts.url : ''
  const headers = { Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' }
  for (const [name, value] of Object.entries(stringMap(opts.headers))) {
    if (HEADER_NAME_RE.test(name) && !/[\r\n\0]/.test(value)) headers[name] = value
  }
  // 后续请求要带上的头：会话号、协商出的协议版本
  let extra = {}

  const request = async (payload, { ignoreBody = false } = {}) => {
    let res
    let body = ''
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      try {
        res = await fetchImpl(target, { method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify(payload), signal: controller.signal })
        body = await res.text()
      } finally {
        clearTimeout(timer)
      }
    } catch {
      return { kind: 'network' }
    }
    if (res.status < 200 || res.status >= 300) return { kind: failKind(res.status) || 'other', status: res.status }
    const sessionId = res.headers && typeof res.headers.get === 'function' ? res.headers.get('mcp-session-id') : null
    if (sessionId) extra = { ...extra, 'Mcp-Session-Id': sessionId }
    if (ignoreBody) return { ok: true }
    const contentType = res.headers && typeof res.headers.get === 'function' ? res.headers.get('content-type') : ''
    const found = readPayload(body, contentType, payload.id)
    if (!found) return { kind: bodyKind(body) || 'other' }
    if (found.error) return { kind: failKind(Number(found.error.code)) || 'other' }
    return { result: found.result }
  }

  const init = await request({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'sidemate', version: '0.1.0' } },
  })
  if (init.kind) return fail(init.kind, init.status)
  if (init.result && typeof init.result.protocolVersion === 'string') {
    extra = { ...extra, 'MCP-Protocol-Version': init.result.protocolVersion }
  }
  const notified = await request({ jsonrpc: '2.0', method: 'notifications/initialized' }, { ignoreBody: true })
  if (notified.kind) return fail(notified.kind, notified.status)
  const listed = await request({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })
  if (listed.kind) return fail(listed.kind, listed.status)
  const tools = toolList(listed.result)
  return { ok: true, tools, message: t('mcp.testOk', { count: tools.length }) }
}

// cmd.exe 的一个参数：带空格或特殊字符的整个用引号包起来，里面的引号写两遍
function cmdQuote(arg) {
  const value = String(arg)
  if (value !== '' && !/[\s"&|<>^%!()]/.test(value)) return value
  return `"${value.replace(/"/g, '""')}"`
}

// 起本机程序：.cmd / .bat 只能经 cmd.exe 跑（npx.cmd 这种），别的直接起
function spawnLocal(command, args, env) {
  const options = { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }
  const ext = extname(command).toLowerCase()
  if (process.platform === 'win32' && (ext === '.cmd' || ext === '.bat')) {
    const line = [command, ...args].map(cmdQuote).join(' ')
    return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${line}"`], { ...options, windowsVerbatimArguments: true })
  }
  return spawn(command, args, options)
}

// 收掉本机程序和它起的子进程（cmd.exe 下面的 node 这种）
function stopLocal(child) {
  if (!child || child.exitCode !== null) return
  if (process.platform === 'win32' && child.pid) {
    spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => {})
    return
  }
  try {
    child.kill('SIGKILL')
  } catch {
    // 已经没了
  }
}

// 给本机程序的环境：桌伴自己的环境去掉像钥匙的变量（跟 dsh 起子进程同一个规矩），再加上这条配的环境变量
function localEnv(env) {
  const out = {}
  for (const [name, value] of Object.entries(process.env)) {
    if (typeof value !== 'string' || SECRET_ENV_RE.test(name) || name.toUpperCase().startsWith('DSH_')) continue
    out[name] = value
  }
  for (const [name, value] of Object.entries(stringMap(env))) if (ENV_NAME_RE.test(name)) out[name] = value
  return out
}

// 按本机程序型（stdio）连一遍：起程序 → initialize → notifications/initialized → tools/list → 收掉。
export async function probeLocalMcp(options) {
  const opts = options && typeof options === 'object' ? options : {}
  const command = resolveCommand(opts.command)
  if (!command) return { ok: false, kind: 'command', code: 'Si109', status: 0, message: NO_COMMAND_MESSAGE }
  const args = Array.isArray(opts.args) ? opts.args.filter((one) => typeof one === 'string') : []
  const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : STDIO_TIMEOUT_MS
  const spawnImpl = typeof opts.spawnImpl === 'function' ? opts.spawnImpl : spawnLocal
  let child
  try {
    child = spawnImpl(command, args, localEnv(opts.env))
  } catch {
    return fail('other')
  }
  return await new Promise((resolve) => {
    let settled = false
    let buffer = ''
    const done = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      stopLocal(child)
      resolve(result)
    }
    const timer = setTimeout(() => done(fail('network')), timeoutMs)
    const send = (message) => {
      try {
        child.stdin.write(`${JSON.stringify(message)}\n`)
      } catch {
        done(fail('other'))
      }
    }
    child.on('error', () => done(fail('other')))
    child.on('exit', () => done(fail('other')))
    child.stdin?.on?.('error', () => {})
    child.stderr?.on?.('data', () => {})
    child.stdout.setEncoding?.('utf8')
    child.stdout.on('data', (chunk) => {
      buffer += String(chunk)
      let nl
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim()
        buffer = buffer.slice(nl + 1)
        if (!line) continue
        let message
        try {
          message = JSON.parse(line)
        } catch {
          continue
        }
        if (message.id === 1) {
          if (message.error) return done(fail('other'))
          send({ jsonrpc: '2.0', method: 'notifications/initialized' })
          send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })
        } else if (message.id === 2) {
          if (message.error) return done(fail('other'))
          const tools = toolList(message.result)
          return done({ ok: true, tools, message: t('mcp.testOk', { count: tools.length }) })
        }
      }
    })
    send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'sidemate', version: '0.1.0' } },
    })
  })
}
