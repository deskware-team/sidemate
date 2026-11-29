// 外部工具服务：照 dsh 的写法存（type / url / headers、command / args / env），值加密存，
// 粘贴解析认整段 mcpServers、其中一条、单个服务；「测试」把请求头原样带上；交给 dsh 的就是存的那份。
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createKeyring } from '../../app/models/keys.mjs'
import { addMcp, loadMcp, mcpServersFor, mcpToolsFor, removeMcp, resolveCommand, setMcpEnabled, updateMcp } from '../../app/abilities/mcp.mjs'
import { parsePasted } from '../../app/abilities/mcp-paste.mjs'
import { probeLocalMcp, probeMcp } from '../../app/abilities/mcp-probe.mjs'

const KEY_A = 'demo-mcp-key-alpha'
const KEY_B = 'demo-mcp-key-beta'

// 假加密：异或一下，够测试用
function xor() {
  const flip = (buf) => {
    const copy = Buffer.from(buf)
    for (let i = 0; i < copy.length; i++) copy[i] ^= 0x5a
    return copy
  }
  return { available: () => true, encrypt: (text) => flip(Buffer.from(text, 'utf8')), decrypt: (buf) => flip(buf).toString('utf8') }
}

function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-abilities-'))
  const file = join(dir, 'mcp.json')
  const keyring = createKeyring({ root: dir, crypto: xor() })
  return { dir, file, keyring, done: () => rmSync(dir, { recursive: true, force: true }) }
}

// ─── 存取和校验 ─────────────────────────────────────────────

test('addMcp 照 dsh 的写法存：请求头的值加密存在这一条上，明文里只留名字', () => {
  const { file, keyring, done } = fresh()
  try {
    const added = addMcp(file, {
      name: 'GitHub 工具',
      type: 'http',
      url: 'https://api.side.example/mcp',
      headers: { Authorization: `Bearer ${KEY_A}`, 'X-Org': 'side' },
    }, keyring)
    assert.equal(added.ok, true, JSON.stringify(added))
    assert.equal(added.id, 'mcp-github')
    const text = readFileSync(file, 'utf8')
    assert.equal(text.includes(KEY_A), false, '钥匙不进明文')
    assert.equal(text.includes('side"'), false, '别的请求头的值也加密')
    const raw = JSON.parse(text)
    assert.equal(typeof raw.mcp[0].sealed, 'string')
    assert.deepEqual(loadMcp(file), [{
      id: 'mcp-github',
      name: 'GitHub 工具',
      type: 'http',
      enabled: true,
      url: 'https://api.side.example/mcp',
      headers: { Authorization: '', 'X-Org': '' },
    }])
    assert.deepEqual(JSON.parse(keyring.read('mcp-github')), { headers: { Authorization: `Bearer ${KEY_A}`, 'X-Org': 'side' } })
  } finally {
    done()
  }
})

test('addMcp 不动同一个文件里的其他字段；同名排号；文件缺了回空数组', () => {
  const { dir, file, keyring, done } = fresh()
  try {
    writeFileSync(file, `${JSON.stringify({ version: 1, skills: { a: true }, mcp: [] })}\n`, 'utf8')
    assert.equal(addMcp(file, { name: 'GitHub', type: 'http', url: 'https://a.side.example/mcp' }, keyring).ok, true)
    const second = addMcp(file, { name: 'GitHub', type: 'http', url: 'https://b.side.example/mcp' }, keyring)
    assert.equal(second.id, 'mcp-github-2')
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    assert.deepEqual(raw.skills, { a: true })
    assert.equal(raw.version, 1)
    assert.equal(raw.mcp[0].sealed, undefined, '没有要加密的值就不存密文')
    assert.deepEqual(loadMcp(join(dir, '没有.json')), [])
  } finally {
    done()
  }
})

