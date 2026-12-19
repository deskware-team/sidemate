import assert from 'node:assert/strict'
import test from 'node:test'
import { classify, probeDeepseek, probeEndpoint } from '../../app/models/probe.mjs'
import { t } from '../../app/copy/copy.mjs'

const KEY = 'kt-side-probe-sample'

// 收下每个返回值，最后一并查有没有漏出钥匙
const seen = []

function respond(status, body = '', headers = {}) {
  return { status, body, headers }
}

function throwNet() {
  return { throw: true }
}

// 按顺序吐预设返回的假 fetch，同时记下每次请求的 url 和 headers
function fake(responses) {
  const calls = []
  const fetchImpl = async (url, options = {}) => {
    const index = calls.length
    calls.push({ url, headers: options.headers ?? {}, options })
    const next = responses[index]
    if (!next) throw new Error(`no scripted response left ${KEY}`)
    if (next.throw) throw new Error(`cannot connect ${KEY}`)
    return {
      ok: next.status >= 200 && next.status < 300,
      status: next.status,
      headers: { get: (name) => next.headers?.[String(name).toLowerCase()] ?? null },
      async text() { return next.body },
    }
  }
  return { fetchImpl, calls }
}

const OPENAI_LIST = JSON.stringify({
  data: [
    { id: 'side-chat', display_name: '聊天款', context_window: 128000, max_tokens: 8192 },
    { id: 'side-mini', name: '迷你款', context_length: 32000, max_output_tokens: 4096 },
    { id: 'side-bare' },
  ],
})

// 模型接口的回包：OpenAI 格式有 choices，Anthropic 格式有 content
const OPENAI_REPLY = JSON.stringify({
  id: 'side-1',
  object: 'chat.completion',
  choices: [{ index: 0, message: { role: 'assistant', content: 'hi' } }],
})
const ANTHROPIC_REPLY = JSON.stringify({
  id: 'side-1',
  type: 'message',
  role: 'assistant',
  content: [{ type: 'text', text: 'hi' }],
})

test('openai probe lists models then chats, filling name, contextWindow, maxTokens', async () => {
  const f = fake([respond(200, OPENAI_LIST), respond(200, OPENAI_REPLY)])
  const result = await probeEndpoint({
    protocol: 'openai',
    baseUrl: 'https://api.side.example/v1/',
    key: KEY,
    fetchImpl: f.fetchImpl,
  })
  seen.push(result)
  assert.deepEqual(result, {
    ok: true,
    listed: true,
    models: [
      { id: 'side-chat', name: '聊天款', contextWindow: 128000, maxTokens: 8192 },
      { id: 'side-mini', name: '迷你款', contextWindow: 32000, maxTokens: 4096 },
      { id: 'side-bare', name: null, contextWindow: null, maxTokens: null },
    ],
    message: '测试成功',
  })
  const [list, chat] = f.calls
  assert.equal(list.url, 'https://api.side.example/v1/models')
  assert.equal(list.options.method, 'GET')
  assert.equal(list.options.redirect, 'manual')
  assert.ok(list.options.signal instanceof AbortSignal)
  assert.equal(list.headers.authorization, `Bearer ${KEY}`)
  assert.equal('content-type' in list.headers, false)
  assert.equal(chat.url, 'https://api.side.example/v1/chat/completions')
  assert.equal(chat.options.redirect, 'manual')
  assert.ok(chat.options.signal instanceof AbortSignal)
  assert.equal(chat.headers.authorization, `Bearer ${KEY}`)
  assert.equal(chat.headers['content-type'], 'application/json')
  const body = JSON.parse(chat.options.body)
  assert.equal(body.model, 'side-chat')
  assert.equal(body.max_tokens, 5)
  assert.deepEqual(body.messages, [{ role: 'user', content: 'hi' }])
})

