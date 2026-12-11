// 用量记录：每个任务每一轮结束，把这一轮的用量记进 userData 下的 usage.json，
// 设置页看最近 6 个月每月用了多少、每月怎么组成（缓存命中 / 没命中 / 输出）、哪个模型用了多少，
// 和「最近 10 个任务各用了多少」。记录只攒数；用量页上数都带单位（词元，界面上不写 token）。
// 不算钱（12-04）：估不准（峰谷价、起任务名和搜索背后的模型调用 dsh 不报），钱以各家后台为准。
// 每轮还记各工具调了几次（tools），用量页列「用到的工具」。
// 纯 Node、不碰 electron：node --test 直接测；壳（app/byok/shell.mjs）起进程时把 userData 交进来。

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { t } from '../copy/copy.mjs'

export const USAGE_FILE = 'usage.json'
const NAME_MAX = 20
// 每一轮的结果留最近多少条（诊断只看最近 10 个任务）
const ROUNDS_MAX = 500

// 合计公式（能跟 DeepSeek 后台对上的数）：
//   inputTokens + cacheReadTokens + cacheWriteTokens + outputTokens
// 后台按「输入（缓存命中 + 没命中）+ 输出」记。dsh 报的四个数里 inputTokens 只是
// 「没命中的输入」，不含缓存读、也不含缓存写——dsh-llm 的 types.d.ts 写明
// “inputTokens is uncached input only; billed input = sum of the three”
// （inputTokens + cacheReadTokens + cacheWriteTokens），docs/事件.md 也写了
// 「cacheWriteTokens 按未命中价算」，即后台把缓存写记进没命中的输入。所以四项全加。
// 联网搜索按次数记在 searches，不折进这个数。
export function usageTotal(usage) {
  const row = usage || {}
  return Math.round(count(row.inputTokens) + count(row.outputTokens) + count(row.cacheReadTokens) + count(row.cacheWriteTokens))
}

function count(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
}

// 任务名 = 用户那句话前 20 字左右：换行折成空格，免得名字里藏行
export function taskTitle(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX)
}

// 过万写「万」、保留一位小数（124.6 万、3.1 万），整数不带 .0（2 万）；不到一万写原数。
// 先除以 1000 再四舍五入：10500 → 1.1 万，不吃 1.05×10 的浮点亏。
export function formatCount(value) {
  const n = Math.max(0, Math.round(Number(value) || 0))
  if (n < 10_000) return String(n)
  const wan = Math.round(n / 1000) / 10
  return `${wan % 1 === 0 ? String(wan) : wan.toFixed(1)} ${t('usage.wan')}`
}

// 用量带上单位：「124.6 万词元」「3000 词元」
export function amountText(value) {
  const count = formatCount(value)
  return count.endsWith(t('usage.wan')) ? `${count}${t('usage.unit')}` : `${count} ${t('usage.unit')}`
}

const two = (n) => String(n).padStart(2, '0')

