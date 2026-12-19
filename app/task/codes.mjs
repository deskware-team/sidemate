// 错误码（Si）：这一轮停下来时，界面上只有停工那句（服务商的人话原话接在后面那截灰字里），码不进界面；
// 日志里另写一行：Si 码 + HTTP 状态码 + 原文全文（不写密钥）。
// 码表、停工那句都在 app/copy/errors.mjs；这里只管「哪种停工是哪个码、说哪一句」。
// 拼那一行、截 80 个字只写在 app/copy/line.mjs（唯一一份），这里引它。
// 页面（任务窗）也引这个文件：不引 node:。
//
// 模型请求的报错不一样：那一类的码是 dsh 给的（RATE_LIMIT 这种）加上 HTTP 状态，也只进日志和诊断。
// 桌伴自己的报错照旧用 Si 码。

import { entry, has, t } from '../copy/copy.mjs'
import { errorLineText } from '../copy/line.mjs'
import { maskSecrets } from '../dsh/secrets.mjs'

// 模型服务回的 HTTP 状态码：码表里有的直接当 Si 码；码表里没有的（比如 418）也照样当 Si + 那个码（只进日志）
const HTTP = /\b([45]\d{2})\b/

export function isCode(code) {
  return typeof code === 'string' && /^Si\d{3}$/.test(code) && has(`codes.${code}`)
}

// dsh 的失败码（RATE_LIMIT 这种）：dsh-llm 的 LLM_FAILURE_CODES。
// 一张表管两件事：停下那句（stop，app/copy/errors.mjs 的 stops）和错的种类（reason）。
// 等待行、停下那句、横幅上的按钮都照这一张表来，别处不另写。
// reason 决定等待行说哪一句、横幅给哪些按钮；stop 决定停工那句。
const DSH_CODES = {
  RATE_LIMIT: { stop: 'busy', reason: 'busy' },
  // 服务自己出错（5xx）：跟连不上一样说「模型服务暂不可用」（12-15 审：用户分不清，处理办法也一样）
  SERVER: { stop: 'broken', reason: 'server' },
  TIMEOUT: { stop: 'timeout', reason: 'noreply' },
  TRANSPORT: { stop: 'broken', reason: 'network' },
  // 模型回了个空的：跟服务出错一样
  EMPTY_RESPONSE: { stop: 'broken', reason: 'server' },
  MALFORMED_RESPONSE: { stop: 'invalid', reason: 'badreply' },
  STREAM_CLOSED: { stop: 'invalid', reason: 'badreply' },
  INVALID_RESPONSE: { stop: 'invalid', reason: 'badreply' },
  MISSING_CREDENTIAL: { stop: 'noKey', reason: 'key' },
  AUTH: { stop: 'keyBroken', reason: 'key' },
  INVALID_CREDENTIAL: { stop: 'keyBroken', reason: 'key' },
  QUOTA: { stop: 'balance', reason: 'quota' },
  // 上下文超了：这句话再发一遍也一样，不给重试（reason 'tooLong'）
  CONTEXT_WINDOW_EXCEEDED: { stop: 'fail', reason: 'tooLong' },
  INVALID_REQUEST: { stop: 'fail', reason: 'other' },
}

// 等待行用的四种错（app/task/wait.mjs 照这四种出等待行）
const WAIT_KINDS = new Set(['busy', 'server', 'noreply', 'network'])

// dsh 的失败码 → 停下那句 + 错的种类。
export function dshOutcome(dshCode) {
  const one = DSH_CODES[String(dshCode || '').trim()]
  return one ? { ...one } : { stop: 'fail', reason: 'other' }
}

// dsh 的失败码 → 等待行用的种类（重试播报插件生成时填进去，别处不另写）
export function dshWaitKinds() {
  const out = {}
  for (const [code, one] of Object.entries(DSH_CODES)) {
    if (WAIT_KINDS.has(one.reason)) out[code] = one.reason
  }
  return out
}

// dsh 的码长这样：RATE_LIMIT（可以带 HTTP 状态：RATE_LIMIT 429）
const DSH_CODE = /^([A-Z][A-Z0-9_]*)(?:\s(\d{3}))?$/

// dsh 的码跟 HTTP 状态拼起来的样子：RATE_LIMIT 429（没有状态就只有码）
export function dshCodeText(dshCode, status) {
  const code = String(dshCode || '').trim()
  if (!code) return ''
  const http = Number(status) || 0
  return http ? `${code} ${http}` : code
}