test('anthropic baseUrl with and without /v1 both build the same urls', async () => {
  const list = JSON.stringify({ data: [{ id: 'claude-side', display_name: '副驾款' }] })
  for (const baseUrl of ['https://api.side.example', 'https://api.side.example/v1', 'https://api.side.example/v1/']) {
    const f = fake([respond(200, list), respond(200, ANTHROPIC_REPLY)])
    const result = await probeEndpoint({
      protocol: 'anthropic',
      baseUrl,
      key: KEY,
      model: 'claude-side',
      fetchImpl: f.fetchImpl,
    })
    seen.push(result)
    assert.deepEqual(result, {
      ok: true,
      listed: true,
      models: [{ id: 'claude-side', name: '副驾款', contextWindow: null, maxTokens: null }],
      message: '测试成功',
    })
    assert.equal(f.calls[0].url, 'https://api.side.example/v1/models?limit=1000')
    assert.equal(f.calls[0].headers['x-api-key'], KEY)
    assert.equal(f.calls[0].headers['anthropic-version'], '2023-06-01')
    assert.equal(f.calls[1].url, 'https://api.side.example/v1/messages')
    assert.equal(f.calls[1].headers['x-api-key'], KEY)
    assert.equal(f.calls[1].headers['anthropic-version'], '2023-06-01')
    assert.equal(f.calls[1].headers['content-type'], 'application/json')
    assert.equal(JSON.parse(f.calls[1].options.body).model, 'claude-side')
  }
})

test('a 404 list still passes when a model was given, with listed=false', async () => {
  const f = fake([respond(404), respond(200, OPENAI_REPLY)])
  const result = await probeEndpoint({
    protocol: 'openai',
    baseUrl: 'https://api.side.example/v1',
    key: KEY,
    model: 'side-chat',
    fetchImpl: f.fetchImpl,
  })
  seen.push(result)
  assert.deepEqual(result, { ok: true, listed: false, models: [], message: '测试成功' })
  assert.equal(JSON.parse(f.calls[1].options.body).model, 'side-chat')
})

test('405, unparseable and empty lists also count as listed=false', async () => {
  for (const list of [respond(405), respond(200, '<html>不是 json</html>'), respond(200, '{"data":[]}')]) {
    const f = fake([list, respond(200, OPENAI_REPLY)])
    const result = await probeEndpoint({
      protocol: 'openai',
      baseUrl: 'https://api.side.example/v1',
      key: KEY,
      model: 'side-chat',
      fetchImpl: f.fetchImpl,
    })
    seen.push(result)
    assert.deepEqual(result, { ok: true, listed: false, models: [], message: '测试成功' })
    assert.equal(f.calls.length, 2)
  }
})

test('a 404 list with no model asks for manual add and sends nothing else', async () => {
  const f = fake([respond(404)])
  const result = await probeEndpoint({
    protocol: 'openai',
    baseUrl: 'https://api.side.example/v1',
    key: KEY,
    fetchImpl: f.fetchImpl,
  })
  seen.push(result)
  assert.deepEqual(result, {
    ok: true,
    listed: false,
    models: [],
    kind: 'nomodels',
    code: 'Si108',
    message: '模型列表获取失败',
  })
  assert.equal(f.calls.length, 1)
})

test('a 401 list is a bad key and stops right there', async () => {
  const f = fake([respond(401, `{"error":"bad key ${KEY}"}`)])
  const result = await probeEndpoint({
    protocol: 'openai',
    baseUrl: 'https://api.side.example/v1',
    key: KEY,
    fetchImpl: f.fetchImpl,
  })
  seen.push(result)
  assert.deepEqual(result, {
    ok: false,
    kind: 'key',
    code: 'Si401',
    raw: '{"error":"bad key ***"}',
    // 第一眼只摆人话：英文原文留在 raw 里（设置和首次运行收进「详情」）。12-15 审：「密钥错误」
    message: '密钥错误',
  })
  assert.equal(result.message, t('probe.key'))
  assert.equal(f.calls.length, 1)
})

test('a 402 chat：照 HTTP 码报（码只进日志），英文原话不摆出来', async () => {
  const f = fake([respond(200, OPENAI_LIST), respond(402, '{"error":{"message":"no balance"}}')])
  const result = await probeEndpoint({
    protocol: 'openai',
    baseUrl: 'https://api.side.example/v1',
    key: KEY,
    fetchImpl: f.fetchImpl,
  })
  seen.push(result)
  assert.deepEqual(result, { ok: false, kind: 'other', code: 'Si402', raw: '{"error":{"message":"no balance"}}', message: '测试失败' })
})

