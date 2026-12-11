// 每天的次数（在合规范围内收集）：任务结果、功能用了多少、稳定性，外加首次运行走到哪一步。
// 只有次数，没有内容：键是固定的几个名字（下面 KEYS），值是个数。存在 data\counts.json，留最近 8 天（北京时间分天）。
// 打开了「分享统计数据」的，每天同步时跟用量一起发（app/main/daily-sync.mjs），发什么写在隐私声明第四条。
// 纯 Node、不碰 electron：主进程起来时 bindCounts(文件) 一次，各处 count('feature.doc') 记一下；没绑就什么都不记。

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

const KEEP_DAYS = 8
const ROUTES = ['sidepass', 'deepseek', 'custom', 'unknown']
const OUTCOMES = ['done', 'error', 'refused', 'stopped']
// 出错分这几类：网络、密钥不对（401/403）、限流（429）、模型服务出错（5xx）、超时、其他
export const ERROR_KINDS = ['net', 'key', 'rate', 'server', 'timeout', 'other']
// 功能：做出的 Word / 表格 / PPT / 图，新闻生成几次、成了几次，拖进来几次文件，调了几次技能、外部工具。
// 0.5 起：用了浏览器的轮数、要用户登录、人接管浏览器、例行跑了一次、bot 给别的 bot 发了一封信、点了下一步按钮、
// 建了一个 bot。原来还有照哪个现成的建（preset.<key>），「＋」里的现成伙伴 12-10 去掉了，不再记也不再发
export const FEATURES = ['doc', 'sheet', 'slides', 'chart', 'news', 'newsOk', 'drop', 'skill', 'mcp',
  'browser', 'login', 'takeover', 'routine', 'mail', 'next', 'botNew']
// 稳定性：任务窗崩溃重开几次、程序卡住几次
export const STABILITY = ['crash', 'hang']

// 认的键（别的一律不记、不发）：result.<线路>.<结果>、result.<线路>.error.<哪类>、feature.<哪样>、stable.<哪样>
export const KEYS = new Set([
  ...ROUTES.flatMap((r) => [...OUTCOMES.map((o) => `result.${r}.${o}`), ...ERROR_KINDS.map((k) => `result.${r}.error.${k}`)]),
  ...FEATURES.map((f) => `feature.${f}`),
  ...STABILITY.map((s) => `stable.${s}`),
])

// 首次运行：选了哪条线路、走到哪一步（opened 打开了 · model 模型配好了 · done 点了「开始用」）
const FIRST_ROUTES = new Set(['deepseek', 'sidepass', 'custom', 'none'])
const FIRST_STEPS = ['opened', 'model', 'done']

// 北京时间的哪一天（YYYY-MM-DD）：用量、次数按天分桶，「从哪天开始分享」（app/byok/vault.mjs）都照它
export const dayOf = (at) => new Date(at + 8 * 3600 * 1000).toISOString().slice(0, 10)

// 一轮的出错 → 哪一类。先看 HTTP 状态码（模型服务回的码最准），没有状态码、或不在表里才照 reason 分
// （reason 是任务窗那套：app/task/codes.mjs 的 dshOutcome、session 的 fail）
// 只出这六类：net|key|rate|server|timeout|other
export function errorKind(reason, status = 0) {
  const code = Number(status) || 0
  if (code === 401 || code === 403) return 'key'
  if (code === 429) return 'rate'
  if (code === 408) return 'timeout'
  if (code >= 500 && code <= 599) return 'server'
  // pass：通行证退出了、默认那条没密钥（app/task/pass-out.mjs），跟密钥一类
  return { network: 'net', key: 'key', pass: 'key', busy: 'rate', server: 'server', noreply: 'timeout' }[String(reason || '')] || 'other'
}

// 输出文件 → 算哪一样功能（只看扩展名）
export function featureOfFile(path) {
  const ext = String(path || '').toLowerCase().split('.').pop()
  if (['docx', 'doc'].includes(ext)) return 'doc'
  if (['xlsx', 'xls', 'csv'].includes(ext)) return 'sheet'
  if (['pptx', 'ppt'].includes(ext)) return 'slides'
  if (['png', 'jpg', 'jpeg', 'svg'].includes(ext)) return 'chart'
  return ''
}