export function monthKey(at) {
  const date = new Date(at)
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}`
}

function validRow(row) {
  return !!row && typeof row === 'object' && typeof row.at === 'number' && Number.isFinite(row.at)
}

// 现在还有的三类线路。0.4.0 那条下线了的线路留下的老记录：线路和模型都不认，当「没记」
const ROUTES = new Set(['sidepass', 'deepseek', 'custom'])
// 这一轮的结果（app/task/session.mjs 记的）：完成 / 出错 / 拒答 / 停下
const OUTCOMES = new Set(['done', 'error', 'refused', 'stopped'])
function knownRoute(row) {
  if (typeof row.route !== 'string' || !row.route || ROUTES.has(row.route)) return row
  const { route, model, ...rest } = row
  return rest
}

function readRows(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    const rows = Array.isArray(parsed?.records) ? parsed.records : []
    return rows.filter(validRow).map(knownRoute)
  } catch {
    return [] // 文件坏了当没有：设置页照常开，下一轮会把它写成好的
  }
}

// 每一轮的结果（0.4.2 起，诊断要用）：跟 token 记录分开放，出错的轮次也能记
function readRounds(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    const rounds = Array.isArray(parsed?.rounds) ? parsed.rounds : []
    return rounds.filter((one) => one && typeof one === 'object' && typeof one.at === 'number' && Number.isFinite(one.at))
  } catch {
    return []
  }
}

// 本机的任务编号：会话那头给的是对话目录的完整路径（…\sidemate\tasks\20261130213831），
// 只留最后一段。整条截 40 个字的话同一台机器上所有任务都截成一样的前缀，任务数永远是 1，还把用户名记下来了
function taskId(value) {
  if (typeof value !== 'string') return ''
  return value.replace(/[\\/]+$/, '').split(/[\\/]/).pop().slice(0, 40)
}

// 这一轮各工具调了几次（dsh 报的工具名 → 次数）：名字截 80 字、最多 50 个、次数是正整数
function toolCounts(value) {
  if (!value || typeof value !== 'object') return null
  const out = {}
  for (const [name, n] of Object.entries(value).slice(0, 50)) {
    if (name && Number.isFinite(n) && n > 0) out[name.slice(0, 80)] = Math.round(n)
  }
  return Object.keys(out).length ? out : null
}

// 一份记录文件：add 一轮，read 全部。读写任一处失败都不抛，只回 false / 空表
export function createUsageStore({ file, now = () => Date.now() }) {
  return {
    file,
    read() {
      return readRows(file)
    },
    // 每一轮的结果（诊断要看）：只记结果、出错类、状态码、用时，不记 token
    rounds() {
      return readRounds(file)
    },
    add(usage, utterance = '') {
      try {
        const rows = readRows(file)
        const row = usage || {}
        rows.push({
          name: taskTitle(utterance),
          at: typeof row.at === 'number' && Number.isFinite(row.at) ? row.at : now(),
          inputTokens: count(row.inputTokens),
          outputTokens: count(row.outputTokens),
          cacheReadTokens: count(row.cacheReadTokens),
          cacheWriteTokens: count(row.cacheWriteTokens),
          searches: count(row.searches),
          // 走的哪类线路、哪个模型（0.4.1 起才记；老记录没有，统计里算「没记」）
          ...(typeof row.route === 'string' && row.route ? { route: row.route.slice(0, 16) } : {}),
          ...(typeof row.model === 'string' && row.model ? { model: row.model.slice(0, 48) } : {}),
          // 本机的任务编号（0.4.2 起）：同一个任务的几轮记同一个，统计里任务数、轮数才分得开。只在本机，不发
          ...(taskId(row.task) ? { task: taskId(row.task) } : {}),
          // 各工具调了几次（0.4.3 起；老记录只有 searches）
          ...(toolCounts(row.tools) ? { tools: toolCounts(row.tools) } : {}),
        })
        writeAll(file, { records: rows, rounds: readRounds(file) })
        return true
      } catch {
        return false // 写不进（盘满、目录只读）就丢这一轮的记录，不能崩
      }
    },
    // 记一轮的结果（诊断用）：token 那边照旧，失败的轮次也有结果
    addRound(round) {
      try {
        const one = round || {}
        const outcome = OUTCOMES.has(one.outcome) ? one.outcome : ''
        if (!outcome) return false
        const rounds = readRounds(file)
        rounds.push({
          at: Number.isFinite(one.at) ? one.at : now(),
          ...(taskId(one.task) ? { task: taskId(one.task) } : {}),
          ...(typeof one.route === 'string' && one.route ? { route: one.route.slice(0, 16) } : {}),
          outcome,
          ...(typeof one.errorKind === 'string' && one.errorKind ? { errorKind: one.errorKind.slice(0, 16) } : {}),
          ...(Number.isFinite(one.status) && one.status > 0 ? { status: Math.round(one.status) } : {}),
          ...(Number.isFinite(one.ms) && one.ms >= 0 ? { ms: Math.round(one.ms) } : {}),
        })
        writeAll(file, { records: readRows(file), rounds: rounds.slice(-ROUNDS_MAX) })
        return true
      } catch {
        return false
      }
    },
  }
}

// 写 usage.json：token 记录和每一轮的结果放一个文件里
function writeAll(file, { records, rounds }) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify({ version: 1, records, rounds }, null, 2)}\n`, 'utf8')
}

let store = null

// 壳起进程时把 userData 交进来；传空等于解绑（测试收尾用）。没绑过就什么都不记
export function bindUsageStore(dir) {
  store = dir ? createUsageStore({ file: join(dir, USAGE_FILE) }) : null
  return store
}

