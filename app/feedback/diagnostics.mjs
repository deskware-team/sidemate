// 诊断信息：本机的状况收成一份 JSON，给用户导出、发给技术支持。
//
// 只有数字和状态，没有内容：不带任务名、对话、文件名和路径、报错原文、token 数、密钥、
// 模型地址、自己配的模型名、技能和外部工具服务的名字和地址、电脑名、dsh 日志。
// 外面给的（版本、系统、内存、磁盘、路径、能力个数、能不能联网）全靠注入，方便测，也不引 electron。
// 纯 Node 模块：主进程和 node --test 都能用。

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { SIDEPASS_BASE_URL } from '../models/sidepass.mjs'

// 整份最多 10 KB：超了先砍出错记录，再砍任务
export const DIAGNOSTICS_MAX_BYTES = 10 * 1024
// 磁盘剩不到 2 GB 算低
const LOW_DISK_BYTES = 2 * 1024 * 1024 * 1024
// 内存档位：<6 → 4、<12 → 8、<24 → 16、其余算 32
const MEM_TIERS = [[6, 4], [12, 8], [24, 16]]
// 出错记录最多留 50 条、任务最多留 10 个
const ERRORS_MAX = 50
const TASKS_MAX = 10
// 探活超时
const PROBE_TIMEOUT_MS = 5000
const DEEPSEEK_URL = 'https://api.deepseek.com'

// 给用户看、也发给服务器的那段字（就是这份 JSON，不多不少）
export function diagnosticsText(obj) {
  return JSON.stringify(obj ?? {}, null, 2)
}

// 收一份诊断信息。deps 全注入：
//   version 桌伴版本 · os { release, arch } · totalMemBytes · freeDiskBytes（存数据的那个盘）
//   paths { usage, counts, taskLog, newsLog, petLog, settingsLog, model, mcp }
//   abilities { skills, skillsOn, mcps, mcpsOn } · searchOn · fetchImpl · proxy() · now()
export async function collectDiagnostics(deps = {}) {
  const paths = deps.paths && typeof deps.paths === 'object' ? deps.paths : {}
  const abilities = deps.abilities && typeof deps.abilities === 'object' ? deps.abilities : {}
  const route = routeOf(paths.model)
  // skipNet：「关于」页导出到桌面时全程不连服务器（验收），联网那一块写 null
  const net = deps.skipNet === true ? null : await netOf(deps)
  const obj = {
    env: {
      version: String(deps.version ?? ''),
      os: String(deps.os?.release ?? ''),
      arch: String(deps.os?.arch ?? ''),
      memGB: memTier(deps.totalMemBytes),
      lowDisk: Number(deps.freeDiskBytes) < LOW_DISK_BYTES,
    },
    route: {
      default: route.default,
      ...(route.custom ? { custom: route.custom } : {}),
      search: deps.searchOn === true,
    },
    tasks: taskList(paths.usage),
    errors: errorList(paths),
    abilities: {
      skills: num(abilities.skills),
      skillsOn: num(abilities.skillsOn),
      mcps: num(abilities.mcps),
      mcpsOn: num(abilities.mcpsOn),
      mcpsFailed: mcpFailed(paths.mcp),
    },
    net,
  }
  return fit(obj)
}

// 「诊断信息详情」里看过的那一份，收了多久以内提交时还发它：超过就现收一份
export const SHOWN_DIAG_MAX_AGE_MS = 10 * 60_000

// 提交反馈时附带哪一份诊断信息。flag 是页面传来的 form.diag：
// 'shown' 勾了、点开看过详情 · true 勾了没点开 · 别的（false、没传）没勾。
// shown 是点开详情时主进程收的那份 { text, at }（at 是收的时间）。
// 回 'none' 不带 · 'shown' 发看过的那一份（一字不差）· 'fresh' 现收一份。
// 只有页面说看过、那份又是 10 分钟内收的才复用：点开过一次、几天后再提交，不能把那份旧的当新的发
export function diagChoice(flag, shown, now = Date.now()) {
  if (flag !== 'shown' && flag !== true) return 'none'
  const age = now - Number(shown?.at)
  const recent = typeof shown?.text === 'string' && shown.text !== '' && age >= 0 && age <= SHOWN_DIAG_MAX_AGE_MS
  return flag === 'shown' && recent ? 'shown' : 'fresh'
}