test('校验：只认 https（本机调试放行）、名字 1–40 个字、请求头名字像样、网址必填', () => {
  const { file, keyring, done } = fresh()
  try {
    const bad = addMcp(file, { name: '远端', type: 'http', url: 'http://api.side.example/mcp' }, keyring)
    assert.deepEqual(bad.errors, ['网址格式错误'])
    // 界面只说那一类，哪条规矩没过写在 detail 里（设置窗记进日志）
    assert.equal(bad.detail, 'url is not https')
    assert.equal(addMcp(file, { name: '本机调试', type: 'http', url: 'http://127.0.0.1:3333/mcp' }, keyring).ok, true)
    // 服务商给的名字常常二十几个字母：40 个以内都收
    assert.equal(addMcp(file, { name: 'x'.repeat(40), type: 'http', url: 'https://a.side.example/mcp' }, keyring).ok, true)
    assert.deepEqual(addMcp(file, { name: 'x'.repeat(41), type: 'http', url: 'https://a.side.example/mcp' }, keyring).errors, ['名称不合规'])
    assert.deepEqual(addMcp(file, { name: '怪名字', type: 'http', url: 'https://a.side.example/mcp', headers: { '坏 名字': 'x' } }, keyring).errors, ['名称不合规'])
    assert.deepEqual(addMcp(file, { name: '换行', type: 'http', url: 'https://a.side.example/mcp', headers: { 'X-Key': 'a\nb' } }, keyring).errors, ['配置错误'])
    assert.deepEqual(addMcp(file, { name: '没网址', type: 'http', url: '' }, keyring).errors, ['网址未填写'])
    assert.equal(loadMcp(file).length, 2)
  } finally {
    done()
  }
})

test('网址里带钥匙参数（高德那种 ?key=…）：照收，钥匙加密存，明文网址里这一项留空，交给 dsh 时原样拼回去', () => {
  const { file, keyring, done } = fresh()
  try {
    const added = addMcp(file, { name: 'amap', type: 'http', url: 'https://mcp.side.example/mcp?key=qq-query-key-9&lang=zh' }, keyring)
    assert.equal(added.ok, true, JSON.stringify(added))
    assert.equal(readFileSync(file, 'utf8').includes('qq-query-key-9'), false)
    assert.equal(loadMcp(file)[0].url, 'https://mcp.side.example/mcp?key=&lang=zh')
    const tools = mcpToolsFor(loadMcp(file), keyring)
    assert.deepEqual(tools.servers, [{ type: 'http', name: 'amap', url: 'https://mcp.side.example/mcp?key=qq-query-key-9&lang=zh', headers: [] }])
    assert.deepEqual(tools.secrets, ['qq-query-key-9'])
  } finally {
    done()
  }
})

test('loadMcp 把夹带的字段洗掉，坏条目不要', () => {
  const { file, done } = fresh()
  try {
    writeFileSync(file, `${JSON.stringify({
      mcp: [
        { id: 'mcp-x', name: 'X', type: 'http', url: 'https://x.side.example/mcp', headers: {}, enabled: true, secret: KEY_A },
        { id: 'no-prefix', name: '坏', type: 'http', url: 'https://y.side.example/mcp' },
        '不是对象',
      ],
    })}\n`, 'utf8')
    const list = loadMcp(file)
    assert.equal(list.length, 1)
    assert.deepEqual(Object.keys(list[0]).sort(), ['enabled', 'headers', 'id', 'name', 'type', 'url'])
    assert.equal(JSON.stringify(list).includes(KEY_A), false)
  } finally {
    done()
  }
})

