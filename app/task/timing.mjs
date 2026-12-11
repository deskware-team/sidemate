// 跑了多久：一段毫秒 → 「14 秒」「1 分 34 秒」。小岛悬停那行用。
// 纯函数，主进程和页面都能用。字在 app/copy/status.mjs（elapsed）。
// （0.5 起状态行静下来只说「思考中」，不再两句轮换，原来的 quietLabel 删了）

import { t } from '../copy/copy.mjs'

export function elapsedText(ms) {
  const sec = Math.max(0, Math.round((Number(ms) || 0) / 1000))
  const min = Math.floor(sec / 60)
  const rest = sec % 60
  return min ? t('elapsed.min', { min, sec: rest }) : t('elapsed', { sec: rest })
}
