// 自定义模型接口（OpenAI / Anthropic 格式）的「测一下」：先拉模型列表，再用一个模型发最小请求
//
// 失败的话给一行人话：前一句（那一类毛病怎么说），服务商回的人话原话接在后面；码只进日志，不进这一行。
// 码是模型服务那边的（那边回了 HTTP 码，码就是它回的那个：
// Si401 密钥不对、Si402 余额、Si404、Si429、Si5xx…）。
// 桌伴自己查出来的毛病（地址不是 https、会跳到别处）用 Si1xx。
// 不猜厂商的错因：那边回了什么码就照什么码说，原话原样留在 raw 里（设置和首次运行收进能展开的「详情」）；
// 第一眼的那行只带人话（line.mjs 的 humanRaw：中文原话照摆，英文和 request_id 不摆）。
// 发请求之前就看得出来的（密钥里有中文、全角、空格，网址不像网址）直接说，不发请求：
// 这种字放不进请求头、网址解析不了，fetch 会抛错，以前被当成「连接失败」。

import { errorLine, humanRaw, stopKeyOf } from '../copy/line.mjs'
import { t } from '../copy/copy.mjs'

const FAIL = {
  key: { code: 'Si401', stop: 'probe.key' },
  busy: { code: 'Si429', stop: 'probe.busy' },
  network: { code: 'Si601', stop: 'probe.network' },
  address: { code: 'Si404', stop: 'probe.address' },
  https: { code: 'Si105' },
  redirect: { code: 'Si106' },
  other: { code: 'Si901', stop: 'stops.probeFailed' },
  // 回了 200 但正文不是聊天回复（截断、空的、网页、形状对不上协议）：码借干活时「回来的东西坏了」那个
  reply: { code: 'Si305', stop: 'stops.probeReply' },
}

// 回包不是聊天回复时 raw 里留多少字（整张网页不往详情里塞）
const REPLY_RAW_MAX = 500

// 模型列表没拉到：不算测不通，但要告诉用户手动加模型
const NO_MODEL_CODE = 'Si108'

// 这些毛病用模型服务自己回的 HTTP 码：那边回了 401 就是 Si401、回了 500 就是 Si500
const BY_HTTP = new Set(['key', 'address', 'busy', 'other'])

// 那边回了什么状态码就是什么毛病：只看码，不看回包里的话
export function classify(status) {
  const one = Number(status) || 0
  if (one === 401 || one === 403) return 'key'
  if (one === 429 || one >= 500) return 'busy'
  if (one === 400 || one === 404 || one === 422) return 'address'
  return 'other'
}

// 码：那边回了 HTTP 码就用它（Si401、Si500 这样），自己查出来的用这一类自己的码
function codeOf(status, kind) {
  const one = FAIL[kind] || FAIL.other
  if (BY_HTTP.has(kind) && Number(status) >= 400 && Number(status) < 600) return `Si${status}`
  return one.code
}

function fail(kind, raw = '', status = 0) {
  const one = FAIL[kind] || FAIL.other
  const code = codeOf(status, kind)
  const text = String(raw ?? '').replace(/\s+/g, ' ').trim()
  // 回包不是聊天回复：那一行不接原文（网页里的中文不是服务商的话），原文截一截留在 raw
  const reply = kind === 'reply'
  return {
    ok: false,
    kind,
    code,
    raw: reply ? Array.from(text).slice(0, REPLY_RAW_MAX).join('') : text,
    message: errorLine(stopKeyOf(code, one.stop), code, reply ? '' : humanRaw(raw)),
  }
}

// 读正文也受同一个超时管：真 fetch 会把信号带到正文，假的 / 不守规矩的不一定，这里自己再盯一道
function readBody(response, signal) {
  const body = Promise.resolve().then(() => response.text())
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason ?? new Error('timeout'))
    if (signal.aborted) return stop()
    signal.addEventListener('abort', stop, { once: true })
    const done = (fn) => (value) => { signal.removeEventListener('abort', stop); fn(value) }
    body.then(done(resolve), done(reject))
  })
}