test('updateMcp 整条换成新的一份（钥匙一起换）；去掉所有请求头就删钥匙；开关只改 enabled；removeMcp 连钥匙一起删', () => {
  const { file, keyring, done } = fresh()
  try {
    addMcp(file, { name: 'GitHub', type: 'http', url: 'https://api.side.example/mcp', headers: { Authorization: KEY_A } }, keyring)
    const swapped = updateMcp(file, 'mcp-github', { name: 'GitHub', type: 'http', url: 'https://new.side.example/mcp', headers: { Authorization: KEY_B } }, keyring)
    assert.equal(swapped.ok, true)
    assert.equal(loadMcp(file)[0].url, 'https://new.side.example/mcp')
    assert.deepEqual(mcpServersFor(loadMcp(file), keyring)[0].headers, [{ name: 'Authorization', value: KEY_B }])
    assert.equal(setMcpEnabled(file, 'mcp-github', false).ok, true)
    assert.equal(loadMcp(file)[0].enabled, false)
    assert.equal(keyring.has('mcp-github'), true, '开关不动钥匙')
    assert.equal(updateMcp(file, 'mcp-github', { name: 'GitHub', type: 'http', url: 'https://new.side.example/mcp', enabled: false }, keyring).ok, true)
    assert.equal(keyring.has('mcp-github'), false)
    assert.equal(removeMcp(file, 'mcp-github', keyring).ok, true)
    assert.deepEqual(loadMcp(file), [])
    assert.equal(removeMcp(file, 'mcp-github', keyring).ok, false)
  } finally {
    done()
  }
})

// ─── 老条目照旧能用 ─────────────────────────────────────────

test('老条目（auth + transport，密文是那一把钥匙的原文）：读出来换成 dsh 的写法，交给 dsh 的跟以前一样', () => {
  const { file, keyring, done } = fresh()
  try {
    const old = [
      { id: 'mcp-github', name: 'GitHub', url: 'https://api.side.example/mcp', auth: { kind: 'header', name: 'Authorization' }, enabled: true },
      { id: 'mcp-search', name: '查资料', url: 'https://s.side.example/mcp?format=json', auth: { kind: 'query', name: 'api_key' }, enabled: true },
      { id: 'mcp-plain', name: '不用钥匙', url: 'https://p.side.example/mcp', auth: { kind: 'none', name: '' }, enabled: true },
      { id: 'mcp-local', name: '本地', transport: 'stdio', command: process.execPath, args: ['server.js'], env: { REGION: 'cn' }, auth: { kind: 'env', name: 'SEARCH_API_KEY' }, enabled: true },
    ]
    writeFileSync(file, `${JSON.stringify({ mcp: old }, null, 2)}\n`, 'utf8')
    keyring.save('mcp-github', KEY_A)
    keyring.save('mcp-search', KEY_B)
    keyring.save('mcp-local', 'local-key-77')
    const list = loadMcp(file)
    assert.deepEqual(list[0].headers, { Authorization: '' })
    assert.equal(list[3].type, 'stdio')
    const expect = [
      { type: 'http', name: 'github', url: 'https://api.side.example/mcp', headers: [{ name: 'Authorization', value: KEY_A }] },
      { type: 'http', name: 'search', url: `https://s.side.example/mcp?format=json&api_key=${KEY_B}`, headers: [] },
      { type: 'http', name: 'plain', url: 'https://p.side.example/mcp', headers: [] },
      { name: 'local', command: process.execPath, args: ['server.js'], env: [{ name: 'REGION', value: 'cn' }, { name: 'SEARCH_API_KEY', value: 'local-key-77' }] },
    ]
    assert.deepEqual(mcpServersFor(list, keyring), expect)
    // 别的条目存了一下（这里关掉再打开）：老条目原样留着，还能用
    setMcpEnabled(file, 'mcp-plain', false)
    setMcpEnabled(file, 'mcp-plain', true)
    assert.deepEqual(mcpServersFor(loadMcp(file), keyring), expect)
    // 改过一次就换成新存法：密文变成一段 JSON
    assert.equal(updateMcp(file, 'mcp-github', { name: 'GitHub', type: 'http', url: 'https://api.side.example/mcp', headers: { Authorization: KEY_A } }, keyring).ok, true)
    assert.deepEqual(JSON.parse(keyring.read('mcp-github')), { headers: { Authorization: KEY_A } })
    assert.equal('legacy' in loadMcp(file)[0], false)
    assert.deepEqual(mcpServersFor(loadMcp(file), keyring), expect)
  } finally {
    done()
  }
})