test('a 429 是忙：只看状态码，回包里写什么都不改', async () => {
  const short = fake([respond(200, OPENAI_LIST), respond(429, '余额不足，请充值后再试')])
  const quota = await probeEndpoint({
    protocol: 'openai',
    baseUrl: 'https://api.side.example/v1',
    key: KEY,
    fetchImpl: short.fetchImpl,
  })
  seen.push(quota)
  assert.deepEqual(quota, { ok: false, kind: 'busy', code: 'Si429', raw: '余额不足，请充值后再试', message: '服务繁忙：余额不足，请充值后再试' })

  const plain = fake([respond(200, OPENAI_LIST), respond(429, 'rate limited, retry later')])
  const busy = await probeEndpoint({
    protocol: 'openai',
    baseUrl: 'https://api.side.example/v1',
    key: KEY,
    fetchImpl: plain.fetchImpl,
  })
  seen.push(busy)
  assert.deepEqual(busy, {
    ok: false,
    kind: 'busy',
    code: 'Si429',
    raw: 'rate limited, retry later',
    message: '服务繁忙',
  })
})

test('a 404 chat means wrong address or model name', async () => {
  const f = fake([respond(200, OPENAI_LIST), respond(404, '{"error":{"message":"model not found"}}')])
  const result = await probeEndpoint({
    protocol: 'openai',
    baseUrl: 'https://api.side.example/v1',
    key: KEY,
    fetchImpl: f.fetchImpl,
  })
  seen.push(result)
  assert.deepEqual(result, {
    ok: false,
    kind: 'address',
    code: 'Si404',
    raw: '{"error":{"message":"model not found"}}',
    message: '地址或模型名错误',
  })
})

test('那边回了 HTTP 码，码就是它回的那个（400、403、500）', async () => {
  const bad = fake([respond(200, OPENAI_LIST), respond(400, '{"error":{"message":"bad request"}}')])
  const one = await probeEndpoint({ protocol: 'openai', baseUrl: 'https://api.side.example/v1', key: KEY, fetchImpl: bad.fetchImpl })
  seen.push(one)
  assert.deepEqual(one, {
    ok: false,
    kind: 'address',
    code: 'Si400',
    raw: '{"error":{"message":"bad request"}}',
    message: '地址或模型名错误',
  })
  const forbidden = fake([respond(200, OPENAI_LIST), respond(403, 'no access')])
  const two = await probeEndpoint({ protocol: 'openai', baseUrl: 'https://api.side.example/v1', key: KEY, fetchImpl: forbidden.fetchImpl })
  seen.push(two)
  assert.equal(two.kind, 'key')
  assert.equal(two.code, 'Si403')
  assert.equal(two.message, t('probe.key'))
  assert.match(two.message, /^密钥错误$/)
  const broken = fake([respond(200, OPENAI_LIST), respond(500, 'oops')])
  const three = await probeEndpoint({ protocol: 'openai', baseUrl: 'https://api.side.example/v1', key: KEY, fetchImpl: broken.fetchImpl })
  seen.push(three)
  assert.equal(three.kind, 'busy')
  assert.equal(three.code, 'Si500')
  assert.match(three.message, /^服务繁忙$/)
})

test('a thrown fetch is a network miss, even when the list call also threw', async () => {
  const both = fake([throwNet(), throwNet()])
  const result = await probeEndpoint({
    protocol: 'openai',
    baseUrl: 'https://api.side.example/v1',
    key: KEY,
    model: 'side-chat',
    fetchImpl: both.fetchImpl,
  })
  seen.push(result)
  assert.deepEqual(result, { ok: false, kind: 'network', code: 'Si601', raw: '', message: '连接失败' })
  assert.equal(both.calls.length, 2)

  const chatOnly = fake([respond(200, OPENAI_LIST), throwNet()])
  const again = await probeEndpoint({
    protocol: 'openai',
    baseUrl: 'https://api.side.example/v1',
    key: KEY,
    fetchImpl: chatOnly.fetchImpl,
  })
  seen.push(again)
  assert.deepEqual(again, { ok: false, kind: 'network', code: 'Si601', raw: '', message: '连接失败' })
})

