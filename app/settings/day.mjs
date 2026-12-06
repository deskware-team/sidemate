// 日期的统一写法：今年的写「12 月 3 日」，不是今年的带上年「2027 年 1 月 2 日」。
// 设置窗、首次运行、用量页都走这一个函数，别处要写日期也引它（字在 app/copy/ui-windows.mjs 的 date）。
// 只引文案表：页面和主进程都能用。
import { t } from '../copy/copy.mjs'

const BJ = 8 * 3600 * 1000

// bj：按北京时间算（服务器给的到期日这类，桌伴那头按北京时间定的日子）；不给就按这台电脑的时区
function partsOf(ms, bj) {
  const d = new Date(bj ? ms + BJ : ms)
  return bj
    ? { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() }
    : { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate() }
}

// at：毫秒。认不出的时间回空串（宁可不写，不写错的）
export function dayText(at, { now = Date.now(), bj = false } = {}) {
  const ms = Number(at)
  if (!Number.isFinite(ms) || ms <= 0) return ''
  const day = partsOf(ms, bj)
  return t(day.year === partsOf(now, bj).year ? 'date.md' : 'date.ymd', day)
}