// ─── 粘贴解析 ───────────────────────────────────────────────

const ZHIPU = {
  mcpServers: {
    'web-search-prime': {
      type: 'streamableHttp',
      url: 'https://open.bigmodel.cn/api/mcp/web_search_prime/mcp',
      headers: { Authorization: 'Bearer YOUR_API_KEY' },
    },
  },
}

test('粘贴整段 mcpServers（智谱文档里那段）：原样收，请求头一个不少', () => {
  const out = parsePasted(JSON.stringify(ZHIPU, null, 2))
  assert.deepEqual(out.problems, [])
  assert.deepEqual(out.entries, [{
    name: 'web-search-prime',
    type: 'http',
    url: 'https://open.bigmodel.cn/api/mcp/web_search_prime/mcp',
    headers: { Authorization: 'Bearer YOUR_API_KEY' },
  }])
})

test('粘贴：好几个服务都收；streamable-http / http / 不写 type 都算网址型；serverUrl、httpUrl 也认', () => {
  const out = parsePasted(JSON.stringify({
    mcpServers: {
      github: { type: 'http', url: 'https://api.side.example/mcp', headers: { Authorization: `Bearer ${KEY_A}`, 'X-Org': 'side' } },
      gitlab: { serverUrl: 'https://gl.side.example/mcp', headers: { 'PRIVATE-TOKEN': KEY_B } },
      gemini: { httpUrl: 'https://g.side.example/mcp' },
      dash: { type: 'streamable-http', url: 'https://d.side.example/mcp' },
    },
  }))
  assert.deepEqual(out.problems, [])
  assert.deepEqual(out.entries.map((one) => [one.name, one.type, one.url]), [
    ['github', 'http', 'https://api.side.example/mcp'],
    ['gitlab', 'http', 'https://gl.side.example/mcp'],
    ['gemini', 'http', 'https://g.side.example/mcp'],
    ['dash', 'http', 'https://d.side.example/mcp'],
  ])
  assert.deepEqual(out.entries[0].headers, { Authorization: `Bearer ${KEY_A}`, 'X-Org': 'side' })
  assert.deepEqual(out.entries[1].headers, { 'PRIVATE-TOKEN': KEY_B })
})

test('粘贴其中一条 "名": {…}（前后没大括号、末尾带逗号）、VS Code 的 servers、只有一个服务的 {…} 都认', () => {
  const one = parsePasted(`"web-search-prime": ${JSON.stringify(ZHIPU.mcpServers['web-search-prime'])},`)
  assert.deepEqual(one.problems, [])
  assert.equal(one.entries[0].name, 'web-search-prime')
  assert.deepEqual(one.entries[0].headers, { Authorization: 'Bearer YOUR_API_KEY' })
  const named = parsePasted(JSON.stringify({ search: { url: 'https://s.side.example/mcp' } }))
  assert.deepEqual(named.entries.map((e) => e.name), ['search'])
  const vscode = parsePasted(JSON.stringify({ servers: { kb: { type: 'http', url: 'https://kb.side.example/mcp' } } }))
  assert.deepEqual(vscode.entries.map((e) => e.name), ['kb'])
  // 单个服务没名字：拿主机名先填上
  const bare = parsePasted(JSON.stringify({ url: 'https://one.side.example/mcp', headers: { 'X-Api-Key': 'xx-api-key-7' } }))
  assert.deepEqual(bare.entries, [{ name: 'one.side.example', type: 'http', url: 'https://one.side.example/mcp', headers: { 'X-Api-Key': 'xx-api-key-7' } }])
})

