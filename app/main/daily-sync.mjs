// 每天同步一次（检查更新和统计数据一次发，不分散）。
// 什么时候发：桌伴起来一分钟后发一次，之后每小时看一眼，离上次满 20 小时才发（一天最多一次）；「关于」页点「检查更新」马上发。
// 发什么：只带版本号；打开了「分享统计数据」的另带本机编号、Windows 版本、最近 7 天每天的用量（token 数、任务数、轮数），
// 每天的次数（任务结果、功能用量、稳定性，app/usage/counts.mjs）和首次运行走到哪一步。都只有数和类别，写在隐私声明第四条。
// 「分享统计数据」关了又打开的：用量和每天的次数只发打开那天（北京时间）及以后的，关着那些天的不补发（隐私声明第四条：关闭后不再发送）。
// 「自动检查更新」和「分享统计数据」都关着：完全不连我们的服务器（用桌伴通行证干活除外）。
// 服务器回「现在这一版」：比这台新就在「关于」页写「有新版本」、弹一次系统通知；低于「最低版本」的每次启动都提醒。
// 0.5.2 起：服务器给了安装包的下载地址和 sha256 的，在后台下好（./updater.mjs），用户点「安装更新」才装；没给的只提醒。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { shareSinceIn } from '../byok/vault.mjs'
import { dailyStats } from '../models/sidepass-account.mjs'
import { SIDEPASS_BASE_URL } from '../models/sidepass.mjs'

export const SYNC_GAP_MS = 20 * 3600_000
const RETRY_MS = 3600_000

// 传输策略（服务器每天同步的回包带回来）：服务器不主动连桌伴，下次同步才照着发。
// 只认让桌伴少发、慢发的：比桌伴自己的默认更勤的不认（照默认）；用户在桌伴里关掉的，策略开着也不发。
export function effectivePolicy(raw) {
  const p = raw && typeof raw === 'object' ? raw : {}
  const clamp = (v, lo, hi) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Math.min(hi, Math.max(lo, Number(v))) : lo)
  return {
    syncHours: clamp(p.syncHours, 20, 72),
    quotaMinutes: clamp(p.quotaMinutes, 1, 60),
    shareDays: p.shareDays !== false,
    shareRoutes: p.shareRoutes !== false,
    shareEnv: p.shareEnv !== false,
    // 0.4.2 加的五类：每类管理台能单独关
    shareResults: p.shareResults !== false,
    shareFeatures: p.shareFeatures !== false,
    shareStability: p.shareStability !== false,
    shareOs: p.shareOs !== false,
    shareFirstRun: p.shareFirstRun !== false,
  }
}

// 每天的次数照策略挑：键的头一段是哪类（result 任务结果 · feature 功能用量 · stable 稳定性），那类关了就不带
function pickCounts(list, policy) {
  const on = { result: policy.shareResults, feature: policy.shareFeatures, stable: policy.shareStability }
  return (Array.isArray(list) ? list : [])
    .map(({ day, n }) => ({ day, n: Object.fromEntries(Object.entries(n || {}).filter(([k]) => on[k.split('.')[0]] === true)) }))
    .filter((one) => Object.keys(one.n).length)
}

// 版本号比大小：0.4.1-beta.10 < 0.4.1 < 0.4.2；数字一段一段比，带 -beta 的比正式版小（服务器 cdn.mjs 里同一份）
export function cmpVersion(a, b) {
  const split = (v) => { const [main, pre = ''] = String(v || '').split('-'); return { nums: main.split('.').map((x) => Number(x) || 0), pre } }
  const x = split(a), y = split(b)
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) { const d = (x.nums[i] || 0) - (y.nums[i] || 0); if (d) return d > 0 ? 1 : -1 }
  if (x.pre === y.pre) return 0
  if (!x.pre) return 1
  if (!y.pre) return -1
  const px = x.pre.split('.'), py = y.pre.split('.')
  for (let i = 0; i < Math.max(px.length, py.length); i++) {
    const p = px[i] ?? '', q = py[i] ?? ''
    const d = /^\d+$/.test(p) && /^\d+$/.test(q) ? Number(p) - Number(q) : p.localeCompare(q)
    if (d) return d > 0 ? 1 : -1
  }
  return 0
}