// 导出到桌面上：sidemate-diagnostics-YYYYMMDD-HHmmss.json（北京时间）。不连网，回完整路径
export function exportDiagnostics({ dir, text, now = Date.now } = {}) {
  const folder = String(dir ?? '')
  const file = join(folder, `sidemate-diagnostics-${beijingStamp(now())}.json`)
  mkdirSync(folder, { recursive: true })
  writeFileSync(file, String(text ?? ''), 'utf8')
  return file
}

// —————————————————————————————— 小的 ——————————————————————————————

function num(value) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0
}

function readJson(file) {
  if (!file) return null
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

function readLines(file) {
  if (!file) return []
  try {
    return readFileSync(file, 'utf8').split(/\r?\n/).filter((line) => line.trim() !== '')
  } catch {
    return []
  }
}

// 内存多少：算个档位，够看问题就行
function memTier(bytes) {
  const gb = Number(bytes) / (1024 * 1024 * 1024)
  if (!Number.isFinite(gb) || gb <= 0) return 0
  for (const [limit, tier] of MEM_TIERS) if (gb < limit) return tier
  return 32
}

// 默认走哪条线路：看清单里默认那条是哪类（通行证那条算 sidepass）；
// 没配模型（清单没有、读不出）或者默认那条找不到：报 none，不冒充 DeepSeek
function routeOf(file) {
  const catalog = readJson(file)
  const entries = Array.isArray(catalog?.entries) ? catalog.entries : []
  const id = String(catalog?.default?.entry ?? '')
  const entry = entries.find((one) => one && typeof one === 'object' && one.id === id)
  if (!entry) return { default: 'none' }
  if (entry.pass === true) return { default: 'sidepass' }
  if (entry.kind === 'deepseek') return { default: 'deepseek' }
  return {
    default: 'custom',
    custom: {
      format: entry.protocol === 'openai' ? 'openai' : 'anthropic',
      // 清单上记的「测试」结果：'ok' → 通、'failed' → 不通、没记 → 不知道
      lastTestOk: entry.lastTest === 'ok' ? true : entry.lastTest === 'failed' ? false : null,
    },
  }
}

// 最近的任务：从用量记录来的（每一轮的结果那一段；老版本只有 token 记录时只当任务做过）
const OUTCOMES = ['done', 'error', 'refused', 'stopped']

function taskList(file) {
  const parsed = readJson(file) || {}
  const map = new Map()
  const touch = (key) => {
    const one = map.get(key) || { at: 0, route: 'unknown', result: 'done', errorKind: '', status: 0, ms: 0, turns: 0 }
    map.set(key, one)
    return one
  }
  for (const row of Array.isArray(parsed.rounds) ? parsed.rounds : []) {
    if (!row || typeof row !== 'object') continue
    const at = Number(row.at)
    if (!Number.isFinite(at)) continue
    const key = typeof row.task === 'string' && row.task ? row.task : `at:${at}`
    const one = touch(key)
    one.turns += 1
    one.ms += Number.isFinite(row.ms) && row.ms > 0 ? Math.round(row.ms) : 0
    if (typeof row.route === 'string' && row.route) one.route = row.route
    if (OUTCOMES.includes(row.outcome)) one.result = row.outcome
    if (typeof row.errorKind === 'string' && row.errorKind) one.errorKind = row.errorKind
    if (Number.isFinite(row.status) && row.status > 0) one.status = Math.round(row.status)
    if (at >= one.at) one.at = at
  }
  // 老记录（只有 token 的那种）：只当这个任务做过
  for (const row of Array.isArray(parsed.records) ? parsed.records : []) {
    if (!row || typeof row !== 'object') continue
    const at = Number(row.at)
    if (!Number.isFinite(at)) continue
    const key = typeof row.task === 'string' && row.task ? row.task : `at:${at}`
    if (map.has(key)) continue
    const one = touch(key)
    one.turns += 1
    if (typeof row.route === 'string' && row.route) one.route = row.route
    if (at > one.at) one.at = at
  }
  return [...map.values()]
    .sort((a, b) => b.at - a.at)
    .slice(0, TASKS_MAX)
    .map((one) => ({
      at: one.at,
      route: one.route,
      result: one.result,
      ...(one.errorKind ? { errorKind: one.errorKind } : {}),
      ...(one.status ? { status: one.status } : {}),
      ms: one.ms,
      turns: one.turns,
    }))
}

// 出错记录：日志里每行一个 JSON，只挑出错的，别的字段一律不抄（原文可能带文件名）
const AREAS = [
  ['task', 'taskLog'],
  ['news', 'newsLog'],
  ['pet', 'petLog'],
  ['settings', 'settingsLog'],
]
const ERROR_EVENT = /fail|error|crash/i
// 任务窗崩溃（render-gone）、崩得太勤不再重开（render-gave-up）、未响应（unresponsive），app/task/shell.mjs 记的：
// 名字里没有 fail|error|crash，单独认。只带事件名和 Electron 给的那几种固定 reason，退出码和别的字段一律不抄；
// 正常退出（clean-exit）不算出错
const WINDOW_EVENTS = new Set(['render-gone', 'render-gave-up', 'unresponsive'])
// 盯着的文件夹断了（删了、改名了、盘拔了，app/routines/folder-watch.mjs 记的 folder-gone）：名字里没有 fail，单独认（x6c P2）。
// 只带事件名：日志里那行的 why 是系统原话，可能带路径（用户名），不抄
const PLAIN_EVENTS = new Set(['folder-gone'])
const GONE_REASONS = new Set(['abnormal-exit', 'killed', 'crashed', 'oom', 'launch-failed', 'integrity-failure', 'memory-eviction'])

function errorList(paths) {
  const out = []
  for (const [area, key] of AREAS) {
    for (const line of readLines(paths?.[key])) {
      let row = null
      try {
        row = JSON.parse(line)
      } catch {
        continue
      }
      if (!row || typeof row !== 'object') continue
      const event = String(row.event ?? '')
      if (WINDOW_EVENTS.has(event)) {
        if (row.reason === 'clean-exit') continue
        out.push({
          t: Number.isFinite(Number(row.t)) ? Number(row.t) : 0,
          area,
          event,
          ...(GONE_REASONS.has(row.reason) ? { reason: row.reason } : {}),
        })
        continue
      }
      if (PLAIN_EVENTS.has(event)) {
        out.push({ t: Number.isFinite(Number(row.t)) ? Number(row.t) : 0, area, event })
        continue
      }
      const code = row.code ?? row.dshCode
      if (!ERROR_EVENT.test(event) && code === undefined) continue
      out.push({
        t: Number.isFinite(Number(row.t)) ? Number(row.t) : 0,
        area,
        event,
        ...(code !== undefined && code !== '' ? { code: String(code) } : {}),
        ...(Number.isFinite(Number(row.status)) && Number(row.status) > 0 ? { status: Number(row.status) } : {}),
      })
    }
  }
  return out.sort((a, b) => b.t - a.t).slice(0, ERRORS_MAX)
}

// 测不通的外部工具服务有几个（只有个数，不带名字和地址）
function mcpFailed(file) {
  const status = readJson(file)?.mcpStatus
  if (!status || typeof status !== 'object') return 0
  return Object.values(status).filter((one) => one && typeof one === 'object' && one.ok === false).length
}

// 联网状况：两个地址各发一次 GET，5 秒超时，回了任何 HTTP 码都算通
async function netOf(deps) {
  const fetchImpl = typeof deps.fetchImpl === 'function' ? deps.fetchImpl : fetch
  const deskware = await probe(fetchImpl, SIDEPASS_BASE_URL)
  const deepseek = await probe(fetchImpl, DEEPSEEK_URL)
  let proxy = false
  try {
    proxy = (await deps.proxy?.()) === true
  } catch {
    proxy = false
  }
  return { deskware, deepseek, proxy }
}

async function probe(fetchImpl, url) {
  const started = Date.now()
  try {
    await fetchImpl(url, { method: 'GET', signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) })
    return { ok: true, ms: Date.now() - started }
  } catch {
    return { ok: false, ms: Date.now() - started }
  }
}

// 整段不超过 10 KB：先砍出错记录，再砍任务。
// 记录都是按时间新到旧排的，从尾巴砍（最老的先走），留下的就是最新的。
function fit(obj) {
  while (size(obj) > DIAGNOSTICS_MAX_BYTES && obj.errors.length > 0) obj.errors.pop()
  while (size(obj) > DIAGNOSTICS_MAX_BYTES && obj.tasks.length > 0) obj.tasks.pop()
  return obj
}

function size(obj) {
  return Buffer.byteLength(diagnosticsText(obj), 'utf8')
}

// 北京时间：文件名上的那串
function beijingStamp(at) {
  const date = new Date(Number(at) + 8 * 3600 * 1000)
  const two = (n) => String(n).padStart(2, '0')
  return `${date.getUTCFullYear()}${two(date.getUTCMonth() + 1)}${two(date.getUTCDate())}-${two(date.getUTCHours())}${two(date.getUTCMinutes())}${two(date.getUTCSeconds())}`
}