test('no key means no Authorization header anywhere', async () => {
  const f = fake([respond(200, OPENAI_LIST), respond(200, OPENAI_REPLY)])
  const result = await probeEndpoint({
    protocol: 'openai',
    baseUrl: 'https://api.side.example/v1',
    fetchImpl: f.fetchImpl,
  })
  seen.push(result)
  assert.equal(result.ok, true)
  assert.equal(f.calls.length, 2)
  for (const call of f.calls) {
    assert.equal('authorization' in call.headers, false)
    assert.equal(JSON.stringify(call.headers).toLowerCase().includes(KEY.toLowerCase()), false)
  }
})

test('a models object shape parses into the same list form', async () => {
  const list = JSON.stringify({
    models: {
      'side-a': {},
      'side-b': { display_name: '二号', max_tokens: 1024 },
    },
  })
  const f = fake([respond(200, list), respond(200, OPENAI_REPLY)])
  const result = await probeEndpoint({
    protocol: 'openai',
    baseUrl: 'https://api.side.example/v1',
    key: KEY,
    fetchImpl: f.fetchImpl,
  })
  seen.push(result)
  assert.deepEqual(result.models, [
    { id: 'side-a', name: null, contextWindow: null, maxTokens: null },
    { id: 'side-b', name: '二号', contextWindow: null, maxTokens: 1024 },
  ])
  assert.equal(result.listed, true)
  assert.equal(JSON.parse(f.calls[1].options.body).model, 'side-a')
})

test('classify sorts status into kinds', () => {
  assert.equal(classify(401), 'key')
  assert.equal(classify(403), 'key')
  assert.equal(classify(402), 'other')
  assert.equal(classify(429), 'busy')
  assert.equal(classify(503), 'busy')
  assert.equal(classify(400), 'address')
  assert.equal(classify(404), 'address')
  assert.equal(classify(422), 'address')
  assert.equal(classify(418), 'other')
})

//：回了 200 头不算通，正文得是所选协议的一次聊天回复（以前只看 HTTP 码，截断 JSON 也报「测试成功」）
const REPLY_LINE = '接口返回的内容不完整，或不是所选格式的聊天接口'

async function chatWith(protocol, reply, extra = {}) {
  // 列表回 404（不算失败），第二个回包才是聊天那一下的
  const f = fake([respond(404), reply])
  const result = await probeEndpoint({ protocol, baseUrl: 'https://api.side.example/v1', key: KEY, model: 'side-chat', fetchImpl: f.fetchImpl, ...extra })
  seen.push(result)
  assert.equal(f.calls.length, 2)
  assert.match(f.calls[1].url, protocol === 'anthropic' ? /\/v1\/messages$/ : /\/chat\/completions$/)
  return result
}

test('回包是网页：200 也不算通，说回的不是聊天接口（网页里的中文不摆出来）', async () => {
  const f = fake([respond(200, '<html><body>你好</body></html>'), respond(200, '<html><body>你好</body></html>')])
  const result = await probeEndpoint({
    protocol: 'openai',
    baseUrl: 'https://api.side.example/v1',
    key: KEY,
    model: 'side-chat',
    fetchImpl: f.fetchImpl,
  })
  seen.push(result)
  assert.deepEqual(result, { ok: false, kind: 'reply', code: 'Si305', raw: '<html><body>你好</body></html>', message: REPLY_LINE })
  assert.equal(result.message, t('stops.probeReply'))
})

test('回包是不相干的 JSON：200 也不算通（OpenAI 格式要有 choices）', async () => {
  const f = fake([respond(200, '{"hello":"world"}'), respond(200, '{"hello":"world"}')])
  const result = await probeEndpoint({
    protocol: 'openai',
    baseUrl: 'https://api.side.example/v1',
    key: KEY,
    model: 'side-chat',
    fetchImpl: f.fetchImpl,
  })
  seen.push(result)
  assert.equal(result.ok, false)
  assert.equal(result.kind, 'reply')
  assert.equal(result.message, REPLY_LINE)
})