test('粘贴本机程序：程序找成完整路径，环境变量原样收（数字也收成字）；找不到的程序先照写的收下', () => {
  const out = parsePasted(JSON.stringify({
    mcpServers: {
      files: { command: process.execPath, args: ['server.js', '--root', 'C:\\docs'], env: { REGION: 'cn', SEARCH_API_KEY: 'ss-local-key-9', PORT: 3000 } },
      later: { type: 'stdio', command: 'sidemate-no-such-program-xyz', args: ['-y', 'pkg'] },
    },
  }))
  assert.deepEqual(out.problems, [])
  assert.deepEqual(out.entries, [
    { name: 'files', type: 'stdio', command: process.execPath, args: ['server.js', '--root', 'C:\\docs'], env: { REGION: 'cn', SEARCH_API_KEY: 'ss-local-key-9', PORT: '3000' } },
    { name: 'later', type: 'stdio', command: 'sidemate-no-such-program-xyz', args: ['-y', 'pkg'], env: {} },
  ])
})

test('粘贴出毛病说得清：不是 JSON、找不到服务、sse、不认识的 type、没网址、没程序', () => {
  assert.deepEqual(parsePasted('这不是配置'), { entries: [], problems: [{ name: '', message: 'JSON 格式不对', detail: 'not JSON' }] })
  assert.deepEqual(parsePasted('{"hello": "world"}').problems, [{ name: '', message: '没找到服务配置', detail: 'no server found' }])
  assert.deepEqual(parsePasted('{"mcpServers": {}}').problems, [{ name: '', message: '没找到服务配置', detail: 'no server found' }])
  const mixed = parsePasted(JSON.stringify({
    mcpServers: {
      old: { type: 'sse', url: 'https://o.side.example/sse' },
      ws: { type: 'websocket', url: 'wss://w.side.example' },
      broken: { type: 'http' },
      nocmd: { type: 'stdio' },
      good: { url: 'https://g.side.example/mcp' },
    },
  }))
  assert.deepEqual(mixed.entries.map((one) => one.name), ['good'], '好的那个照收')
  assert.deepEqual(mixed.problems.map((one) => [one.name, one.message]), [
    ['old', '还不支持 sse，请改用 streamableHttp 地址'],
    ['ws', '不认识的连接方式：websocket'],
    ['broken', '网址未填写'],
    ['nocmd', '程序未填写'],
  ])
})

// ─── 测试 ───────────────────────────────────────────────────

// 按顺序吐预设返回的假 fetch，同时记下每次请求的 url、headers 和 body
function fakeFetch(responses) {
  const calls = []
  const fetchImpl = async (url, options = {}) => {
    const index = calls.length
    calls.push({ url, headers: { ...(options.headers ?? {}) }, body: options.body })
    const next = responses[index]
    if (!next) throw new Error('no scripted response left')
    if (next.throw) throw new Error('cannot connect')
    if (next.hang) {
      return new Promise((_, reject) => {
        options.signal.addEventListener('abort', () => {
          const error = new Error('The operation was aborted')
          error.name = 'AbortError'
          reject(error)
        })
      })
    }
    return {
      ok: next.status >= 200 && next.status < 300,
      status: next.status,
      headers: { get: (name) => (next.headers ?? {})[String(name).toLowerCase()] ?? null },
      async text() { return next.body ?? '' },
    }
  }
  return { fetchImpl, calls }
}

const INIT_JSON = JSON.stringify({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'side', version: '1' } } })
const TOOLS_JSON = JSON.stringify({ jsonrpc: '2.0', id: 2, result: { tools: [{ name: 'search', description: '搜资料' }, { name: 'fetch', description: '' }] } })

