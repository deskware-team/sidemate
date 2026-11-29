// 粘贴配置：服务商给的那段 JSON 收成条目，照 dsh 认的写法原样收，不再拆成「钥匙放哪儿」。
// 认这几种贴法：
//   整段 { "mcpServers": { 名: {…}, … } }（VS Code 写成 "servers" 也认），可以好几个；
//   其中一条 "名": {…}（前后没有大括号、末尾多个逗号都行）；
//   只有一个服务的 {…}（名字拿主机名或程序名先填上，用户可以改）。
// 每个服务收成 { name, type: 'http', url, headers } 或 { name, type: 'stdio', command, args, env }，
// 钥匙原样在里面：这份只回给贴它的那个弹窗，存的时候再分开加密（./mcp.mjs）。
import { basename, extname } from 'node:path'
import { t } from '../copy/copy.mjs'
import { MAX_NAME, resolveCommand, stringMap } from './mcp.mjs'

const isObject = (raw) => Boolean(raw) && typeof raw === 'object' && !Array.isArray(raw)
const text = (raw) => (typeof raw === 'string' ? raw.trim() : '')
// 像一个服务的那几个字段
const SERVER_FIELDS = ['url', 'serverUrl', 'httpUrl', 'command', 'type', 'transport', 'transportType']

// 连接方式：去掉 - _ 空格、不分大小写再比；没写的看有没有 command
function typeOf(cfg) {
  const raw = [cfg.type, cfg.transport, cfg.transportType].find((one) => typeof one === 'string' && one.trim() !== '') || ''
  const key = raw.toLowerCase().replace(/[-_\s]/g, '')
  if (key === '') return cfg.command != null ? 'stdio' : 'http'
  if (key === 'stdio') return 'stdio'
  if (key === 'http' || key === 'streamablehttp') return 'http'
  return key === 'sse' ? 'sse' : raw.trim()
}

// 有毛病的记一条 { name, message, detail }：message 给人看，detail 是英文细节（进日志）
function takeServer(out, name, cfg) {
  const bad = (message, detail) => out.problems.push({ name, message, detail })
  if (!isObject(cfg)) return bad(t('common.badConfig'), 'server entry is not an object')
  const type = typeOf(cfg)
  // dsh 只会 stdio 和 Streamable HTTP：老的 sse 连不上，直说
  if (type === 'sse') return bad(t('mcp.badSse'), 'sse transport')
  if (type === 'stdio') {
    const raw = text(cfg.command)
    if (raw === '') return bad(t('mcp.testNeedCommand'), 'no command')
    // 找得到就换成完整路径；找不到先照写的收下，测试时会说找不到
    const command = resolveCommand(raw) || raw
    const args = Array.isArray(cfg.args) ? cfg.args.map((one) => String(one)) : []
    out.entries.push({ name: name || basename(command, extname(command)), type, command, args, env: stringMap(cfg.env) })
    return
  }
  if (type !== 'http') return bad(t('mcp.badType', { type }), `type ${type}`)
  const url = text(cfg.url) || text(cfg.serverUrl) || text(cfg.httpUrl)
  if (url === '') return bad(t('mcp.testNeedUrl'), 'no url')
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    return bad(t('common.badUrl'), 'url does not parse')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return bad(t('common.badUrl'), `protocol ${parsed.protocol}`)
  out.entries.push({ name: name || parsed.hostname, type, url, headers: stringMap(cfg.headers) })
}

// 先照原样解；不行再当成「"名": {…}」那一条，补上外面的大括号（去掉末尾的逗号）
function parseLoose(raw) {
  const trimmed = raw.trim()
  for (const one of [trimmed, `{${trimmed.replace(/,\s*$/, '')}}`]) {
    try {
      return { data: JSON.parse(one) }
    } catch {
      // 换下一种
    }
  }
  return null
}

// 服务表：{ mcpServers: {…} } / { servers: {…} }，或者每个值都像一个服务的 { 名: {…} }；单个服务回 null
function serverMap(data) {
  for (const key of ['mcpServers', 'servers']) {
    if (data[key] !== undefined) return isObject(data[key]) ? data[key] : {}
  }
  if (SERVER_FIELDS.some((key) => data[key] !== undefined)) return null
  const values = Object.values(data)
  return values.length > 0 && values.every((one) => isObject(one) && SERVER_FIELDS.some((key) => one[key] !== undefined)) ? data : {}
}

export function parsePasted(raw) {
  const out = { entries: [], problems: [] }
  const parsed = parseLoose(String(raw ?? ''))
  if (!parsed) {
    out.problems.push({ name: '', message: t('mcp.badJson'), detail: 'not JSON' })
    return out
  }
  const data = parsed.data
  const servers = isObject(data) ? serverMap(data) : {}
  if (servers === null) takeServer(out, '', data)
  else for (const [name, cfg] of Object.entries(servers)) takeServer(out, name.trim().slice(0, MAX_NAME), cfg)
  if (out.entries.length === 0 && out.problems.length === 0) out.problems.push({ name: '', message: t('mcp.noServer'), detail: 'no server found' })
  return out
}
