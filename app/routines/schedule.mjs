// 到点、错过、补跑的时刻算法：从 0.4 新闻（app/news/schedule.mjs）改成通用的。
// 例行的 days 多了星期数组（0 周日 … 6 周六），算法本身不变。
// 纯函数：时刻都从参数进，不碰文件不带钟，node --test 直接测。

// 迟到的十分钟以内还算数（到点时桌伴开着就跑）；超过就算错过。
export const CATCHUP_MS = 10 * 60 * 1000
// 往回看错过的天数上限。
export const MISSED_MAX_DAYS = 7
// 补跑前先看下一次到点还有多久：不到两小时就不补了（记成错过），免得一天跑两遍。
export const CATCHUP_SKIP_MS = 2 * 60 * 60 * 1000
// lastRuns 里留了将来的时刻（系统时间跳到未来又改回来）：差这么多分钟就当它现在是此刻。
export const FUTURE_TOLERANCE_MS = 5 * 60 * 1000

// 时间点只能是 'HH:MM'，写法不对当没有时间点。
export function parseAt(at) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(at ?? '').trim())
  if (!match) return null
  const hour = Number(match[1])
  const minute = Number(match[2])
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return null
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null
  return { hour, minute }
}

// 这天跑不跑：每天、工作日（周一到周五）、星期几的数组。
export function dayAllowed(days, date) {
  if (Array.isArray(days)) {
    const set = new Set(days.map(Number).filter((one) => Number.isInteger(one)))
    return set.has(date.getDay())
  }
  const kind = String(days ?? '').trim()
  if (kind === 'weekdays') {
    const week = date.getDay()
    return week >= 1 && week <= 5
  }
  return true
}

// 本地时间里 dayOffset 天后的那个时间点。
function occurrence(at, stamp, dayOffset = 0) {
  const date = new Date(stamp)
  date.setHours(at.hour, at.minute, 0, 0)
  if (dayOffset !== 0) date.setDate(date.getDate() + dayOffset)
  return date.getTime()
}

// 最近一个已经过去的应跑时刻：只算允许的日子，从今天往回找，最多找七天。
export function lastAllowedRun(routine, now = Date.now()) {
  const at = parseAt(routine?.at)
  if (!at) return null
  for (let back = 0; back <= MISSED_MAX_DAYS; back += 1) {
    const date = new Date(now)
    date.setDate(date.getDate() - back)
    if (!dayAllowed(routine?.days, date)) continue
    const stamp = occurrence(at, date)
    if (stamp <= now) return stamp
  }
  return null
}

// 最近一个还没到的应跑时刻：最多往前找七天（星期数组再稀也最多隔一周）。
export function nextAllowedRun(routine, now = Date.now()) {
  const at = parseAt(routine?.at)
  if (!at) return null
  for (let ahead = 0; ahead <= 7; ahead += 1) {
    const date = new Date(now)
    if (ahead !== 0) date.setDate(date.getDate() + ahead)
    if (!dayAllowed(routine?.days, date)) continue
    const stamp = occurrence(at, date)
    if (stamp > now) return stamp
  }
  return null
}

// 今天的日期，写成 YYYY-MM-DD。
export function todayString(now = new Date()) {
  const date = now instanceof Date ? now : new Date(now)
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

// 该跑没跑的最近一次：{ dueAt, late, fresh }，没有该跑的是 null。
//   late —— 迟过十分钟：到点的时候桌伴没开着。
//   fresh —— 从没跑过（读回来的老数据；新建的建时就记了那一刻）：只从今天算，不补前几天。
// last 是这条例行上次跑到哪个点了（时刻戳，没跑过是 undefined）。
export function dueOccurrence(routine, last, now = Date.now()) {
  const at = parseAt(routine?.at)
  if (!at) return null
  const today = new Date(now)
  today.setHours(at.hour, at.minute, 0, 0)
  const todayAllowed = dayAllowed(routine?.days, today)
  const lastStamp = Number(last)
  if (Number.isFinite(lastStamp)) {
    // 记号跑到将来去了（系统时间被改回去）：当成此刻，别一直等到那天
    const from = lastStamp > now + FUTURE_TOLERANCE_MS ? now : lastStamp
    // 最近一个已经过去的应跑时刻，只在允许的日子里找。
    const candidate = lastAllowedRun(routine, now)
    if (candidate !== null && candidate > from && candidate <= now) {
      return { dueAt: candidate, late: now - candidate >= CATCHUP_MS, fresh: false }
    }
    return null
  }
  // 从没跑过：只看今天到点没到，早过去了的那次不算错过。
  if (todayAllowed && today.getTime() <= now) {
    return { dueAt: today.getTime(), late: now - today.getTime() >= CATCHUP_MS, fresh: true }
  }
  return null
}