test('probe：请求头照配置原样带上，后续请求带会话号和协议版本', async () => {
  const f = fakeFetch([
    { status: 200, headers: { 'content-type': 'application/json', 'mcp-session-id': 'sess-1' }, body: INIT_JSON },
    { status: 202, headers: { 'content-type': 'application/json' }, body: '' },
    { status: 200, headers: { 'content-type': 'application/json' }, body: TOOLS_JSON },
  ])
  const result = await probeMcp({ url: 'https://api.side.example/mcp', headers: { Authorization: `Bearer ${KEY_A}`, 'X-Org': 'side', '坏 名字': 'x' }, fetchImpl: f.fetchImpl })
  assert.deepEqual(result, { ok: true, tools: [{ name: 'search', description: '搜资料' }, { name: 'fetch', description: '' }], message: '已连接 2 个工具' })
  assert.equal(f.calls[0].headers.Accept, 'application/json, text/event-stream')
  assert.equal(f.calls[0].headers.Authorization, `Bearer ${KEY_A}`)
  assert.equal(f.calls[0].headers['X-Org'], 'side')
  assert.equal('坏 名字' in f.calls[0].headers, false, '名字不像样的请求头不发')
  assert.equal('Mcp-Session-Id' in f.calls[0].headers, false)
  assert.equal(f.calls[1].headers['Mcp-Session-Id'], 'sess-1')
  assert.equal(f.calls[1].headers['MCP-Protocol-Version'], '2025-06-18')
  assert.deepEqual(f.calls.map((one) => JSON.parse(one.body).method), ['initialize', 'notifications/initialized', 'tools/list'])
  assert.equal(JSON.stringify(result).includes(KEY_A), false)
})

test('probe：SSE 回包也解得开', async () => {
  const sse = (obj) => `event: message\ndata: ${JSON.stringify(obj)}\n\n`
  const f = fakeFetch([
    { status: 200, headers: { 'content-type': 'text/event-stream' }, body: sse({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-06-18', capabilities: {} } }) },
    { status: 202, headers: {}, body: '' },
    { status: 200, headers: { 'content-type': 'text/event-stream' }, body: `: 保持连接\ndata: 什么都不是\n\n${sse({ jsonrpc: '2.0', id: 2, result: { tools: [{ name: 'only', description: '只有一个' }] } })}` },
  ])
  const result = await probeMcp({ url: 'https://api.side.example/mcp', fetchImpl: f.fetchImpl })
  assert.deepEqual(result, { ok: true, tools: [{ name: 'only', description: '只有一个' }], message: '已连接 1 个工具' })
})

test('probe：401 / 403 钥匙不对、404 地址不对、连不上、超时、别的 HTTP 码都分得清，后面跟码', async () => {
  const run = (responses, extra = {}) => probeMcp({ url: 'https://api.side.example/mcp', fetchImpl: fakeFetch(responses).fetchImpl, ...extra })
  assert.deepEqual(await run([{ status: 401 }]), { ok: false, kind: 'key', code: 'Si401', status: 401, message: '密钥无效 · Si401 错误' })
  assert.equal((await run([{ status: 403 }])).kind, 'key')
  assert.deepEqual(await run([{ status: 404 }]), { ok: false, kind: 'address', code: 'Si404', status: 404, message: '地址无效 · Si404 错误' })
  assert.deepEqual(await run([{ throw: true }]), { ok: false, kind: 'network', code: 'Si601', status: 0, message: '连接失败 · Si601 错误' })
  assert.equal((await run([{ hang: true }], { timeoutMs: 80 })).kind, 'network')
  assert.deepEqual(await run([{ status: 500 }]), { ok: false, kind: 'other', code: 'Si500', status: 500, message: '连接失败 · Si500 错误' })
  // 回了 200 但不是工具服务：用设置自己的那个码（Si110）
  assert.deepEqual(await run([{ status: 200, headers: { 'content-type': 'application/json' }, body: '{"hello":"world"}' }]), { ok: false, kind: 'other', code: 'Si110', status: 0, message: '连接失败 · Si110 错误' })
})

test('probe：钥匙不对也回 200、正文写 {"code":401}（智谱就这样）：说「密钥无效」，不说连接失败', async () => {
  const body = JSON.stringify({ code: 401, msg: '令牌已过期或验证不正确', success: false })
  const result = await probeMcp({ url: 'https://open.bigmodel.cn/api/mcp/web_search_prime/mcp', headers: { Authorization: 'Bearer YOUR_API_KEY' }, fetchImpl: fakeFetch([{ status: 200, headers: { 'content-type': 'application/json' }, body }]).fetchImpl })
  assert.deepEqual(result, { ok: false, kind: 'key', code: 'Si401', status: 0, message: '密钥无效 · Si401 错误' })
  const rpc = JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: 403, message: 'forbidden' } })
  assert.equal((await probeMcp({ url: 'https://a.side.example/mcp', fetchImpl: fakeFetch([{ status: 200, headers: { 'content-type': 'application/json' }, body: rpc }]).fetchImpl })).kind, 'key')
})

