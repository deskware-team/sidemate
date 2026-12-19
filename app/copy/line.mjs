// 报错那一行：只说人话（出了什么事），码不进界面——码只留在日志、统计和诊断里。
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

// 服务商回的是一整段 JSON（{"error":{"message":"…"}} 这种）：只取里面那句话，壳子对用户没用。
// 前面常带着 HTTP 状态（403 {"type":"error","error":{…}}，dsh 就是这么拼的）：从第一个 { 起认。
// 不是 JSON、或者认不出那句话的，原样不动
function messageOf(text) {
  const at = text.indexOf('{')
  if (at < 0 || !/^(?:\d{3}\s*)?$/.test(text.slice(0, at).trim())) return text
  let body
  try { body = JSON.parse(text.slice(at)) } catch { return text }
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

// 整行：停工那句；服务商回的是人话（带汉字的原话）时接在后面。码不进这一行（只进日志）
export function errorLine(stopKey, code, raw = '', vars = {}) {
  const stop = t(stopKey, vars)
  return errorLineText(stop, code, raw)
}

// 跟前一句一样，只是前一句已经拼好了（比如带上了网址），不再去查表。
// code 参数没用了：留着是让调用处少改（码只进日志，这一行不带）
export function errorLineText(stop, code, raw = '') {
  const one = humanRaw(raw)
  if (!one) return String(stop ?? '')
  return t('line', { stop: String(stop ?? ''), raw: one })
}

// 停工那句后面那截灰字（任务窗横幅）：只回人话原文（带汉字的服务商原话），没有就空串。
// 英文技术原文留在横幅数据的 raw 里，不摆出来；码不进界面。跟停工那句之间的空白由页面的样式给
export function errorTail(raw = '') {
  return humanRaw(raw)
}
