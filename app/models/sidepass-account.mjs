// 桌伴通行证跟 sidemate 服务器打交道的几件事（微信扫码、用户页）。只给主进程用（要联网、要写文件）。
// · 本机设备号：装好以后第一次用到时随机生成一个，存在 data\device.json，之后不变。服务器靠它数「一个码几台电脑」。
// · 请求头：通行证那条线路的每个请求带设备号、电脑名、桌伴版本（dsh 的线路配置里写死，见 app/dsh/models.mjs）。
// · 本周已用：问服务器（只回百分比、日期、在用哪份权益、绑了哪几台电脑），结果在内存里留一份给模型页、任务窗用。
// · 微信扫码：要一个 8 位设备码，等小程序那边绑好，拿到这台电脑的凭据（sm- 开头）。
// · 分享统计数据（默认开，用户能关）：本机用量记录按天加总，只发 token 数、任务数、轮数和桌伴版本，不发任务名和内容。

import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { dirname } from 'node:path'
import { SIDEPASS_BASE_URL } from './sidepass.mjs'

const TIMEOUT_MS = 15_000
const ID_RE = /^[A-Za-z0-9-]{8,64}$/

// 本机设备号和电脑名。设备号文件读不出（第一次、坏了）就新生成一个写回去；写不进也照样用这一次的
export function deviceIdentity(file) {
  let id = ''
  try { id = String(JSON.parse(readFileSync(file, 'utf8'))?.id || '') } catch { id = '' }
  if (!ID_RE.test(id)) {
    id = randomUUID()
    try {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, `${JSON.stringify({ id }, null, 2)}\n`, { mode: 0o600 })
    } catch { /* 写不进就只用这一次 */ }
  }
  let computer = ''
  try { computer = hostname().slice(0, 64) } catch { computer = '' }
  return { id, computer }
}

// 通行证请求带的三个头。电脑名可能有中文，按 URL 编码（服务器那边解）
// internal：内部机器（团队自己的开发/测试机）多带一个头，服务器那边分开算；不是内部的一律不带。
// 这里不引 electron（这模块被测试直接用）：internal 由调用方传进来。
export function passHeaders({ device, version, internal = false } = {}) {
  const headers = {
    'X-Sidemate-Device': String(device?.id || ''),
    'X-Sidemate-Computer': encodeURIComponent(String(device?.computer || '')),
    'X-Sidemate-Client': String(version || ''),
  }
  if (internal === true) headers['X-Sidemate-Internal'] = '1'
  return headers
}

async function call(fetchImpl, url, init) {
  try {
    const res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) })
    let body = null
    try { body = await res.json() } catch { body = null }
    return { status: res.status, body }
  } catch {
    return { status: 0, body: null }
  }
}

// 本周已用：{ ok: true, quota } 或 { ok: false, kind }（net 连不上 · bad 码不对或停用 · 别的是服务器给的类型）
// minGapMs：两次至少隔多久（传输策略）；离上次问到不满这么久就用上次的，不联网
export async function fetchQuota({ key, device, version, internal = false, minGapMs = 0, base = SIDEPASS_BASE_URL, fetchImpl = fetch, now = Date.now } = {}) {
  if (!key) return { ok: false, kind: 'none' }
  if (minGapMs > 0 && remembered.quota && now() - remembered.at < minGapMs && remembered.key === key) return { ok: true, quota: remembered.quota, cached: true }
  const r = await call(fetchImpl, `${base}/v1/sidemate/quota`, { headers: { Authorization: `Bearer ${key}`, ...passHeaders({ device, version, internal }) } })
  if (r.status === 200 && r.body && typeof r.body.usedPercent === 'number') {
    remembered = { at: now(), quota: r.body, key }
    return { ok: true, quota: r.body }
  }
  if (r.status === 0) return { ok: false, kind: 'net' }
  return { ok: false, kind: r.status === 401 ? 'bad' : String(r.body?.error?.type || 'other'), message: String(r.body?.error?.message || '') }
}

// 服务器开关：「微信扫码登录」显不显示。问不到、超时都当关着（小程序没发布时扫进去打不开）；
// 问到了 5 分钟内不再问
let config = { at: 0, value: null }
export async function fetchConfig({ base = SIDEPASS_BASE_URL, fetchImpl = fetch, now = Date.now } = {}) {
  if (config.value && now() - config.at < 300_000) return config.value
  const r = await call(fetchImpl, `${base}/account/config`, {})
  const value = { wechatLogin: r.status === 200 && r.body?.wechatLogin === true }
  if (r.status === 200) config = { at: now(), value }
  return value
}
export function forgetConfig() { config = { at: 0, value: null } }