test('probe：报错里不带网址，更不带钥匙和网址参数里的秘密', async () => {
  const net = await probeMcp({ url: 'https://api.side.example/mcp?api_key=qq-secret-key-1', fetchImpl: fakeFetch([{ throw: true }]).fetchImpl })
  assert.equal(net.message.includes('qq-secret-key-1'), false)
  assert.equal(net.message.includes('api_key'), false)
  assert.equal(net.message.includes('https://'), false)
})

// ─── 交给 dsh ───────────────────────────────────────────────

test('mcpServersFor：存的那份原样换成 ACP 的样子；停用的、钥匙读不出来的、校验不过的不进', () => {
  const { file, keyring, done } = fresh()
  try {
    addMcp(file, { name: 'GitHub', type: 'http', url: 'https://api.side.example/mcp', headers: { Authorization: KEY_A, 'X-Org': 'side' } }, keyring)
    addMcp(file, { name: 'plain', type: 'http', url: 'https://p.side.example/mcp' }, keyring)
    addMcp(file, { name: 'off', type: 'http', url: 'https://o.side.example/mcp', enabled: false }, keyring)
    // 有请求头、钥匙串里却没有（密文丢了）：不给
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    raw.mcp.push({ id: 'mcp-nokey', name: '没钥匙', type: 'http', url: 'https://n.side.example/mcp', headers: { Authorization: '' }, enabled: true })
    raw.mcp.push({ id: 'mcp-bad', name: '地址不对', type: 'http', url: 'ftp://b.side.example/mcp', headers: {}, enabled: true })
    writeFileSync(file, JSON.stringify(raw), 'utf8')
    const servers = mcpServersFor(loadMcp(file), keyring)
    assert.deepEqual(servers, [
      { type: 'http', name: 'github', url: 'https://api.side.example/mcp', headers: [{ name: 'Authorization', value: KEY_A }, { name: 'X-Org', value: 'side' }] },
      { type: 'http', name: 'plain', url: 'https://p.side.example/mcp', headers: [] },
    ])
    assert.deepEqual(mcpServersFor(loadMcp(file), null).map((one) => one.name), ['plain'], '没有钥匙串：不用钥匙的那条照给')
    assert.deepEqual(mcpServersFor([], keyring), [])
  } finally {
    done()
  }
})

test('mcpToolsFor：打码名单只放像钥匙的值（Authorization 连 Bearer 后半截、名字像钥匙的环境变量），普通值不盖', () => {
  const { file, keyring, done } = fresh()
  try {
    addMcp(file, { name: 'web', type: 'http', url: 'https://w.side.example/mcp?format=json', headers: { Authorization: `Bearer ${KEY_A}`, 'X-Region': 'cn-north' } }, keyring)
    addMcp(file, { name: 'local', type: 'stdio', command: process.execPath, args: ['server.js'], env: { REGION: 'cn-north', SEARCH_API_KEY: KEY_B } }, keyring)
    const tools = mcpToolsFor(loadMcp(file), keyring)
    assert.deepEqual(tools.secrets, [`Bearer ${KEY_A}`, KEY_A, KEY_B])
    assert.deepEqual(tools.servers[1], {
      name: 'local',
      command: process.execPath,
      args: ['server.js'],
      env: [{ name: 'REGION', value: 'cn-north' }, { name: 'SEARCH_API_KEY', value: KEY_B }],
    })
    assert.equal('type' in tools.servers[1], false, 'ACP 里本机程序型不带 type')
    assert.equal(readFileSync(file, 'utf8').includes(KEY_B), false, '环境变量的值也不进明文')
  } finally {
    done()
  }
})

