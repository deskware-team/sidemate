// 外部工具服务（MCP）：条目存取、钥匙怎么存、交给 dsh 干活用的那份。
// 条目照 dsh 认的写法存（跟服务商给的 mcpServers 一个样）：
//   网址型 { type: 'http', url, headers: { 名: 值 } }，本机程序型 { type: 'stdio', command, args, env: { 名: 值 } }。
// 请求头、环境变量的值和网址里的钥匙参数都加密存在这一条的 sealed 上（app/models/keys.mjs 管怎么存），
// 明文里只留名字（值写成空串）。干活时两份合起来，原样换成 ACP 的 mcpServers 交给 dsh，中间不再翻译。
// 粘贴解析在 ./mcp-paste.mjs，「测试」在 ./mcp-probe.mjs。
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { delimiter, dirname, extname, isAbsolute, join } from 'node:path'
import { t } from '../copy/copy.mjs'
import { errorLineText } from '../copy/line.mjs'

// id 跟钥匙串同一套规则（小写字母、数字、连字符），加 mcp- 前缀；
// 总长压在 32 以内，剥掉前缀后还能直接当 dsh 里的服务名用。
const ID_RE = /^mcp-[a-z0-9][a-z0-9-]{0,27}$/
// dsh 只认这两种：本机程序（stdio）和网址（Streamable HTTP）
const TYPES = ['http', 'stdio']
// 请求头名字：HTTP 认的那套字符
export const HEADER_NAME_RE = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/
// 环境变量名：字母或下划线开头，后面字母数字下划线
export const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/
// 名字像钥匙的环境变量：日志、回复里要打码
export const SECRET_ENV_RE = /KEY|TOKEN|SECRET|PASSWORD/i
// 名字像钥匙的请求头：日志、回复里要打码
const SECRET_HEADER_RE = /auth|key|token|secret|cookie|session/i
// 名字最长这么多字：服务商给的名字常常二十几个字母
export const MAX_NAME = 40
// 本机程序的参数：最多这么多个、每个最长这么多字
const MAX_ARGS = 50
const MAX_ARG_LENGTH = 1000
// 只认 https 地址；本机调试用的 http://localhost 和 http://127.0.0.1 放行
const LOCAL_HTTP = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?([/?#].*)?$/i
// 网址参数里这几个名字算钥匙：值加密存，明文网址里这一项留空
const QUERY_KEYS = ['key', 'token', 'api_key', 'apikey', 'access_token']
// 本机程序找不到（不是完整路径、按 PATH 也找不到）
export const NO_COMMAND_MESSAGE = errorLineText(t('stops.mcpNoCommand'), 'Si109')

const isObject = (raw) => Boolean(raw) && typeof raw === 'object' && !Array.isArray(raw)
const text = (raw) => (typeof raw === 'string' ? raw.trim() : '')

function httpsOnly(url) {
  if (typeof url !== 'string' || url === '') return false
  if (/^https:\/\//i.test(url)) return true
  return LOCAL_HTTP.test(url)
}

// { 名: 值 }：值收成字符串（服务商的配置里偶尔写成数字），别的类型不要
export function stringMap(raw) {
  const out = {}
  if (!isObject(raw)) return out
  for (const [name, value] of Object.entries(raw)) {
    if (typeof value === 'string') out[name] = value
    else if (typeof value === 'number' || typeof value === 'boolean') out[name] = String(value)
  }
  return out
}

// 本机程序的参数：只收字符串
function normalizeArgs(raw) {
  return Array.isArray(raw) ? raw.filter((one) => typeof one === 'string') : []
}

// 老条目（0.4.1-beta.16 以前）的钥匙放法：请求头 / 网址参数 / 环境变量，只有一把
function legacyAuth(raw) {
  if (!isObject(raw) || !['header', 'query', 'env'].includes(raw.kind)) return null
  const name = text(raw.name)
  return name ? { kind: raw.kind, name } : null
}

// 网址里把某个参数设成某个值；网址解不开就原样还回去
function withParam(url, name, value) {
  try {
    const parsed = new URL(url)
    parsed.searchParams.set(name, value)
    return parsed.toString()
  } catch {
    return url
  }
}

// 网址里的钥匙参数打码（值清空）：明文里只留这个；没有钥匙参数就原样
export function maskUrl(url) {
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    return url
  }
  let hit = false
  for (const key of [...parsed.searchParams.keys()]) {
    if (!QUERY_KEYS.includes(key.toLowerCase()) || parsed.searchParams.get(key) === '') continue
    parsed.searchParams.set(key, '')
    hit = true
  }
  return hit ? parsed.toString() : url
}

// 网址里有没有打了码（值是空的）的钥匙参数
function maskedKeyInUrl(url) {
  try {
    return [...new URL(url).searchParams].some(([key, value]) => QUERY_KEYS.includes(key.toLowerCase()) && value === '')
  } catch {
    return false
  }
}

// 盘上的一条收成认识的样子；老条目（auth + transport）换成 dsh 的写法，老钥匙那一格的值留空，
// 原来的放法记在 legacy 上（密文还是老的那一把原文，读的时候按它放回去，改过一次就换成新存法）。
function normalizeEntry(raw) {
  if (!isObject(raw) || typeof raw.id !== 'string' || !ID_RE.test(raw.id)) return null
  const fresh = TYPES.includes(raw.type)
  const legacy = legacyAuth(fresh ? raw.legacy : raw.auth)
  const type = fresh ? raw.type : raw.transport === 'stdio' ? 'stdio' : 'http'
  const base = { id: raw.id, name: text(raw.name), type, enabled: raw.enabled !== false }
  let entry
  if (type === 'stdio') {
    const env = stringMap(raw.env)
    if (!fresh && legacy?.kind === 'env') env[legacy.name] = ''
    entry = { ...base, command: text(raw.command), args: normalizeArgs(raw.args), env }
  } else {
    const headers = stringMap(raw.headers)
    let url = text(raw.url)
    if (!fresh && legacy?.kind === 'header') headers[legacy.name] = ''
    if (!fresh && legacy?.kind === 'query') url = withParam(url, legacy.name, '')
    entry = { ...base, url, headers }
  }
  if (legacy) entry.legacy = legacy
  if (typeof raw.sealed === 'string' && raw.sealed !== '') entry.sealed = raw.sealed
  return entry
}

// 一条哪儿不合格：[{ text, detail }]。界面只说那几类，哪条规矩没过的英文短句（detail）进日志
function entryProblems(entry) {
  if (!isObject(entry)) return [{ text: t('common.badConfig'), detail: 'entry is not an object' }]
  const out = []
  const bad = (message, detail) => out.push({ text: message, detail })
  if (typeof entry.id !== 'string' || !ID_RE.test(entry.id)) bad(t('common.badConfig'), `bad id: ${entry.id}`)
  const name = text(entry.name)
  if (name.length < 1 || name.length > MAX_NAME) bad(t('common.badName'), `name length not 1-${MAX_NAME}`)
  if (!TYPES.includes(entry.type)) {
    bad(t('common.badConfig'), `unknown type: ${entry.type}`)
    return out
  }
  // 值里不许有换行和 \0：请求头发不出去，环境变量也传不进去
  const badValue = (value) => typeof value !== 'string' || /[\r\n\0]/.test(value)
  if (entry.type === 'stdio') {
    const command = text(entry.command)
    // 程序可以先只写名字（npx 这种），交给 dsh 前再按 PATH 找成完整路径；带目录的相对路径不认
    if (command === '') bad(t('mcp.testNeedCommand'), 'no command')
    else if (!isAbsolute(command) && /[\\/]/.test(command)) bad(NO_COMMAND_MESSAGE, `relative command: ${command}`)
    const args = Array.isArray(entry.args) ? entry.args : []
    if (args.length > MAX_ARGS || args.some((one) => typeof one !== 'string' || one.length > MAX_ARG_LENGTH || one.includes('\0'))) bad(t('common.badConfig'), 'bad args')
    for (const [envName, value] of Object.entries(isObject(entry.env) ? entry.env : {})) {
      if (!ENV_NAME_RE.test(envName) || typeof value !== 'string' || value.includes('\0')) bad(t('common.badName'), `bad env: ${envName}`)
    }
    return out
  }
  if (text(entry.url) === '') bad(t('mcp.testNeedUrl'), 'no url')
  else if (!httpsOnly(entry.url)) bad(t('common.badUrl'), 'url is not https')
  else {
    try {
      new URL(entry.url)
    } catch {
      bad(t('common.badUrl'), 'url does not parse')
    }
  }
  for (const [headerName, value] of Object.entries(isObject(entry.headers) ? entry.headers : {})) {
    if (!HEADER_NAME_RE.test(headerName)) bad(t('common.badName'), `bad header name: ${headerName}`)
    else if (badValue(value)) bad(t('common.badConfig'), `bad header value: ${headerName}`)
  }
  return out
}

// 校验一条，返回中文错误数组（去重），空数组就是没问题
export function validateEntry(entry) {
  return [...new Set(entryProblems(entry).map((one) => one.text))]
}

// 校验没过时那几条的细节，一行（进日志）
export function entryDetail(entry) {
  return entryProblems(entry).map((one) => one.detail).join('; ')
}

function readWhole(file) {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    return isObject(raw) ? raw : {}
  } catch {
    return {}
  }
}

// 读条目：文件缺了、坏了、没写 mcp 字段都回空数组。
// 密文（sealed）不往外带：这份列表要进界面。
export function loadMcp(file) {
  const raw = readWhole(file)
  const out = []
  for (const item of Array.isArray(raw.mcp) ? raw.mcp : []) {
    const entry = normalizeEntry(item)
    if (!entry) continue
    const { sealed, ...plain } = entry
    out.push(plain)
  }
  return out
}

// 存条目：每条先过校验，有一条不过就抛错不写盘；
// 只动 mcp 字段，同一个文件里别的字段原样留着；先写临时文件再改名顶上。
// 盘上已有的密文（sealed）留着：条目里没带密文时不能把它抹掉。
export function saveMcp(file, entries) {
  const clean = []
  for (const raw of Array.isArray(entries) ? entries : []) {
    const entry = normalizeEntry(raw)
    const errors = validateEntry(entry)
    if (errors.length > 0) throw new Error(`${errors[0]}: ${entryDetail(entry)}`)
    clean.push(entry)
  }
  const raw = readWhole(file)
  const kept = new Map()
  for (const one of Array.isArray(raw.mcp) ? raw.mcp : []) {
    if (isObject(one) && typeof one.id === 'string' && typeof one.sealed === 'string' && one.sealed !== '') kept.set(one.id, one.sealed)
  }
  raw.mcp = clean.map((entry) => (entry.sealed || !kept.has(entry.id) ? entry : { ...entry, sealed: kept.get(entry.id) }))
  const tmp = `${file}.tmp`
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(tmp, `${JSON.stringify(raw, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  renameSync(tmp, file)
}

// ─── 钥匙：明文和密文两份 ─────────────────────────────────────

// 完整的一份拆成明文和密文：请求头、环境变量的值和网址里的钥匙参数进密文，明文里只留名字
function splitSecrets(full) {
  const blank = (map) => Object.fromEntries(Object.keys(map).map((name) => [name, '']))
  if (full.type === 'stdio') {
    return { plain: { ...full, env: blank(full.env) }, secrets: Object.keys(full.env).length ? { env: full.env } : null }
  }
  const url = maskUrl(full.url)
  const secrets = {}
  if (url !== full.url) secrets.url = full.url
  if (Object.keys(full.headers).length) secrets.headers = full.headers
  return { plain: { ...full, url, headers: blank(full.headers) }, secrets: Object.keys(secrets).length ? secrets : null }
}

// 这一条有没有要从密文里补回来的值：留空的请求头 / 环境变量、打了码的网址参数，或者是老条目
function needsSecrets(entry) {
  if (entry.legacy) return true
  const blanks = (map) => Object.values(isObject(map) ? map : {}).some((value) => value === '')
  return entry.type === 'stdio' ? blanks(entry.env) : blanks(entry.headers) || maskedKeyInUrl(entry.url)
}

// 读这一条的密文：没有要补的回 {}；要补但钥匙串读不出来回 null。
// 老条目的密文是那一把钥匙的原文，按原来的放法放回去；新条目是一段 JSON { url, headers, env }。
export function readSecrets(entry, keyring) {
  if (!isObject(entry) || !needsSecrets(entry)) return {}
  if (!keyring || typeof keyring.read !== 'function') return null
  const raw = keyring.read(entry.id)
  if (typeof raw !== 'string' || raw === '') return null
  const legacy = entry.legacy
  if (legacy?.kind === 'header') return { headers: { [legacy.name]: raw } }
  if (legacy?.kind === 'env') return { env: { [legacy.name]: raw } }
  if (legacy?.kind === 'query') return { url: withParam(entry.url, legacy.name, raw) }
  try {
    const parsed = JSON.parse(raw)
    return isObject(parsed) ? parsed : null
  } catch {
    return null
  }
}

// 明文和密文合成完整的一份（就是 dsh 要的那份）：名字以明文为准，值从密文里补
export function fullServer(entry, secrets) {
  const src = isObject(secrets) ? secrets : {}
  const fill = (map, extra) => {
    const more = stringMap(extra)
    return Object.fromEntries(Object.entries(map).map(([name, value]) => [name, value === '' && name in more ? more[name] : value]))
  }
  if (entry.type === 'stdio') return { type: 'stdio', command: entry.command, args: entry.args.slice(), env: fill(entry.env, src.env) }
  const url = typeof src.url === 'string' && src.url !== '' && maskUrl(src.url) === entry.url ? src.url : entry.url
  return { type: 'http', url, headers: fill(entry.headers, src.headers) }
}

// 密文进钥匙串：存不了才算错
function storeSecrets(keyring, id, secrets) {
  const fail = { ok: false, message: errorLineText(t('stops.keyStoreFailed'), 'Si908') }
  if (!keyring || typeof keyring.save !== 'function') return fail
  const saved = keyring.save(id, JSON.stringify(secrets))
  if (!saved || saved.ok !== true) return { ok: false, message: saved?.message || fail.message }
  return { ok: true }
}

// ─── 加、改、删 ─────────────────────────────────────────────

// 名字变 id 的底子：GitHub 工具 → mcp-github；纯中文名字起不出英文短名，就排号
function idBase(name) {
  const slug = String(name ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24)
    .replace(/-+$/g, '')
  return slug ? `mcp-${slug}` : 'mcp-1'
}

// 重名就往后排：mcp-github、mcp-github-2……总长不超过 32
function nextId(entries, base) {
  const taken = new Set(entries.map((entry) => entry.id))
  const cap = (value) => value.slice(0, 32).replace(/-+$/, '') || 'mcp-1'
  let id = cap(base)
  for (let n = 2; taken.has(id); n++) {
    const suffix = `-${n}`
    id = cap(`${base.slice(0, 32 - suffix.length)}${suffix}`)
  }
  return id
}

// 本机程序的完整路径：给的是完整路径就看它在不在；只给了名字（npx、uvx 这种）就按 PATH 找，
// Windows 上没写后缀时按 PATHEXT 试 .exe / .cmd 这些。带目录的相对路径不认（不知道相对谁）。
// 找不到回空串。
export function resolveCommand(command, env = process.env) {
  const value = typeof command === 'string' ? command.trim() : ''
  if (value === '') return ''
  const isFile = (path) => {
    try {
      return statSync(path).isFile()
    } catch {
      return false
    }
  }
  if (isAbsolute(value)) return isFile(value) ? value : ''
  if (value.includes('/') || value.includes('\\')) return ''
  const pathText = env?.PATH ?? env?.Path ?? ''
  const dirs = String(pathText).split(delimiter).map((one) => one.trim().replace(/^"(.*)"$/, '$1')).filter(Boolean)
  const exts = process.platform === 'win32' && extname(value) === ''
    ? String(env?.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').map((one) => one.trim().toLowerCase()).filter(Boolean)
    : ['']
  for (const dir of dirs) {
    for (const ext of exts) {
      const full = join(dir, `${value}${ext}`)
      if (isAbsolute(full) && isFile(full)) return full
    }
  }
  return ''
}

// 输进来的一份收干净：{ name, enabled, type, url, headers } 或 { name, enabled, type, command, args, env }。
// 程序找得到就换成完整路径，找不到先照写的存（测试时会说找不到，交给 dsh 前再找一次）。
export function cleanServer(input) {
  const src = isObject(input) ? input : {}
  const base = { name: text(src.name), enabled: src.enabled !== false }
  if (src.type === 'stdio') {
    const command = text(src.command)
    return { ...base, type: 'stdio', command: resolveCommand(command) || command, args: normalizeArgs(src.args), env: stringMap(src.env) }
  }
  return { ...base, type: 'http', url: text(src.url), headers: stringMap(src.headers) }
}

// 写一条（index < 0 是新加）：先过校验，条目先写下去钥匙才有地方存；钥匙存不上就把条目退回去
function putEntry(file, entries, index, full, keyring) {
  const errors = validateEntry(full)
  if (errors.length > 0) return { ok: false, id: full.id, entries, errors, detail: entryDetail(full) }
  const { plain, secrets } = splitSecrets(full)
  const next = entries.slice()
  if (index < 0) next.push(plain)
  else next[index] = plain
  saveMcp(file, next)
  if (secrets) {
    const saved = storeSecrets(keyring, plain.id, secrets)
    if (!saved.ok) {
      saveMcp(file, entries)
      return { ok: false, id: plain.id, entries, errors: [saved.message] }
    }
  } else if (keyring && typeof keyring.remove === 'function') {
    keyring.remove(plain.id)
  }
  return { ok: true, id: plain.id, entries: next, errors: [] }
}

// 加一条：id 照名字自动起；input 是完整的一份（钥匙原文在里面，存的时候分开加密）
export function addMcp(file, input, keyring) {
  const entries = loadMcp(file)
  const full = cleanServer(input)
  return putEntry(file, entries, -1, { id: nextId(entries, idBase(full.name)), ...full }, keyring)
}

// 改一条：id 不许改；input 是改完以后完整的一份（留空沿用旧值那一步由调用方先合好）
export function updateMcp(file, id, input, keyring) {
  const entries = loadMcp(file)
  const index = entries.findIndex((entry) => entry.id === id)
  if (index < 0) return { ok: false, entries, errors: [t('common.badConfig')], detail: `no entry: ${id}` }
  return putEntry(file, entries, index, { id, ...cleanServer(input) }, keyring)
}

// 开关：只改 enabled，钥匙和别的字段不动
export function setMcpEnabled(file, id, on) {
  const entries = loadMcp(file)
  const entry = entries.find((one) => one.id === id)
  if (!entry) return { ok: false, entries, errors: [t('common.badConfig')], detail: `no entry: ${id}` }
  entry.enabled = on === true
  saveMcp(file, entries)
  return { ok: true, id, entries, errors: [] }
}

// 删一条：条目删掉，钥匙串里的钥匙一起删
export function removeMcp(file, id, keyring) {
  const entries = loadMcp(file)
  const kept = entries.filter((entry) => entry.id !== id)
  if (kept.length === entries.length) return { ok: false, entries, errors: [t('common.badConfig')], detail: `no entry: ${id}` }
  saveMcp(file, kept)
  if (keyring && typeof keyring.remove === 'function') keyring.remove(id)
  return { ok: true, entries: kept, errors: [] }
}

// ─── 交给 dsh ───────────────────────────────────────────────

// 服务名：剥掉 mcp- 前缀，正好落在 dsh 认的字符集和长度里
function serverName(entry) {
  const id = String(entry?.id ?? '')
  return id.startsWith('mcp-') && id.length > 4 ? id.slice(4) : id
}

// 服务名 → 用户起的名字：dsh 报的工具名是 mcp__<服务名>__<工具>，用量页要写用户认得的名字
export function mcpDisplayNames(entries) {
  return Object.fromEntries((Array.isArray(entries) ? entries : []).filter((one) => one?.id && one?.name).map((one) => [serverName(one), String(one.name)]))
}

// { 名: 值 } 换成 ACP 要的 [{ name, value }]
const pairs = (map) => Object.entries(map).map(([name, value]) => ({ name, value }))

// 这一条里要打码的值：像钥匙的请求头和环境变量、网址里的钥匙参数（带 Bearer 的也盖后半截）。
// 太短的不盖：回复里的普通字会被误盖成 ***
function secretValues(full) {
  const out = []
  const add = (value) => {
    if (typeof value === 'string' && value.length >= 6 && !out.includes(value)) out.push(value)
  }
  if (full.type === 'stdio') {
    for (const [name, value] of Object.entries(full.env)) if (SECRET_ENV_RE.test(name)) add(value)
    return out
  }
  for (const [name, value] of Object.entries(full.headers)) {
    if (!SECRET_HEADER_RE.test(name)) continue
    add(value)
    add(value.replace(/^Bearer\s+/i, ''))
  }
  try {
    for (const [key, value] of new URL(full.url).searchParams) {
      if (!QUERY_KEYS.includes(key.toLowerCase())) continue
      add(value)
      add(encodeURIComponent(value))
    }
  } catch {
    // 网址解不开：校验那一步已经挡掉了
  }
  return out
}

// 这一轮要用的外部工具服务：[{ server, secrets }]。
// server 是交给 dsh 的那条：网址型 { type: 'http', name, url, headers: [{ name, value }] }；
// 本机程序型（ACP 里没有 type 字段）{ name, command, args, env: [{ name, value }] }。
// 停用的、校验不过的、钥匙串读不出来的、程序找不到的都不进这个表。
function pickedMcp(entries, keyring) {
  const out = []
  for (const raw of Array.isArray(entries) ? entries : []) {
    const entry = normalizeEntry(raw)
    if (!entry || entry.enabled === false || validateEntry(entry).length > 0) continue
    const secrets = readSecrets(entry, keyring)
    if (!secrets) continue
    const full = fullServer(entry, secrets)
    const name = serverName(entry)
    if (full.type === 'stdio') {
      // dsh 只认完整路径：存的时候没找到的，这时候再按 PATH 找一次
      const command = resolveCommand(full.command)
      if (!command) continue
      out.push({ server: { name, command, args: full.args, env: pairs(full.env) }, secrets: secretValues(full) })
      continue
    }
    out.push({ server: { type: 'http', name, url: full.url, headers: pairs(full.headers) }, secrets: secretValues(full) })
  }
  return out
}

// 交给 dsh 的外部工具服务：ACP 原生做法，建会话时随 mcpServers 参数传。
export function mcpServersFor(entries, keyring) {
  return pickedMcp(entries, keyring).map((one) => one.server)
}

// 这一轮的外部工具服务：服务表 + 要打码的钥匙原文。
// 钥匙只在主进程内存里传（打码名单用），不写盘，也不进环境变量。
export function mcpToolsFor(entries, keyring) {
  const servers = []
  const secrets = []
  for (const one of pickedMcp(entries, keyring)) {
    servers.push(one.server)
    for (const value of one.secrets) if (!secrets.includes(value)) secrets.push(value)
  }
  return { servers, secrets }
}