// 上一次问到的本周已用（模型页、任务窗菜单同步要用，不再联网）；退出时清掉
let remembered = { at: 0, quota: null }
export function lastQuota() { return remembered.quota }
export function forgetQuota() { remembered = { at: 0, quota: null } }

// 微信扫码第一步：要一个设备码（小程序码拿不到时 qr 是 null，页面用内置的固定小程序码）。
// carry：体验码登录着点「绑到微信」时带上现在那个码，小程序那边绑好时一起放进微信账号（码太长记不住）
export async function wechatStart({ device, version, carry = '', base = SIDEPASS_BASE_URL, fetchImpl = fetch } = {}) {
  const body = { deviceId: device?.id, computer: device?.computer || '', version: String(version || '') }
  if (carry) body.carry = String(carry)
  const r = await call(fetchImpl, `${base}/account/device/start`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (r.status === 200 && r.body?.code && r.body?.poll) return { ok: true, code: r.body.code, poll: r.body.poll, expiresAt: r.body.expiresAt, interval: r.body.interval || 3, qr: r.body.qr || null }
  return { ok: false, kind: r.status === 0 ? 'net' : r.status === 429 ? 'busy' : 'other' }
}

// 第二步：等小程序那边绑好。回 { status: waiting | bound | expired | net | other }，bound 时带 key（只给这一次）
export async function wechatPoll({ poll, base = SIDEPASS_BASE_URL, fetchImpl = fetch } = {}) {
  const r = await call(fetchImpl, `${base}/account/device/poll`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ poll }) })
  if (r.status === 200 && typeof r.body?.status === 'string') return r.body.status === 'bound' && typeof r.body.key === 'string' ? { status: 'bound', key: r.body.key } : { status: r.body.status }
  return { status: r.status === 0 ? 'net' : 'other' }
}

// 用量记录按天加总（北京时间），最近 days 天。输入 = 没命中缓存的（含缓存写），缓存命中单独一项。
// 一条记录是一个任务的一轮：turns 是条数；tasks 是那天有几个不同的任务（0.4.2 起记录带本机任务编号，
// 更早的记录没编号，一条算一个任务）。0.4.1 以前发的 tasks 其实是轮数，服务器那边按有没有 turns 分。
// since（YYYY-MM-DD，北京时间）：「分享统计数据」关了又打开的，从打开那天起才算，关着那些天的不补发
export function dailyStats(records, { now = Date.now(), days = 7, since = '' } = {}) {
  const dayOf = (at) => new Date(at + 8 * 3600 * 1000).toISOString().slice(0, 10)
  const oldest = dayOf(now - (days - 1) * 86_400_000)
  const byDay = new Map()
  const taskSets = new Map()
  for (const row of Array.isArray(records) ? records : []) {
    if (!row || typeof row.at !== 'number') continue
    const day = dayOf(row.at)
    if (day < oldest || day < since) continue
    const one = byDay.get(day) || { day, input: 0, cacheHit: 0, output: 0, tasks: 0, turns: 0, searches: 0, routes: [] }
    const input = num(row.inputTokens) + num(row.cacheWriteTokens)
    one.input += input
    one.cacheHit += num(row.cacheReadTokens)
    one.output += num(row.outputTokens)
    one.searches += num(row.searches)
    one.turns += 1
    const seen = taskSets.get(day) || new Set()
    taskSets.set(day, seen)
    if (typeof row.task !== 'string' || !row.task) one.tasks += 1
    else if (!seen.has(row.task)) { seen.add(row.task); one.tasks += 1 }
    // 按线路、模型再分一层（0.4.1 起；老记录没线路，记成 unknown）：看多少人用自己的密钥、用哪些模型
    const route = typeof row.route === 'string' && row.route ? row.route : 'unknown'
    const model = typeof row.model === 'string' ? row.model.slice(0, 48) : ''
    let r = one.routes.find((x) => x.route === route && x.model === model)
    if (!r) { r = { route, model, input: 0, cacheHit: 0, output: 0, searches: 0, turns: 0 }; one.routes.push(r) }
    r.input += input
    r.cacheHit += num(row.cacheReadTokens)
    r.output += num(row.outputTokens)
    r.searches += num(row.searches)
    r.turns += 1
    byDay.set(day, one)
  }
  return [...byDay.values()].sort((a, b) => (a.day < b.day ? -1 : 1))
}
const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : 0)