// 一共跟伙伴说了几轮（不算 skip 里那几种名字的，比如桌伴替它开口打招呼那一轮）：小岛悬停的新手提示做满几轮就不冒（0.5.1）
export function roundsDone(skip = []) {
  if (!store) return 0
  const names = new Set(skip)
  return store.read().filter((one) => one && !names.has(one.name)).length
}

// app/task/session.mjs 每轮收尾调用这一处：用户那句话当任务名 + 这一轮的用量（含 searches、tools）
export function noteUsage(utterance, usage) {
  if (!store) return false
  return store.add(usage, utterance)
}

// app/task/session.mjs 每轮收场调用这一处：这一轮的结果（诊断要看每个任务的结果）
export function noteRound(round) {
  if (!store) return false
  return store.addRound(round)
}

// 往前看几个月（含这个月）：设置页那排小柱子
export const MONTHS_SHOWN = 6

// 线路的名字（0.4.1 以前的记录没有线路，归「没记」）
const ROUTE_KEYS = { sidepass: 'usage.routeSidepass', deepseek: 'usage.routeDeepseek', custom: 'usage.routeCustom' }

// 「用到的工具」只列用户看得懂、可能要钱或有次数限制的（读写文件、跑命令这些不列）。
// 桌伴自己的两件工具在 sidemate-tools 这个服务里；别的 mcp__<服务名>__ 是用户配的外部工具，按服务算
const OWN_TOOLS = 'mcp__sidemate-tools__'
function toolGroup(name, serverNames) {
  if (name === 'web_search') return { key: 'search', label: t('usage.toolSearch') }
  if (name === 'web_fetch' || name === `${OWN_TOOLS}fetch_blocked_page`) return { key: 'fetch', label: t('usage.toolFetch') }
  if (name === `${OWN_TOOLS}read_scanned_file`) return { key: 'ocr', label: t('usage.toolOcr') }
  const server = /^mcp__(.+?)__/.exec(name)?.[1]
  // 0.5 起桌伴自带的两个服务：bot 的内置浏览器列一行（不打「外部工具」）；
  // 信箱（sidemate：同事之间发信、下一步按钮、定时任务这些）是桌伴自己的协作，不花钱不限次数，不列
  if (server === 'browser') return { key: 'browser', label: t('usage.toolBrowser') }
  if (!server || server === 'sidemate-tools' || server === 'sidemate') return null
  return { key: `mcp:${server}`, label: serverNames[server] || server, external: true }
}

// 老记录（0.4.3 以前）没有 tools，只有 searches：当联网搜索算
function rowTools(row) {
  if (row.tools && typeof row.tools === 'object') return row.tools
  return count(row.searches) ? { web_search: count(row.searches) } : {}
}

