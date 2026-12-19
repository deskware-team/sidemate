// 退出前问一声：还有伙伴在干活时，退出去之前先问用户（框是桌伴自己画的，app/confirm）。
// 纯函数：把「在干的那些」拼成一句问话；没人干活就不问（给 null）。
// 问话框在主进程弹（./quit-guard.mjs 的 before-quit），这里只管说什么。
// 12-15 定稿：「{伙伴名}还在执行任务，是否现在就退出」，不再念它在做的那件事。

import { t } from '../copy/copy.mjs'

// 最多列几个名字
export const ASK_MAX = 3

// 在干的那些：[{ name, text }]。name 空的是桌伴自己（不是自己起的伙伴）；同一个伙伴好几条只念一次
// 给了：{ text, yes, no }；没人干活：null（不用问）
export function quitAsk(busy) {
  const list = (Array.isArray(busy) ? busy : []).filter((one) => one && typeof one === 'object')
  if (!list.length) return null
  const names = [...new Set(list.map((one) => String(one.name || '').trim() || t('sidemate')))].slice(0, ASK_MAX)
  return { text: t('quit.ask', { name: names.join('、') }), yes: t('quit.yes'), no: t('quit.no') }
}