// checkUpdates / shareStats：两个开关现在开没开（每次现读）；records：用量记录；device：本机编号；
// abilities：装了几个技能、配了几个外部工具服务（只有个数，跟统计一起发，见 app/settings/abilities.mjs 的 abilityCounts）
// counts：每天的次数和首次运行（app/usage/counts.mjs 的 snapshot / sent）；os：Windows 版本号和 x64 / arm64
// shareSince：「分享统计数据」从哪天开始开着（关了又打开过才有，app/byok/vault.mjs 记的）；
// 不传就读跟 sync.json 同在 data\ 下的那份设置文件 settings.json
// internal：internal() 为 true 说明这台是内部机器（团队自己的开发/测试机），请求里带上这个标记，
// 服务器那边分开算；不是内部的一律不带这个键
export function createDailySync({ file, version, checkUpdates, shareStats, shareSince = () => shareSinceIn(join(dirname(file), 'settings.json')), records = () => [], device = () => ({}), abilities = () => null, counts = null, os = () => null, internal = () => false, base = SIDEPASS_BASE_URL, fetchImpl = fetch, now = () => Date.now() }) {
  const read = () => { try { const v = JSON.parse(readFileSync(file, 'utf8')); return v && typeof v === 'object' ? v : {} } catch { return {} } }
  const write = (patch) => {
    const next = { ...read(), ...patch }
    try { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`) } catch { /* 写不进去下次再说 */ }
    return next
  }
  // 「关于」页要看的：这台是哪一版、服务器说现在哪一版、比这台新吗、必须更新吗、上次什么时候问的
  function view(state = read()) {
    const latest = state.latest && typeof state.latest.version === 'string' ? state.latest : null
    return {
      version, auto: checkUpdates() === true, latest, lastAt: state.lastAt || null, failed: state.failed === true,
      newer: Boolean(latest && cmpVersion(latest.version, version) > 0),
      must: Boolean(latest?.minVersion && cmpVersion(version, latest.minVersion) < 0),
    }
  }
  // force：不管离上次多久都发（「检查更新」、刚打开分享统计）；wantLatest：这次要不要记服务器说的新版本（只发统计的不记）
  async function run({ force = false, wantLatest = force } = {}) {
    const state = read()
    const auto = checkUpdates() === true
    const share = shareStats() === true
    if (!force && !auto && !share) return { ...view(state), sent: false }
    if (!force && state.nextAt && now() < state.nextAt) return { ...view(state), sent: false }
    const policy = effectivePolicy(state.policy)
    const body = { version }
    // 内部机器标一下：服务器那边把内部设备和真实用户分开算
    let isInternalNow = false
    try { isInternalNow = internal() === true } catch { isInternalNow = false }
    if (isInternalNow) body.internal = true
    let firstRun = null
    // 分享统计：用户打开了、策略也没关才发；线路和模型、技能个数、0.4.2 加的五类各自照策略
    if (share && policy.shareDays) {
      // 关了又打开过的：只发打开那天及以后的（没有这条记录的照旧发最近 7 天）
      let since = ''
      try { since = String(shareSince() || '') } catch { since = '' }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(since)) since = ''
      let days = dailyStats(records(), { now: now(), since })
      if (!policy.shareRoutes) days = days.map(({ routes, ...one }) => { void routes; return one })
      let snap = null
      try { snap = counts?.snapshot({ since }) || null } catch { snap = null }
      const extra = {}
      const picked = pickCounts(snap?.counts, policy)
      if (picked.length) extra.counts = picked
      if (policy.shareOs) { try { const o = os(); if (o) extra.os = o } catch { /* 拿不到就不带 */ } }
      if (policy.shareFirstRun && snap?.firstRun) firstRun = extra.firstRun = snap.firstRun
      if (days.length || Object.keys(extra).length) {
        body.deviceId = device()?.id
        if (days.length) body.days = days
        Object.assign(body, extra)
      }
      let env = null
      try { env = body.deviceId && policy.shareEnv ? abilities() : null } catch { env = null }
      if (env) body.env = env
    }
    try {
      const res = await fetchImpl(`${base}/account/hello`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const back = await res.json()
      // 首次运行走完了、这次也报上去了：以后不再带
      if (firstRun) { try { counts?.sent(firstRun) } catch { /* 下次再报一遍也行 */ } }
      // 只发统计（自动检查关着）时不记新版本：不打扰
      const latest = auto || wantLatest ? back?.latest || null : state.latest || null
      // 新的传输策略记下来，下次照着发；隔多久再同步也照它（不会比 20 小时更勤）
      const nextPolicy = back?.policy && typeof back.policy === 'object' ? back.policy : state.policy || null
      const gap = Math.max(SYNC_GAP_MS, effectivePolicy(nextPolicy).syncHours * 3600_000)
      // fresh：这一回的「现在这一版」是刚从服务器拿回来的（不是 sync.json 里存的）。自动更新只认它——
      // sync.json 是本地文件，谁都能改（12-17 x21 P0：改了它再配一个假安装包，「关于」里就出「安装更新」）
      return { ...view(write({ lastAt: now(), nextAt: now() + gap, latest, failed: false, policy: nextPolicy })), sent: true, fresh: Boolean(auto || wantLatest) }
    } catch {
      // 连不上：一小时以后再试；手动点的说一声「没问到」
      return { ...view(write({ nextAt: now() + RETRY_MS, failed: force ? true : state.failed === true })), sent: false }
    }
  }
  // 要不要弹系统通知：同一个新版本只弹一次；必须更新的每次启动都弹
  function shouldNotify(v, { startup = false } = {}) {
    if (!v.auto || !v.newer) return false
    if (v.must) return startup
    if (read().notified === v.latest.version) return false
    write({ notified: v.latest.version })
    return true
  }
  // 现在照的传输策略（设置窗问额度时看「两次至少隔几分钟」）
  const policy = () => effectivePolicy(read().policy)
  return { run, view, shouldNotify, policy }
}