test('Anthropic 格式：回 Anthropic 的回复才算通，回 OpenAI 形状的不算', async () => {
  const good = await chatWith('anthropic', respond(200, ANTHROPIC_REPLY))
  assert.deepEqual(good, { ok: true, listed: false, models: [], message: '测试成功' })
  const wrong = await chatWith('anthropic', respond(200, OPENAI_REPLY))
  assert.equal(wrong.ok, false)
  assert.equal(wrong.kind, 'reply')
  assert.equal(wrong.code, 'Si305')
  assert.equal(wrong.message, REPLY_LINE)
})

test('OpenAI 端点回 Anthropic 形状的回复：不算通', async () => {
  const wrong = await chatWith('openai', respond(200, ANTHROPIC_REPLY))
  assert.equal(wrong.ok, false)
  assert.equal(wrong.kind, 'reply')
  const good = await chatWith('openai', respond(200, OPENAI_REPLY))
  assert.deepEqual(good, { ok: true, listed: false, models: [], message: '测试成功' })
})

test('200 + 截断的 JSON（{"choices":[）：不算通，不说「测试成功」', async () => {
  for (const protocol of ['openai', 'anthropic']) {
    const result = await chatWith(protocol, respond(200, '{"choices":['))
    assert.equal(result.ok, false, protocol)
    assert.notEqual(result.message, t('common.probeOk'))
    assert.deepEqual(result, { ok: false, kind: 'reply', code: 'Si305', raw: '{"choices":[', message: REPLY_LINE })
  }
})

test('200 + 空正文、只有空白、不是对象的 JSON、choices 是空的或项不对：都不算通', async () => {
  const bodies = ['', '   ', 'null', '[]', '"hi"', '{"choices":[]}', '{"choices":[1]}', '{"choices":[{"index":0}]}', '{"choices":{"message":{}}}']
  for (const body of bodies) {
    const result = await chatWith('openai', respond(200, body))
    assert.equal(result.ok, false, `openai：${body}`)
    assert.equal(result.kind, 'reply', `openai：${body}`)
  }
  for (const body of ['', '{}', '{"content":"hi"}', '[]']) {
    const result = await chatWith('anthropic', respond(200, body))
    assert.equal(result.ok, false, `anthropic：${body}`)
    assert.equal(result.kind, 'reply', `anthropic：${body}`)
  }
})

test('OpenAI 的 choices 项带 delta 或 text 也认', async () => {
  for (const body of ['{"choices":[{"delta":{"content":"hi"}}]}', '{"choices":[{"text":"hi"}]}']) {
    assert.equal((await chatWith('openai', respond(200, body))).ok, true, body)
  }
})

test('200 + 带错误对象的 JSON：测试失败，服务商的中文原话接在后面，密钥涂掉', async () => {
  const said = `{"error":{"message":"模型不存在 ${KEY}","type":"invalid_request_error"}}`
  const one = await chatWith('openai', respond(200, said))
  assert.equal(one.ok, false)
  assert.equal(one.kind, 'other')
  assert.equal(one.code, 'Si901')
  assert.equal(one.raw, '{"error":{"message":"模型不存在 ***","type":"invalid_request_error"}}')
  assert.equal(one.message, '测试失败：模型不存在 ***')
  const english = await chatWith('openai', respond(200, '{"error":{"message":"bad things"}}'))
  assert.equal(english.ok, false)
  assert.equal(english.message, '测试失败')
  const anthropic = await chatWith('anthropic', respond(200, '{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}'))
  assert.equal(anthropic.ok, false)
  assert.equal(anthropic.kind, 'other')
  assert.match(anthropic.raw, /overloaded_error/)
})

test('回包不是聊天回复时 raw 只留前 500 个字', async () => {
  const page = `<html>${'页'.repeat(2000)}</html>`
  const result = await chatWith('openai', respond(200, page))
  assert.equal(result.kind, 'reply')
  assert.equal(Array.from(result.raw).length, 500)
  assert.equal(result.message, REPLY_LINE)
})

// 正文那一截的假 fetch：头是 200，text() 按给的样子来
function slowBody(text) {
  const calls = []
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, options })
    if (calls.length === 1) return { ok: false, status: 404, headers: { get: () => null }, async text() { return '' } }
    return { ok: true, status: 200, headers: { get: () => null }, text: () => text(options.signal) }
  }
  return { fetchImpl, calls }
}