// 显示用的码拆回 dsh 的码和状态：不是 dsh 的码就 null
export function parseDshCode(code) {
  const hit = DSH_CODE.exec(String(code || '').trim())
  if (!hit) return null
  return { code: hit[1], status: Number(hit[2]) || 0 }
}

// dsh 的码 → 停下那句用哪一条（app/copy/errors.mjs 的 stops）
export function stopKeyForDsh(dshCode) {
  return dshOutcome(dshCode).stop
}

// dsh 的码 → 桌伴这边的哪种错（等重试、说哪一句、横幅给哪些按钮）
export function reasonForDsh(dshCode) {
  return dshOutcome(dshCode).reason
}

// 原文里说了上下文/长度超了：这句话必然失败，重发也没用（dsh 的码有时只给 INVALID_REQUEST）
// 「tokens exceeds max 32768」那种也算：服务只说了超了多少、没说是哪一句太长
const TOO_LONG = /context[ _-]?length|context window|maximum context|too many tokens|context_length_exceeded|prompt (?:is |was )?too long|input too long|message too long|request too large|payload too large|tokens? exceeds max|exceeds max(?:imum)? tokens/i

// 原文里说的是不是「这一句太长了」
export function looksTooLong(raw = '') {
  return TOO_LONG.test(String(raw || ''))
}

// 原文里说的不是「请求有问题」，而是「这张图不行」：太大、认不出格式、打不开。
// 图和毛病得挨着说：'invalid request: image parameter missing' 不算图不行。
const IMG_WORD = /image|图片|图像|截图|图/i
const IMG_WHY = /too large|too big|exceed|oversiz|分辨率|像素|太大|过大|could not process|cannot process|can't process|failed to (?:process|decode|read|open)|unable to (?:process|decode|read|open)|invalid image|malformed|unsupported|not a valid image|corrupt|broken image|unreadable|decode error|invalid data|打不开|解码失败|解码不了|损坏|格式不支持|格式不对/i
const BAD_IMAGE = new RegExp(`(?:${IMG_WORD.source})[^\\n]{0,40}(?:${IMG_WHY.source})|(?:${IMG_WHY.source})[^\\n]{0,40}(?:${IMG_WORD.source})`, 'i')

// 原文里说的是不是「有一张图不行」（认出来了不单说，会话那头开新会话悄悄重来一次，让模型自己读图，./session.mjs）
export function looksBadImage(raw = '') {
  const text = String(raw || '')
  if (!IMG_WORD.test(text)) return false
  // 服务说 413（太大）又提到图：就是这张图太大
  if (httpOf(text) === 413) return true
  return BAD_IMAGE.test(text)
}

// 一次出错 → 桌伴这边的哪种错。dsh 给了码照码分；码只说「请求有问题」但原文里说了上下文超了，
// 归成 tooLong（这一句太长，重发没用，不给重试按钮）
export function reasonForError(event = {}) {
  const reason = String(event?.reason || '')
  if (reason === 'tooLong') return 'tooLong'
  const raw = String(event?.raw || '')
  const detail = String(event?.detail || '')
  // 图不行：服务说「malformed image」这类话时不看 dsh 给的码（它只说「服务出错」），
  // 一律当图的问题，横幅才说得出「这张图打不开」
  if (looksBadImage(`${raw} ${detail}`)) return 'badImage'
  // 服务回 413：这一句太大，再发一遍也一样
  if (reason === 'other' && httpOf(raw) === 413) return 'tooLong'
  if (reason === 'other' && looksTooLong(`${raw} ${detail}`)) return 'tooLong'
  return reason
}

// dsh 给的失败：只信它写的 status（重试插件照 dsh 的失败算出来的：dsh 明写的，
// 没有就看原文开头那个 HTTP 状态）。没有就是 0。
// 原文中间的端口（connect ECONNREFUSED 1.2.3.4:443）不当 HTTP 状态。
export function statusOf(failure, detail = '') {
  if (failure) return Number(failure?.status) || 0
  return httpOf(detail)
}

// 报错原文里的 HTTP 状态码；没有就 0
export function httpOf(raw) {
  const hit = HTTP.exec(String(raw ?? ''))
  return hit ? Number(hit[1]) : 0
}

// 码表里有这个 HTTP 码就用它；没有的也照样显示成 Si + 那个码（418 这样）
const byHttp = (raw) => {
  const http = httpOf(raw)
  if (!http) return ''
  return `Si${http}`
}

