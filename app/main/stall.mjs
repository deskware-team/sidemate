// 主进程卡顿观察的判断：这 5 秒里事件循环最长卡了多久，算哪一种。
// 纯函数、不碰 electron：主进程（app/main/main.mjs 的 startStallWatch）每 5 秒问一次，node --test 直接测。
//
// 电脑睡眠时事件循环的计时不停，醒来那一下会量出一整段睡眠那么长的「卡顿」。
// 所以：睡着（锁屏）的时候不量；醒来以后头 10 秒量到的不算；单次超过 60 秒的也不算（真卡顿到不了这么长，只会是睡眠、挂起）。

// 150ms 以上记进 perf.log
export const SLOW_MS = 150
// 2 秒以上算「程序卡住」一次
export const HANG_MS = 2000
// 超过 60 秒：只会是睡眠、挂起，不算
export const SLEEP_MS = 60_000
// 醒来（解锁）以后这么久里量到的都不算
export const WAKE_QUIET_MS = 10_000

// maxMs：这 5 秒里最长那一下（毫秒）；now：现在；quietUntil：醒来后不算的那段到什么时候；paused：睡着、锁屏中。
// 回 '' 不记 · 'slow' 只记进 perf.log · 'hang' 记进 perf.log 并且算「程序卡住」一次
export function stallKind(maxMs, { now = 0, quietUntil = 0, paused = false } = {}) {
  const ms = Number(maxMs)
  if (paused || now < quietUntil) return ''
  if (!Number.isFinite(ms) || ms < SLOW_MS || ms > SLEEP_MS) return ''
  return ms >= HANG_MS ? 'hang' : 'slow'
}

// 最近一次醒来（解锁）的时间：主进程收到 resume / unlock-screen 时记一下。
// 窗口的 unresponsive 在醒来后也会误报一次，任务窗那边拿 justWoke() 判断这次算不算「程序卡住」
let wokeAt = 0
export function noteWake(now = Date.now()) { wokeAt = now }
// 醒来后 30 秒内（渲染进程从睡眠里缓过来要的时间比主进程长）
export const WAKE_WINDOW_MS = 30_000
export function justWoke(now = Date.now()) { return wokeAt > 0 && now - wokeAt < WAKE_WINDOW_MS }