// 一个月的明细（不只一个总数）：合计、组成（缓存命中 / 没命中的输入 / 输出）、用到的工具、按模型分。
// 跟「分享统计数据」发给服务器的同一份记录（app/models/sidepass-account.mjs dailyStats），口径一样。
// nameOf(route, model)：模型的显示名（设置那边照模型清单给，自定义的写用户起的名字），给不出就写模型 ID；
// serverNames：外部工具的服务名 → 用户起的名字（删掉了的写服务名）
// botNames：伙伴编号 → 名字（记录里的 task 就是伙伴编号）：按伙伴分（12-11）。
// 认不出的（0.4 那种任务、删掉了的伙伴）并成一行「其他」，排最后
function monthDetail(rows, nameOf, serverNames, botNames = {}) {
  const parts = { hit: 0, miss: 0, output: 0 }
  let searches = 0
  const byBot = new Map()
  const byModel = new Map()
  const byTool = new Map()
  for (const row of rows) {
    parts.hit += count(row.cacheReadTokens)
    parts.miss += count(row.inputTokens) + count(row.cacheWriteTokens)
    parts.output += count(row.outputTokens)
    searches += count(row.searches)
    for (const [name, n] of Object.entries(rowTools(row))) {
      const group = toolGroup(name, serverNames)
      if (!group || !count(n)) continue
      const one = byTool.get(group.key) || { ...group, n: 0 }
      one.n += count(n)
      byTool.set(group.key, one)
    }
    const who = typeof row.task === 'string' && typeof botNames?.[row.task] === 'string' ? row.task : ''
    const mate = byBot.get(who) || { name: who ? botNames[who] : t('usage.otherBots'), other: !who, total: 0, rounds: 0 }
    mate.total += usageTotal(row)
    mate.rounds += 1
    byBot.set(who, mate)
    const route = ROUTE_KEYS[row.route] ? row.route : ''
    // 通行证那条线路只认「桌伴通行证」，不写里面是哪个模型
    const model = route === 'sidepass' ? '' : typeof row.model === 'string' ? row.model : ''
    const key = `${route}|${model}`
    const one = byModel.get(key) || { route, model, total: 0, rounds: 0 }
    one.total += usageTotal(row)
    one.rounds += 1
    byModel.set(key, one)
  }
  const total = parts.hit + parts.miss + parts.output
  const pct = (n) => (total > 0 ? Math.round((n / total) * 1000) / 10 : 0)
  // 用量是 0 的（失败的轮次）不列
  const models = [...byModel.values()].filter((one) => one.total > 0).sort((a, b) => b.total - a.total).map((one) => {
    const name = one.route === 'sidepass' ? t('usage.routeSidepass') : (one.model && nameOf(one.route, one.model)) || one.model || t('usage.modelUnknown')
    const route = one.route && one.route !== 'sidepass' ? t(ROUTE_KEYS[one.route]) : ''
    return {
      name,
      // 线路小标跟名字一样（DeepSeek · DeepSeek）就不摆
      route: route === name ? '' : route,
      total: amountText(one.total),
      share: pct(one.total),
      rounds: one.rounds,
    }
  })
  // 按伙伴：用得多的在前，「其他」排最后；用量是 0 的不列
  const bots = [...byBot.values()].filter((one) => one.total > 0)
    .sort((a, b) => Number(a.other) - Number(b.other) || b.total - a.total)
    .map((one) => ({ name: one.name, total: amountText(one.total), share: pct(one.total), rounds: one.rounds }))
  const tools = [...byTool.values()].sort((a, b) => b.n - a.n).map((one) => ({
    name: one.label,
    tag: one.external ? t('usage.toolExternal') : '',
    times: t('usage.toolTimes', { n: one.n }),
  }))
  return {
    total: amountText(total),
    raw: total,
    tools,
    parts: [
      { id: 'hit', label: t('usage.partHit'), value: amountText(parts.hit), share: pct(parts.hit) },
      { id: 'miss', label: t('usage.partMiss'), value: amountText(parts.miss), share: pct(parts.miss) },
      { id: 'output', label: t('usage.partOutput'), value: amountText(parts.output), share: pct(parts.output) },
    ],
    searches,
    rounds: rows.length,
    bots,
    models,
  }
}

// 设置页那份视图：最近 6 个月每月一根柱子，每个月的明细（按伙伴分、按模型分、用到的工具、组成）。
// 原来最下面还有「最近 10 个任务」，12-11 换成每个月按伙伴分。
// heading / total 还是这个月的（老页面、测试照旧读）。nameOf、botNames 见 monthDetail
export function usageView(records, now = Date.now(), { nameOf = () => '', serverNames = {}, botNames = {} } = {}) {
  const rows = (Array.isArray(records) ? records : []).filter(validRow).slice()
  rows.sort((a, b) => b.at - a.at)
  const month = monthKey(now)
  const base = new Date(now)
  const months = []
  for (let i = MONTHS_SHOWN - 1; i >= 0; i--) {
    const d = new Date(base.getFullYear(), base.getMonth() - i, 1)
    const key = monthKey(d.getTime())
    months.push({ key, label: t('usage.monthLabel', { month: d.getMonth() + 1 }), current: key === month, ...monthDetail(rows.filter((row) => monthKey(row.at) === key), nameOf, serverNames, botNames) })
  }
  const peak = Math.max(0, ...months.map((m) => m.raw))
  for (const m of months) m.height = peak > 0 ? Math.round((m.raw / peak) * 100) : 0
  return {
    heading: t('usage.heading', { month: base.getMonth() + 1 }),
    total: months.at(-1).total,
    months,
  }
}