// 停工的 reason → Si 码。raw 是报错原文：模型服务回的 HTTP 码在码表里就直接用它。
// 这里不拿英文原文猜错的种类：模型请求的错照 dsh 给的码（见上面的 dshCodeText），
// 这里的原文只用来取 HTTP 状态码。busy / noreply 这几种是没带 dsh 码时的兜底。
export function codeFor(reason, raw = '') {
  const key = String(reason ?? '').trim()
  const text = String(raw ?? '')
  if (key === 'key') {
    // 没有原文是桌伴自己查出来没配密钥；没有 HTTP 码的（那边说没有凭据）也是没配
    if (!text.trim() || !httpOf(text)) return 'Si101'
    return httpOf(text) === 403 ? 'Si403' : 'Si401'
  }
  if (key === 'quota') return 'Si402'
  if (key === 'busy') {
    const http = httpOf(text)
    if (http >= 500) return byHttp(text)
    return 'Si429'
  }
  if (key === 'noreply') return httpOf(text) === 408 ? 'Si408' : 'Si303'
  // 服务自己出错：码就是它回的 HTTP 码（503 就是 Si503）；没回 HTTP 码就当 500
  if (key === 'server') return byHttp(text) || 'Si500'
  // 图不行：算请求太大（服务回了状态码就照它的，没有就当 413）
  if (key === 'badImage' || (key === 'other' && looksBadImage(text))) return byHttp(text) || 'Si413'
  if (key === 'other') return byHttp(text) || 'Si901'
  const fixed = {
    missing: 'Si103',
    model: 'Si103',
    crash: 'Si301',
    toolcall: 'Si302',
    badreply: 'Si305',
    network: 'Si601',
    // 这一句太长：算请求太大
    tooLong: 'Si413',
  }
  return fixed[key] || ''
}

// 这一次停工的码：事件里自带 Si 码就用它；模型请求的错用 dsh 的码（RATE_LIMIT 429）；
// 别的照 reason 和原文算
export function codeOf(event = {}) {
  if (isCode(event?.code)) return event.code
  const dsh = dshCodeText(event?.dshCode, event?.status)
  if (dsh) return dsh
  return codeFor(event?.reason, event?.raw)
}

// 桌伴通行证的服务器回的错的种类（sidemate-server 的 gateway.mjs / account.mjs）→ 停工那句（12-15 定）：
// 码不对、停用、过期说「体验码无效」；额度用完说「已达到使用限额」；没权益、电脑被解绑、绑满、账号受限说「用户受限」
const PASS_TYPES = {
  invalid_code: 'passInvalid',
  code_disabled: 'passInvalid',
  code_expired: 'passInvalid',
  code_bound: 'passInvalid',
  quota_exhausted: 'passLimit',
  no_entitlement: 'passBlocked',
  device_removed: 'passBlocked',
  device_limit: 'passBlocked',
  account_banned: 'passBlocked',
  account_disabled: 'passBlocked',
}

// 服务器回的 JSON 里错的种类（{"error":{"type":"code_disabled",...}}，前面可能带着 HTTP 状态）
function errorType(raw = '') {
  const text = String(raw || '')
  const at = text.indexOf('{')
  if (at < 0) return ''
  try {
    const body = JSON.parse(text.slice(at))
    return String(body?.error?.type || body?.type || '')
  } catch {
    return ''
  }
}

// 通行证线路的钥匙类错（401 / 403）：照服务器回的种类挑那一句；认不出种类的，401 当码不对、403 当受限
export function passStop(event = {}) {
  if (String(event?.route || '') !== 'sidepass') return ''
  const reason = reasonForError(event)
  if (reason !== 'key' && reason !== 'quota') return ''
  const hit = PASS_TYPES[errorType(event?.raw)]
  if (hit) return hit
  const http = Number(event?.status) || httpOf(event?.raw || '')
  return http === 403 ? 'passBlocked' : 'passInvalid'
}

// 横幅上接不接服务商的原话（12-15 定）：只接 DeepSeek 的（官方线路、桌伴通行证走的也是 DeepSeek），
// 别家（自定义线路）只有那一句固定的话；钥匙、通行证、余额这几种有专门的一句，原话也不接
const OWN_WORDS = new Set(['keyBroken', 'noKey', 'noKeyAny', 'passInvalid', 'passLimit', 'passBlocked', 'balance'])
export function shownRaw(event = {}, key = stopKey(codeOf(event), event)) {
  const route = String(event?.route || '')
  if (route !== 'deepseek' && route !== 'sidepass') return ''
  if (OWN_WORDS.has(key)) return ''
  return String(event?.raw || '')
}