export function createCounts({ file, now = () => Date.now() }) {
  const read = () => {
    try {
      const v = JSON.parse(readFileSync(file, 'utf8'))
      return { days: v?.days && typeof v.days === 'object' ? v.days : {}, firstRun: v?.firstRun && typeof v.firstRun === 'object' ? v.firstRun : null }
    } catch {
      return { days: {}, firstRun: null }
    }
  }
  const write = (state) => {
    try { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, `${JSON.stringify(state)}\n`) } catch { /* 写不进去就丢这一次，不能误事 */ }
  }
  // 太早的天丢掉
  const trim = (days) => {
    const oldest = dayOf(now() - (KEEP_DAYS - 1) * 86_400_000)
    for (const d of Object.keys(days)) if (d < oldest) delete days[d]
    return days
  }
  return {
    // 记一次（键不认就不记）
    count(key, n = 1) {
      if (!KEYS.has(key) || !Number.isInteger(n) || n <= 0) return false
      const state = read()
      const day = dayOf(now())
      const one = state.days[day] && typeof state.days[day] === 'object' ? state.days[day] : {}
      one[key] = (Number.isInteger(one[key]) ? one[key] : 0) + n
      state.days[day] = one
      trim(state.days)
      write(state)
      return true
    },
    // 首次运行走到哪了：只往前走（done 以后不再变）；route 选了才换
    firstRun(step, route = '') {
      if (!FIRST_STEPS.includes(step)) return
      const state = read()
      const cur = state.firstRun || { route: 'none', step: 'opened', sent: false }
      if (cur.step === 'done') return
      const next = { ...cur, sent: false }
      if (FIRST_STEPS.indexOf(step) > FIRST_STEPS.indexOf(cur.step)) next.step = step
      if (FIRST_ROUTES.has(route) && route !== 'none') next.route = route
      state.firstRun = next
      write(state)
    },
    // 每天同步要带的：最近 7 天每天的次数（只有认的键），首次运行（走完并且报过了就不再带）。
    // since：「分享统计数据」关了又打开的，从打开那天（北京时间）起才带，关着那些天的不补发；没有就照 7 天
    snapshot({ since = '' } = {}) {
      const state = read()
      const oldest = dayOf(now() - 6 * 86_400_000)
      const counts = Object.entries(state.days)
        .filter(([day, n]) => day >= oldest && day >= since && n && typeof n === 'object')
        .map(([day, n]) => ({ day, n: Object.fromEntries(Object.entries(n).filter(([k, v]) => KEYS.has(k) && Number.isInteger(v) && v > 0)) }))
        .filter((one) => Object.keys(one.n).length)
        .sort((a, b) => (a.day < b.day ? -1 : 1))
      const f = state.firstRun
      const firstRun = f && !(f.step === 'done' && f.sent) ? { route: FIRST_ROUTES.has(f.route) ? f.route : 'none', step: FIRST_STEPS.includes(f.step) ? f.step : 'opened' } : null
      return { counts, firstRun }
    },
    // 服务器收下了：走完的首次运行记成报过了，以后不再带
    sent(firstRun) {
      if (!firstRun || firstRun.step !== 'done') return
      const state = read()
      if (state.firstRun?.step === 'done') { state.firstRun.sent = true; write(state) }
    },
  }
}

let bound = null
// 主进程起来时绑一次（data\counts.json）；传空等于解绑（测试收尾用）
export function bindCounts(file) {
  bound = file ? createCounts({ file }) : null
  return bound
}
// 各处记一次：没绑就不记
export function count(key, n = 1) {
  try { return bound ? bound.count(key, n) : false } catch { return false }
}
export function noteFirstRun(step, route = '') {
  try { bound?.firstRun(step, route) } catch { /* 记不上不误事 */ }
}