// 2xx 的正文是不是一次聊天回复：null 是，'error' 是 JSON 但带着错误对象，'shape' 是别的（截断、空、网页、协议对不上）
export function replyProblem(bodyText, isAnthropic) {
  let payload
  try {
    payload = JSON.parse(bodyText)
  } catch {
    return 'shape'
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return 'shape'
  if (payload.error || payload.type === 'error') return 'error'
  if (isAnthropic) return Array.isArray(payload.content) || payload.type === 'message' ? null : 'shape'
  const first = Array.isArray(payload.choices) ? payload.choices[0] : null
  if (!first || typeof first !== 'object') return 'shape'
  return first.message || first.delta || typeof first.text === 'string' ? null : 'shape'
}

// 发请求前就看得出的毛病：只有一句人话，没有码（不是服务商回的，也不算连不上）
const plain = (kind, message) => ({ ok: false, kind, code: '', raw: '', message })

// 密钥只该是 ASCII 可见字符：有中文、全角字、空格（复制时带进来的）放不进请求头
export function keyLooksWrong(key) {
  const text = String(key ?? '').trim()
  return text !== '' && !/^[\x21-\x7e]+$/.test(text)
}

// 网址得是 http(s):// 开头、解析得了的（https 的要求由清单校验和跳转那条另说）
export function urlLooksWrong(url) {
  try {
    return !/^https?:$/.test(new URL(String(url ?? '').trim()).protocol)
  } catch {
    return true
  }
}

// 读回包的头：fake fetch 有时只给普通对象，都认
function headerOf(response, name) {
  const headers = response && response.headers
  if (!headers) return ''
  const lower = String(name).toLowerCase()
  if (typeof headers.get === 'function') return String(headers.get(lower) ?? '')
  if (typeof headers === 'object') {
    for (const [key, value] of Object.entries(headers)) {
      if (String(key).toLowerCase() === lower) return String(value ?? '')
    }
  }
  return ''
}

// 跳转到 https 去了：地址要用 https 开头。
// 只在请求地址是 http、跳过去是 https 时才这么说；别的跳转当地址不对。
function redirectKind(requestUrl, location) {
  const to = String(location ?? '').trim()
  const from = String(requestUrl ?? '').trim()
  if (to.startsWith('https://') && from.startsWith('http://')) return 'https'
  if (to === '') return 'address'
  return 'redirect'
}

// 地址末尾的 / 去掉，拼路径才不会出 //
function trimBase(url) {
  return String(url ?? '').replace(/\/+$/, '')
}

// anthropic 的地址可以带 /v1 也可以不带，先把末尾 / 和 /v1 都剥掉得到根
function anthropicRoot(url) {
  return trimBase(url).replace(/\/v1$/, '')
}

// 依次找第一个正整数，找不到给 null
function firstPositiveInt(...values) {
  for (const value of values) {
    const num = Number(value)
    if (Number.isInteger(num) && num > 0) return num
  }
  return null
}

function readModel(id, info) {
  const raw = info && typeof info === 'object' ? info : {}
  return {
    id: String(id),
    name: raw.display_name ?? raw.name ?? null,
    contextWindow: firstPositiveInt(raw.context_window, raw.context_length, raw.max_input_tokens),
    maxTokens: firstPositiveInt(raw.max_tokens, raw.max_output_tokens),
  }
}

// 列表认两种形状：{ data: [...] } 数组，或 { models: { id: ... } } 对象；认不出给 null
function parseModels(bodyText) {
  let payload
  try {
    payload = JSON.parse(bodyText)
  } catch {
    return null
  }
  const models = []
  if (Array.isArray(payload?.data)) {
    for (const item of payload.data) {
      if (item?.id == null) continue
      models.push(readModel(item.id, item))
    }
  } else if (payload?.models && typeof payload.models === 'object' && !Array.isArray(payload.models)) {
    for (const [id, info] of Object.entries(payload.models)) {
      models.push(readModel(id, info))
    }
  } else {
    return null
  }
  return models
}

export async function probeEndpoint({ protocol, baseUrl, key, model, fetchImpl = fetch, timeoutMs = 20_000 }) {
  const auth = String(key ?? '').trim()
  if (urlLooksWrong(baseUrl)) return plain('url', t('common.badUrl'))
  if (keyLooksWrong(auth)) return plain('format', t('probe.keyFormat'))
  const chosen = String(model ?? '').trim()
  const isAnthropic = protocol === 'anthropic'
  // 原文里不能出现密钥：那边把密钥原样回在错误里时，先涂掉
  const scrub = (text) => (auth ? String(text ?? '').split(auth).join('***') : String(text ?? ''))
  const base = trimBase(baseUrl)
  const root = anthropicRoot(baseUrl)
  const headers = {}
  if (isAnthropic) {
    headers['anthropic-version'] = '2023-06-01'
    if (auth) headers['x-api-key'] = auth
  } else if (auth) {
    headers['authorization'] = `Bearer ${auth}`
  }
  const listUrl = isAnthropic ? `${root}/v1/models?limit=1000` : `${base}/models`
  const chatUrl = isAnthropic ? `${root}/v1/messages` : `${base}/chat/completions`

  // 第一步：拉列表。钥匙不对直接报；其他拉不到（404、405、解析不了、空列表）不算失败，只是 listed=false
  let listed = false
  let models = []
  try {
    const signal = AbortSignal.timeout(timeoutMs)
    const response = await fetchImpl(listUrl, {
      method: 'GET',
      // 不跟着跳转走：跟着走就可能把钥匙发到别的地方去。跳了也不算数，只记下来
      redirect: 'manual',
      signal,
      headers,
    })
    if (response.status === 401 || response.status === 403) return fail('key', scrub(await readBody(response, signal).catch(() => '')), response.status)
    if (response.status >= 300 && response.status < 400) {
      // 跳到 https 去了要说明白；别的跳转当地址不对
      const kind = redirectKind(listUrl, headerOf(response, 'location'))
      if (kind === 'https') return fail('https')
      return fail('redirect')
    }
    if (response.ok) {
      const bodyText = await readBody(response, signal)
      const parsed = parseModels(bodyText)
      if (parsed && parsed.length > 0) {
        listed = true
        models = parsed
      }
    }
  } catch {
    // 列表连不上不在这报，接着发最小请求，按那边的结果说话
  }

  // 第二步：发一次最小请求。模型用传进来的，没传就用列表第一个，两样都没有就不发
  const useModel = chosen || models[0]?.id || null
  if (!useModel) {
    // 回得来但一个模型都没列出来：告诉用户手动加
    return {
      ok: true,
      listed,
      models,
      kind: 'nomodels',
      code: NO_MODEL_CODE,
      message: errorLine(stopKeyOf(NO_MODEL_CODE), NO_MODEL_CODE),
    }
  }
  try {
    // 头和正文共用这一个超时：回了 200 头、正文迟迟不来，到点也算没测通
    const signal = AbortSignal.timeout(timeoutMs)
    const response = await fetchImpl(chatUrl, {
      method: 'POST',
      // 同样不跟着跳转走，理由一样
      redirect: 'manual',
      signal,
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: useModel,
        max_tokens: 5,
        messages: [{ role: 'user', content: 'hi' }],
      }),
    })
    // 跳转：地址写了 http 而那边要 https，或者跳到别处去了，都说清楚
    if (response.status >= 300 && response.status < 400) {
      const kind = redirectKind(chatUrl, headerOf(response, 'location'))
      if (kind === 'https') return fail('https')
      return fail('redirect')
    }
    if (response.ok) {
      // 只收到 200 头不算通：正文要在超时内读完，而且得是所选协议的一次聊天回复。
      // 读正文超时、半路断了走下面的 catch，跟连不上一样说
      const bodyText = await readBody(response, signal)
      const problem = replyProblem(bodyText, isAnthropic)
      if (!problem) return { ok: true, listed, models, message: t('common.probeOk') }
      // 正文是带错误对象的 JSON：照「测试失败」+ 服务商原话；别的说回包不是聊天回复
      return fail(problem === 'error' ? 'other' : 'reply', scrub(bodyText), response.status)
    }
    const bodyText = await readBody(response, signal).catch(() => '')
    return fail(classify(response.status), scrub(bodyText), response.status)
  } catch {
    return fail('network')
  }
}

// DeepSeek 钥匙的「测一下」：走它自己的 Anthropic 路线，就发一次最小请求。
export const DEEPSEEK_PROBE = { protocol: 'anthropic', baseUrl: 'https://api.deepseek.com/anthropic', model: 'deepseek-flash' }
// 密钥框空着：桌伴自己查出来的，跟开工前没填密钥同一个码
const EMPTY_KEY_CODE = 'Si101'

export async function probeDeepseek({ key, fetchImpl = fetch, timeoutMs = 20_000 } = {}) {
  // 空着点「测试并保存」：不发请求，直接说密钥没填（不然 DeepSeek 回一串英文原文）
  if (!String(key ?? '').trim()) {
    return { ok: false, kind: 'empty', code: EMPTY_KEY_CODE, raw: '', message: errorLine('probe.empty', EMPTY_KEY_CODE) }
  }
  return probeEndpoint({ ...DEEPSEEK_PROBE, key, fetchImpl, timeoutMs })
}
