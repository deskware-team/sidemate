// 错误码那一行：前一句 · Si 码 错误，原文
//
// 这一份是唯一的：截 80 个字、拼那一行、灰字那截，都只在这里写。
// 主进程和页面都能引（不引 node: 也不引 electron）。
//
// 原文还是原话、不猜厂商的错因，但第一眼只摆人话（humanRaw）：服务商说的是中文就照摆；
// 英文技术原文和 request_id 留在 raw 里，进日志、诊断和设置里那个能展开的「详情」。
//
// 前一句从哪儿来：桌伴那边的话在 errors.mjs 的 stops 里；设置这边自己的说法放在
// ui-settings.mjs（键名就是那边的键）。新加的码在 errors.mjs 里自带一句停下来的话。

import { entry, t } from './copy.mjs'

// 原文最多 80 个字（按字算，不切坏）
export const RAW_MAX = 80

// 两种码：桌伴自己的 Si 码（Si429）和模型请求的 dsh 码（RATE_LIMIT 429）。
// 显示的样子不一样：Si 码那行中间有「错误」两个字，dsh 码那行没有。
const SI_CODE = /^Si\d{3}$/

// 服务商回的是一整段 JSON（{"error":{"message":"…"}} 这种）：只取里面那句话，壳子对用户没用。
// 不是 JSON、或者认不出那句话的，原样不动
function messageOf(text) {
  if (!text.startsWith('{')) return text
  let body
  try { body = JSON.parse(text) } catch { return text }
  const said = [body?.error?.message, body?.message, typeof body?.error === 'string' ? body.error : '', body?.msg]
    .find((one) => typeof one === 'string' && one.trim())
  return said ? said.trim() : text
}

// 原文：一行，截到 80 个字（按字算，不切坏）；截了的末尾补一个「…」，看得出后面还有
export function rawText(raw) {
  const one = messageOf(String(raw ?? '').replace(/\s+/g, ' ').trim())
  const chars = Array.from(one)
  return chars.length > RAW_MAX ? `${chars.slice(0, RAW_MAX).join('')}…` : one
}

// 原文里第一眼能摆的那截：带汉字的（「该模型当前访问量过大」「本周额度用完了」）照摆，request_id 去掉；
// 纯英文的技术原文回空串（原文本身调用方照旧留着）
const HAN = /[\u3400-\u4dbf\u4e00-\u9fff]/
const REQUEST_ID = /\s*[(（]?\s*request[_ ]?id\s*[:：=]\s*[\w-]+…?\s*[)）]?/gi
export function humanRaw(raw) {
  const one = rawText(String(raw ?? '').replace(REQUEST_ID, ' '))
  return HAN.test(one) ? one : ''
}

// 前一句的键：给了就用给的（设置这边的说法），没给就用这个码在 errors.mjs 里那一句
export function stopKeyOf(code, own) {
  if (own) return own
  const one = entry(`codes.${code}`)
  return `stops.${one.stop}`
}

// 整行：前一句 · Si 码 错误，原文。没有原文（桌伴自己查出来的错）只到「错误」
export function errorLine(stopKey, code, raw = '', vars = {}) {
  const stop = t(stopKey, vars)
  return errorLineText(stop, code, raw)
}

// 跟前一句一样，只是前一句已经拼好了（比如带上了网址），不再去查表
export function errorLineText(stop, code, raw = '') {
  const one = rawText(raw)
  // 模型请求的错：dsh 的码（码 + HTTP 状态），不是 Si 码
  if (!SI_CODE.test(String(code ?? ''))) {
    return t(one ? 'dshLine' : 'dshLineShort', { stop: String(stop ?? ''), code, raw: one })
  }
  return t(one ? 'line.text' : 'line.short', { stop: String(stop ?? ''), code, raw: one })
}

// 停工那句后面那截灰字（任务窗横幅）：「· Si429 错误」；原文是人话（带汉字）才接在后面。
// 模型请求的错是 dsh 的码：「· RATE_LIMIT 429」。英文原文留在横幅数据的 raw 里，不摆出来。
// 跟停工那句之间的空白由页面的样式给
export function codeTail(code, raw = '') {
  if (!code) return ''
  const one = humanRaw(raw)
  if (!SI_CODE.test(String(code ?? ''))) {
    return t(one ? 'dshLine' : 'dshLineShort', { stop: '', code, raw: one }).trimStart()
  }
  return t(one ? 'line.text' : 'line.short', { stop: '', code, raw: one }).trimStart()
}