// ─── 本机程序型（stdio） ─────────────────────────────────────

test('resolveCommand：完整路径看在不在；只给名字按 PATH 找（Windows 上按 PATHEXT 补后缀）；带目录的相对路径不认', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-cmd-'))
  try {
    const name = process.platform === 'win32' ? 'faketool.cmd' : 'faketool'
    writeFileSync(join(dir, name), 'echo hi\n', 'utf8')
    const env = { PATH: dir, PATHEXT: '.EXE;.CMD' }
    assert.equal(resolveCommand(process.execPath), process.execPath)
    assert.equal(resolveCommand(join(dir, 'nope.exe')), '')
    assert.equal(resolveCommand('faketool', env), join(dir, name))
    assert.equal(resolveCommand('nothere', env), '')
    assert.equal(resolveCommand('sub\\faketool', env), '')
    assert.equal(resolveCommand('', env), '')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('本机程序：找不到的程序名也能先存（测不通也能存），交给 dsh 时找不到就不带；带目录的相对路径不收', () => {
  const { file, keyring, done } = fresh()
  try {
    const later = addMcp(file, { name: 'later', type: 'stdio', command: 'sidemate-no-such-program-xyz', args: ['-y', 'pkg'] }, keyring)
    assert.equal(later.ok, true, JSON.stringify(later))
    assert.equal(loadMcp(file)[0].command, 'sidemate-no-such-program-xyz')
    assert.deepEqual(mcpServersFor(loadMcp(file), keyring), [], '找不到程序的这一轮不带')
    assert.deepEqual(addMcp(file, { name: 'rel', type: 'stdio', command: 'tools\\x.exe' }, keyring).errors, ['找不到这个程序 · Si109 错误'])
    assert.deepEqual(addMcp(file, { name: 'empty', type: 'stdio', command: '' }, keyring).errors, ['程序未填写'])
  } finally {
    done()
  }
})

test('probeLocalMcp：起本机程序走一遍 initialize / tools/list，环境变量照配置给它，测完收掉', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-stdio-'))
  try {
    const script = join(dir, 'fake-mcp.mjs')
    writeFileSync(script, [
      "import readline from 'node:readline'",
      "const rl = readline.createInterface({ input: process.stdin })",
      "const say = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n')",
      "rl.on('line', (line) => {",
      "  const msg = JSON.parse(line)",
      "  if (msg.method === 'initialize') say({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'fake', version: '1' } } })",
      "  if (msg.method === 'tools/list') say({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: process.env.FAKE_KEY === 'kk-1' && process.env.REGION === 'cn' ? 'with_key' : 'no_key', description: 'd' }] } })",
      "})",
      '',
    ].join('\n'), 'utf8')
    const ok = await probeLocalMcp({ command: process.execPath, args: [script], env: { FAKE_KEY: 'kk-1', REGION: 'cn' }, timeoutMs: 20000 })
    assert.equal(ok.ok, true, JSON.stringify(ok))
    assert.deepEqual(ok.tools.map((one) => one.name), ['with_key'])
    assert.equal(JSON.stringify(ok).includes('kk-1'), false, '钥匙不进返回值')
    const missing = await probeLocalMcp({ command: 'sidemate-no-such-program-xyz' })
    assert.equal(missing.ok, false)
    assert.equal(missing.code, 'Si109')
    // 起来了但不说 MCP 的程序：马上退出，算连接失败
    const quit = await probeLocalMcp({ command: process.execPath, args: ['-e', 'process.exit(0)'], timeoutMs: 20000 })
    assert.equal(quit.ok, false)
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
})