// 停工那句用哪一条（errors.mjs 的 stops）：事件点名了就用点名的，别的照码表的默认
export function stopKey(code, event = {}) {
  if (typeof event?.stop === 'string' && has(`stops.${event.stop}`)) return event.stop
  // 通行证线路的钥匙、额度类错：照服务器回的种类说（体验码无效 / 已达到使用限额 / 用户受限）
  const pass = passStop(event)
  if (pass) return pass
  // 图太大或者打不开、这一句太长：12-15 起不单说（会话那头开新会话悄悄重来一次，交给模型；重来还不行才说「模型请求失败」）
  if (reasonForError(event) === 'badImage' || reasonForError(event) === 'tooLong') return 'fail'
  // 连不上（断网、代理、解析不了、连接被拒）：哪条线路都说「模型服务暂不可用」，不照线路猜原因
  //（12-15 断网实测：通行证线路断网被说成「通行证已退出」。通行证真退出了是开工前查出来的，见 ./pass-out.mjs）。
  // 自定义线路横幅上多给一个「去设置」（./state.mjs），地址填错了能去改
  if (reasonForError(event) === 'network') return 'broken'
  // 自定义线路回了 404：服务那边说没这个地址，说地址
  if (String(event?.route || '') === 'custom' && httpOf(event?.raw || '') === 404) return 'modelAddr'
  if (isCode(code)) return entry(`codes.${code}`).stop || 'other'
  // 模型请求的错：照 dsh 的码挑停下那句
  const dsh = parseDshCode(code)
  if (dsh) return stopKeyForDsh(dsh.code)
  // 码表里没有的 HTTP 码（比如 418）：码照样记进日志，停下那句说「模型请求失败」，不落 Si901
  if (/^Si\d{3}$/.test(String(code || ''))) return 'fail'
  return 'other'
}

// 停工那句：变量从事件里带（name 是文件名，vars 里是 vendor、minutes、list 这些）。
// 没配密钥又不知道是哪一家（vendor）时，说不带厂商名的那句
export function stopText(event = {}, code = codeOf(event)) {
  const vars = { ...(event?.vars || {}) }
  if (typeof event?.name === 'string' && event.name) vars.name = event.name
  if (!vars.vendor && typeof event?.vendor === 'string' && event.vendor) vars.vendor = event.vendor
  const key = stopKey(code, event)
  const text = t(`stops.${key === 'noKey' && !vars.vendor ? 'noKeyAny' : key}`, vars)
  // 该填的没给（比如被占着的文件名没拿到）：别把 {name} 露出去，说没归上类的那句。
  // 12-15 起不再接「（这一轮用的是 X）」：横幅只说出了什么事，服务商的原话接在后面就够了
  return /\{[A-Za-z][A-Za-z0-9]*\}/.test(text) ? t('stops.other') : text
}

// 界面上显示的报错那一行：照码表查停下那句；服务商回的人话原话接在后面（码不进这一行）。
// 停下那句可以自己给（比如装能力失败时要说清出了什么问题）；不给就照码表里的。
export function errorText(code, raw = '', stop = '') {
  if (!code) return ''
  const say = String(stop || stopText({}, code)).trim()
  if (!say) return ''
  return errorLineText(say, code, raw)
}

// 日志里的细节：密钥这类东西不写进去，日志是给人查的，不能带密钥出去
// 打码的规则只有一份（app/dsh/secrets.mjs）
export function scrub(text, limit = 400) {
  return maskSecrets(text).replace(/\s+/g, ' ').trim().slice(0, limit)
}

// 攒一行日志：{ code, step, detail }，再带上 HTTP 状态码、原文全文这些
export function codeLine(code, step, detail, extra = {}) {
  const one = { code: String(code || ''), step: String(step || ''), detail: scrub(detail) }
  for (const [key, value] of Object.entries(extra || {})) {
    if (value === undefined || value === null || value === '' || value === 0) continue
    one[key] = typeof value === 'string' ? scrub(value, key === 'raw' ? 4000 : 200) : value
  }
  return one
}

// 一次停工该写的那一行日志：没有码就写不了（这行不记）
export function errorCodeLine(event = {}) {
  const code = codeOf(event)
  if (!code) return null
  const raw = String(event.raw ?? '')
  const dsh = parseDshCode(code)
  // dsh 的码：HTTP 状态只认它给的那个（没有就没有），不从原文里找
  const extra = { exitCode: event.exitCode, http: dsh ? dsh.status : httpOf(raw), raw }
  return { event: 'error-code', ...codeLine(code, event.step || event.reason, event.detail || raw || event.reason || '', extra) }
}