test('200 头到了、正文一直不来：到了 timeoutMs 算连接失败，不说「测试成功」', async () => {
  const never = slowBody(() => new Promise(() => {}))
  const started = Date.now()
  const result = await probeEndpoint({ protocol: 'openai', baseUrl: 'https://api.side.example/v1', key: KEY, model: 'side-chat', fetchImpl: never.fetchImpl, timeoutMs: 80 })
  seen.push(result)
  assert.deepEqual(result, { ok: false, kind: 'network', code: 'Si601', raw: '', message: '连接失败' })
  assert.ok(Date.now() - started < 5000, '到点就停，不干等')
  assert.equal(never.calls.length, 2)
})

test('读正文时抛 AbortError（真 fetch 超时就是这样）：算连接失败', async () => {
  const aborted = slowBody(async () => { throw new DOMException(`The operation was aborted ${KEY}`, 'AbortError') })
  const result = await probeEndpoint({ protocol: 'anthropic', baseUrl: 'https://api.side.example', key: KEY, model: 'side-chat', fetchImpl: aborted.fetchImpl })
  seen.push(result)
  assert.deepEqual(result, { ok: false, kind: 'network', code: 'Si601', raw: '', message: '连接失败' })
})

test('正文在超时之内到了：照常判（慢一点但完整的回复算通）', async () => {
  const late = slowBody(() => new Promise((done) => setTimeout(done, 30, OPENAI_REPLY)))
  const result = await probeEndpoint({ protocol: 'openai', baseUrl: 'https://api.side.example/v1', key: KEY, model: 'side-chat', fetchImpl: late.fetchImpl, timeoutMs: 2000 })
  seen.push(result)
  assert.equal(result.ok, true)
  assert.equal(result.message, '测试成功')
})

test('DeepSeek：真 Anthropic 回复才算通，回 200 + 截断正文不算', async () => {
  // DeepSeek 带了模型名：列表那一下也会发；这里第一下给列表、第二下给聊天
  const both = fake([respond(404), respond(200, ANTHROPIC_REPLY)])
  const ok = await probeDeepseek({ key: KEY, fetchImpl: both.fetchImpl })
  seen.push(ok)
  assert.equal(ok.ok, true)
  assert.match(both.calls[1].url, /api\.deepseek\.com\/anthropic\/v1\/messages$/)
  const cut = fake([respond(404), respond(200, '{"id":"x","type":"mess')])
  const bad = await probeDeepseek({ key: KEY, fetchImpl: cut.fetchImpl })
  seen.push(bad)
  assert.equal(bad.ok, false)
  assert.equal(bad.kind, 'reply')
  assert.notEqual(bad.message, t('common.probeOk'))
})

test('跳到 https 就说要 https，不跟着跳', async () => {
  const f = fake([respond(301, '', { location: 'https://api.side.example/v1/models' })])
  const result = await probeEndpoint({
    protocol: 'openai',
    baseUrl: 'http://api.side.example/v1',
    key: KEY,
    model: 'side-chat',
    fetchImpl: f.fetchImpl,
  })
  seen.push(result)
  assert.deepEqual(result, { ok: false, kind: 'https', code: 'Si105', raw: '', message: '地址无效' })
  assert.equal(f.calls.length, 1)
})

test('跳到别的机器上去也不去', async () => {
  const f = fake([respond(404), respond(301, '', { location: 'https://elsewhere.invalid/v1/chat/completions' })])
  const result = await probeEndpoint({
    protocol: 'openai',
    baseUrl: 'https://api.side.example/v1',
    key: KEY,
    model: 'side-chat',
    fetchImpl: f.fetchImpl,
  })
  seen.push(result)
  assert.deepEqual(result, { ok: false, kind: 'redirect', code: 'Si106', raw: '', message: '地址无效' })
  assert.equal(f.calls.length, 2)
})

test('模型列表回的不是 JSON，没填模型名：让用户自己填模型', async () => {
  const f = fake([respond(200, '<html>这是个网页</html>')])
  const result = await probeEndpoint({
    protocol: 'openai',
    baseUrl: 'https://api.side.example/v1',
    key: KEY,
    fetchImpl: f.fetchImpl,
  })
  seen.push(result)
  assert.equal(result.ok, true)
  assert.equal(result.kind, 'nomodels')
  assert.equal(result.code, 'Si108')
  assert.equal(f.calls.length, 1)
})

test('DeepSeek 密钥框空着点「测试并保存」：一个请求都不发，只说密钥没填', async () => {
  for (const key of ['', '   ', undefined]) {
    const f = fake([])
    const result = await probeDeepseek({ key, fetchImpl: f.fetchImpl })
    seen.push(result)
    assert.equal(f.calls.length, 0, '不连 DeepSeek')
    assert.equal(result.ok, false)
    assert.equal(result.code, 'Si101')
    // 设置、首次运行里没贴密钥就点「测一下 / 保存」仍是「密钥未填写」（任务窗那头说「密钥无效」，12-15）
    assert.equal(result.message, t('probe.empty'))
    assert.equal(result.message, '密钥未填写')
  }
})

test('密钥里有中文、全角字或空格：不发请求，直接说格式不对（以前被 fetch 抛错当成「连接失败」）', async () => {
  for (const key of ['随便一串字', 'ｓｋ－１２３', 'sk-abc def', 'sk-abc，def']) {
    const f = fake([])
    const result = await probeDeepseek({ key, fetchImpl: f.fetchImpl })
    seen.push(result)
    assert.equal(f.calls.length, 0, `${key}：不连 DeepSeek`)
    assert.deepEqual(result, { ok: false, kind: 'format', code: '', raw: '', message: '密钥格式不对：里面有中文、全角字符或空格，重新复制一遍' })
  }
  // 头尾的空格不算（存之前会去掉）
  const f = fake([respond(404), respond(200, ANTHROPIC_REPLY)])
  assert.equal((await probeDeepseek({ key: `  ${KEY}  `, fetchImpl: f.fetchImpl })).ok, true)
})

test('接口地址不像网址：不发请求，说网址不对（文案表里那句）', async () => {
  for (const baseUrl of ['不是网址', 'api.side.example/v1', 'ftp://api.side.example', '']) {
    const f = fake([])
    const result = await probeEndpoint({ protocol: 'openai', baseUrl, key: KEY, model: 'side-chat', fetchImpl: f.fetchImpl })
    seen.push(result)
    assert.equal(f.calls.length, 0, `${baseUrl}：不发请求`)
    assert.deepEqual(result, { ok: false, kind: 'url', code: '', raw: '', message: '网址格式错误' })
  }
})

test('DeepSeek 回 401：第一眼说「密钥错误」，英文原文和 request_id 只在 raw 里', async () => {
  const said = '{"error":{"message":"Authentication Fails, Your api key: ****cdef is invalid","type":"authentication_error"},"request_id":"fe55f8b1-e2aa"}'
  const f = fake([respond(401, said)])
  const result = await probeDeepseek({ key: KEY, fetchImpl: f.fetchImpl })
  seen.push(result)
  assert.equal(result.message, t('probe.key'))
  assert.equal(result.message, '密钥错误')
  assert.match(result.raw, /Authentication Fails/)
  assert.match(result.raw, /fe55f8b1/)
})

test('服务商说的是中文：第一眼照摆，request_id 去掉', async () => {
  const f = fake([respond(200, OPENAI_LIST), respond(429, '{"error":{"message":"该模型当前访问量过大 (request_id: 0b909ecd-30aa)"}}')])
  const result = await probeEndpoint({ protocol: 'openai', baseUrl: 'https://api.side.example/v1', key: KEY, fetchImpl: f.fetchImpl })
  seen.push(result)
  assert.equal(result.message, '服务繁忙：该模型当前访问量过大')
  assert.match(result.raw, /0b909ecd/)
})

// 放在最后：上面每条测试收下的返回值都查一遍
test('no return value ever contains the key', () => {
  assert.ok(seen.length > 0)
  for (const result of seen) {
    assert.equal(JSON.stringify(result).includes(KEY), false)
  }
})
