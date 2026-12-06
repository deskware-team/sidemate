// 识别扫描件（OCR）、读打不开的网页这两个工具（app/abilities/deepseek-tools.mjs）：
// 上游用本机起的假服务，从 toolsRoute 到 JSON-RPC 到写 .识别.md 都走到；最后照
// test/abilities/mcp-e2e.test.mjs 的写法用真 dsh 起一轮，看模型那边收得到这两个工具，
// 交给 dsh 的文件里没有密钥明文。
import assert from 'node:assert/strict'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after, describe } from 'node:test'
import { register, stopToolsServer, toolsRoute, toolsRunTask } from '../../app/abilities/deepseek-tools.mjs'
import { defaults, normalizeEntry } from '../../app/models/catalog.mjs'
import { sidepassEntry } from '../../app/models/sidepass.mjs'
import { payloadLayout, runTask } from '../../app/dsh/index.mjs'
import { startFake } from '../dsh/fake-messages.mjs'
import { t } from '../../app/copy/copy.mjs'

const MODEL_KEY = 'sidemate-test-key'
const layout = payloadLayout()
const roots = []
const upstreams = []

function scratch(prefix) {
  const dir = mkdtempSync(join(process.env.BOXBOX_TMP_DIR || tmpdir(), prefix))
  roots.push(dir)
  return dir
}

after(async () => {
  await stopToolsServer()
  for (const one of upstreams) await one.close()
  // Windows 上刚收掉的 dsh 可能还占着临时目录里的文件：删不掉就留给系统清，不算测试失败
  for (const dir of roots) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    } catch {
      // 删不掉的临时目录不影响结果
    }
  }
})

// 假上游：OCR 和 Fetch 那两个接口，把收到的请求都记下来
function fakeUpstream({ ocr = null, fetchPage = null } = {}) {
  const hits = []
  const server = createServer((req, res) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      hits.push({
        url: req.url,
        method: req.method,
        auth: req.headers.authorization,
        device: req.headers['x-sidemate-device'],
        computer: req.headers['x-sidemate-computer'],
        client: req.headers['x-sidemate-client'],
        contentType: req.headers['content-type'] || '',
        raw: Buffer.concat(chunks).toString('utf8'),
      })
      const one = req.url === '/v1/tools/ocr'
        ? ocr ?? { status: 200, json: { id: 'x', object: 'ocr.result', created: 1, purpose: 'text_recognition', page_count: 2, pages: [{ index: 0, text: '第一页的字', finish_reason: 'stop' }, { index: 1, text: '第二页的字', finish_reason: 'stop' }], usage: {} } }
        : req.url === '/v1/tools/fetch'
          ? fetchPage ?? { status: 200, json: { title: '那篇的标题', content: '正文一大段' } }
          : null
      if (!one) {
        res.writeHead(404)
        res.end()
        return
      }
      res.writeHead(one.status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(one.json))
    })
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const entry = { hits, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((done) => server.close(() => done())) }
      upstreams.push(entry)
      resolve(entry)
    })
  })
}

// 对着登记出来的地址发一次 JSON-RPC（带 id 的那种）
async function rpc(url, method, params) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  const text = await res.text()
  let body = null
  try { body = text === '' ? null : JSON.parse(text) } catch { body = null }
  return { status: res.status, body }
}

const callTool = (one, name, args) => rpc(one.url, 'tools/call', { name, arguments: args }).then((back) => back.body.result)

// 在目录里递归找包含某段文字的文件（密钥有没有漏进交给 dsh 的文件里）
function filesContaining(root, needle) {
  const out = []
  const visit = (dir) => {
    let names = []
    try { names = readdirSync(dir) } catch { return }
    for (const name of names) {
      const full = join(dir, name)
      let info = null
      try { info = statSync(full) } catch { continue }
      if (info.isDirectory()) { visit(full); continue }
      if (info.size > 2_000_000) continue
      try {
        if (readFileSync(full, 'utf8').includes(needle)) out.push(full)
      } catch { /* 二进制文件读不了就跳过 */ }
    }
  }
  visit(root)
  return out
}

// ─── 走哪条线 ────────────────────────────────────────────

test('toolsRoute：跟默认模型走——通行证、DeepSeek、别的（不退）或没钥匙都不挂', () => {
  const withPass = () => ({ ...defaults(), entries: [...defaults().entries, normalizeEntry(sidepassEntry())] })
  const at = (entry, model) => ({ ...withPass(), default: { entry, model, effort: null } })
  const both = (id) => id === 'deepseek' || id === 'sidepass'
  assert.equal(toolsRoute({ catalog: at('sidepass', 'deepseek-flash'), hasKey: both }), 'sidepass')
  assert.equal(toolsRoute({ catalog: at('deepseek', 'deepseek-flash'), hasKey: both }), 'deepseek')
  // 自己配的别的模型当默认：不退回 DeepSeek / 通行证（跟联网搜索那条规矩不同）
  assert.equal(toolsRoute({ catalog: at('c-other', 'm1'), hasKey: both }), null)
  assert.equal(toolsRoute({ catalog: at('c-other', 'm1'), hasKey: (id) => id === 'sidepass' }), null)
  // 没那条线的钥匙：不挂
  assert.equal(toolsRoute({ catalog: at('deepseek', 'deepseek-flash'), hasKey: () => false }), null)
  assert.equal(toolsRoute({ catalog: at('sidepass', 'deepseek-flash'), hasKey: (id) => id === 'deepseek' }), null)
  // 没给 catalog / hasKey：不挂
  assert.equal(toolsRoute({}), null)
  assert.equal(toolsRoute({ catalog: at('deepseek', 'deepseek-flash') }), null)
})

// ─── 本机的小服务 ────────────────────────────────────────

test('服务只回 JSON：tools/list 给两个工具；未知令牌 404；GET 405；通知回 202', async () => {
  const one = await register({ workspace: scratch('sidemate-dt-ws-list-'), base: (await fakeUpstream()).url, key: 'sk-test-ocr', headers: {} })
  try {
    assert.match(one.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp\/[0-9a-f]+$/)
    assert.deepEqual(one.server, { type: 'http', name: 'sidemate-tools', url: one.url, headers: [] })
    assert.deepEqual(one.secrets, [one.url.slice(one.url.lastIndexOf('/') + 1)])
    const init = await rpc(one.url, 'initialize', { protocolVersion: '2025-06-18' })
    assert.equal(init.status, 200)
    assert.equal(init.body.result.protocolVersion, '2025-06-18')
    const list = await rpc(one.url, 'tools/list', {})
    assert.equal(list.status, 200)
    assert.deepEqual(list.body.result.tools.map((tool) => tool.name), ['read_scanned_file', 'fetch_blocked_page'])
    assert.equal(list.body.result.tools.every((tool) => typeof tool.description === 'string' && tool.inputSchema?.required?.length === 1), true)
    // 通知（不带 id）：202
    const note = await fetch(one.url, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) })
    assert.equal(note.status, 202)
    // 推送那条流不开：GET 405
    assert.equal((await fetch(one.url)).status, 405)
    // 令牌不认识：404
    assert.equal((await rpc(`${one.url.slice(0, one.url.lastIndexOf('/'))}/deadbeef`, 'tools/list', {})).status, 404)
  } finally {
    one.drop()
  }
})

test('注销后令牌就失效了', async () => {
  const one = await register({ workspace: scratch('sidemate-dt-ws-drop-'), base: (await fakeUpstream()).url, key: 'sk-test-ocr', headers: {} })
  assert.equal((await rpc(one.url, 'tools/list', {})).status, 200)
  one.drop()
  assert.equal((await rpc(one.url, 'tools/list', {})).status, 404)
})

test('同一条对话每轮地址不变（dsh 不用关了会话再接）；两轮之间照样 404；同时开着的两轮不共用', async () => {
  const ws = scratch('sidemate-dt-ws-same-')
  const base = (await fakeUpstream()).url
  const first = await register({ workspace: ws, base, key: 'sk-test-ocr', headers: {} })
  first.drop()
  assert.equal((await rpc(first.url, 'tools/list', {})).status, 404)
  const second = await register({ workspace: ws, base, key: 'sk-test-ocr', headers: {} })
  const busy = await register({ workspace: ws, base, key: 'sk-test-ocr', headers: {} })
  try {
    assert.equal(second.url, first.url)
    assert.equal((await rpc(second.url, 'tools/list', {})).status, 200)
    assert.notEqual(busy.url, second.url)
  } finally {
    busy.drop()
    second.drop()
  }
})

test('停下（注销）时还在路上的识别一起掐掉：很快回来，不写 .识别.md', async () => {
  const ws = scratch('sidemate-dt-ws-stop-')
  writeFileSync(join(ws, 'scan.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  // 上游收了请求就一直不回
  const hang = createServer(() => {})
  await new Promise((resolve) => hang.listen(0, '127.0.0.1', resolve))
  const one = await register({ workspace: ws, base: `http://127.0.0.1:${hang.address().port}`, key: 'sk-test-ocr', headers: {} })
  try {
    const started = Date.now()
    const pending = callTool(one, 'read_scanned_file', { path: 'scan.png' })
    await new Promise((resolve) => setTimeout(resolve, 300))
    one.drop()
    const back = await pending
    assert.equal(back.isError, true)
    assert.ok(Date.now() - started < 10_000, `took ${Date.now() - started}ms`)
    assert.deepEqual(readdirSync(ws).filter((name) => name.endsWith('.md')), [])
  } finally {
    hang.closeAllConnections()
    await new Promise((resolve) => hang.close(resolve))
  }
})

// ─── read_scanned_file ───────────────────────────────────

test('read_scanned_file：出工作区和不认的类型拒；正常时上游收到 multipart、带钥匙和通行证的头，写出 .识别.md', async () => {
  const ws = scratch('sidemate-dt-ws-ocr-')
  writeFileSync(join(ws, '扫描件.pdf'), Buffer.from('%PDF-1.4 fake scan'))
  writeFileSync(join(ws, '笔记.txt'), 'abc')
  const up = await fakeUpstream()
  const heads = { 'X-Sidemate-Device': 'dev-12345678', 'X-Sidemate-Computer': 'PC', 'X-Sidemate-Client': '0.4.3' }
  const one = await register({ workspace: ws, base: up.url, key: 'sk-test-ocr', headers: heads })
  try {
    // 工作区外的：拒
    const outside = await callTool(one, 'read_scanned_file', { path: join(scratch('sidemate-dt-out-'), '别的.pdf') })
    assert.equal(outside.isError, true)
    assert.match(outside.content[0].text, /工作区/)
    // 不认的类型：拒
    const badType = await callTool(one, 'read_scanned_file', { path: '笔记.txt' })
    assert.equal(badType.isError, true)
    assert.match(badType.content[0].text, /pdf/)
    // 正常：回页数和路径，字也带上
    const ok = await callTool(one, 'read_scanned_file', { path: '扫描件.pdf' })
    assert.equal(ok.isError, undefined)
    assert.match(ok.content[0].text, /^已识别 2 页，存到 扫描件\.pdf\.识别\.md/)
    assert.ok(ok.content[0].text.includes('第一页的字'), JSON.stringify(ok.content[0].text))
    // 各页按顺序拼起来，存回同一个目录
    assert.equal(readFileSync(join(ws, '扫描件.pdf.识别.md'), 'utf8'), '第一页的字\n\n第二页的字')
    // 上游收到 multipart（purpose + file），带 Bearer 钥匙和通行证那三个头
    assert.equal(up.hits.length, 1, JSON.stringify(up.hits))
    const hit = up.hits[0]
    assert.equal(hit.url, '/v1/tools/ocr')
    assert.equal(hit.method, 'POST')
    assert.equal(hit.auth, 'Bearer sk-test-ocr')
    assert.equal(hit.device, 'dev-12345678')
    assert.equal(hit.computer, 'PC')
    assert.equal(hit.client, '0.4.3')
    assert.match(hit.contentType, /^multipart\/form-data; boundary=/)
    assert.ok(hit.raw.includes('name="purpose"'))
    assert.ok(hit.raw.includes('text_recognition'))
    assert.ok(hit.raw.includes('name="file"'))
    assert.ok(hit.raw.includes('%PDF-1.4 fake scan'))
  } finally {
    one.drop()
  }
})

// ─── fetch_blocked_page ──────────────────────────────────

test('fetch_blocked_page：正常回标题和正文；坏网址拒；上游 402 回 isError 和中文', async () => {
  const ws = scratch('sidemate-dt-ws-fetch-')
  const up = await fakeUpstream()
  const upNoQuota = await fakeUpstream({ fetchPage: { status: 402, json: { error: { message: 'quota exceeded' } } } })
  const one = await register({ workspace: ws, base: up.url, key: 'sk-test-ocr', headers: {} })
  const two = await register({ workspace: ws, base: upNoQuota.url, key: 'sk-test-ocr', headers: {} })
  try {
    // 正常：标题 + 正文
    const ok = await callTool(one, 'fetch_blocked_page', { url: 'https://example.com/a' })
    assert.equal(ok.isError, undefined)
    assert.ok(ok.content[0].text.startsWith('那篇的标题\n\n'), JSON.stringify(ok.content[0].text))
    assert.ok(ok.content[0].text.includes('正文一大段'))
    assert.equal(up.hits.length, 1)
    assert.equal(up.hits[0].url, '/v1/tools/fetch')
    assert.equal(up.hits[0].auth, 'Bearer sk-test-ocr')
    assert.ok(up.hits[0].raw.includes('https://example.com/a'))
    // 坏网址：拒
    const bad = await callTool(one, 'fetch_blocked_page', { url: 'ftp://example.com/a' })
    assert.equal(bad.isError, true)
    assert.match(bad.content[0].text, /http/)
    // 上游 402：isError + 一句中文
    const quota = await callTool(two, 'fetch_blocked_page', { url: 'https://example.com/a' })
    assert.equal(quota.isError, true)
    assert.match(quota.content[0].text, /额度/)
  } finally {
    one.drop()
    two.drop()
  }
})

test('fetch_blocked_page：上游抓不到回 404，给模型的话是「读不到、不代表被删」，不转上游的状态码（知乎实测模型说成了被删）', async () => {
  const ws = scratch('sidemate-dt-ws-fetch404-')
  const up = await fakeUpstream({ fetchPage: { status: 404, json: { error: { message: 'failed to fetch URL' } } } })
  const one = await register({ workspace: ws, base: up.url, key: 'sk-test-ocr', headers: {} })
  try {
    const back = await callTool(one, 'fetch_blocked_page', { url: 'https://zhuanlan.zhihu.com/p/1' })
    assert.equal(back.isError, true)
    assert.equal(back.content[0].text, t('deskTools.fetchFailed'))
    assert.doesNotMatch(back.content[0].text, /404/)
  } finally {
    one.drop()
  }
})

// ─── 包进任务那一层 ─────────────────────────────

test('toolsRunTask：并进 mcpServers，收场时注销；出错不让任务起不来；先停下就不起', async () => {
  const ws = scratch('sidemate-dt-ws-wrap-')
  const keyring = { read: (id) => (id === 'deepseek' ? 'sk-wrap-key' : null) }
  const catalog = { ...defaults(), default: { entry: 'deepseek', model: 'deepseek-flash', effort: null } }
  // 假的 runTask：记下收到的选项，done 由测试自己收场
  const stub = () => {
    let finish = null
    let tell = null
    const started = new Promise((ok) => { tell = ok })
    const handle = {
      done: new Promise((ok) => { finish = ok }),
      sessionId: 's1',
      cancel: () => {},
      steer: () => {},
      answerPermission: () => {},
    }
    const runTask = (options) => { tell(options); return handle }
    return { runTask, started, finish }
  }

  // 正常：外部工具那几条还在，这一条排在后面；收场后令牌注销
  const one = stub()
  const run = toolsRunTask(one.runTask, { catalog: () => catalog, keyring: () => keyring, log: () => {} })
  const handle = run({ taskId: 't1', workspace: ws, mcpServers: [{ type: 'http', name: 'keep', url: 'https://k.example/mcp', headers: [] }], mcpSecrets: ['keep-key'], onEvent: () => {} })
  const options = await one.started
  assert.equal(options.mcpServers.length, 2, '原有那几条还在，多出这一条')
  assert.equal(options.mcpServers[0].name, 'keep')
  assert.equal(options.mcpServers[1].name, 'sidemate-tools')
  assert.match(options.mcpServers[1].url, /^http:\/\/127\.0\.0\.1:\d+\/mcp\/[0-9a-f]+$/)
  assert.deepEqual(options.mcpServers[1].headers, [])
  assert.equal(options.mcpSecrets.length, 2, '令牌进了打码名单')
  assert.equal((await rpc(options.mcpServers[1].url, 'tools/list', {})).status, 200)
  one.finish({ type: 'end', taskId: 't1', at: 1, status: 'done' })
  assert.equal((await handle.done).status, 'done')
  assert.equal((await rpc(options.mcpServers[1].url, 'tools/list', {})).status, 404, '收场了：令牌注销')

  // 算不动（这边出错）：照原来跑，只记一句不带钥匙的日志
  const two = stub()
  const logs = []
  const bad = toolsRunTask(two.runTask, {
    catalog: () => { throw new Error('清单读不出来') },
    keyring: () => keyring,
    log: (line) => logs.push(line),
  })
  const handle2 = bad({ taskId: 't2', workspace: ws, mcpServers: ['keep-me'], mcpSecrets: [], onEvent: () => {} })
  const options2 = await two.started
  assert.deepEqual(options2.mcpServers, ['keep-me'], '出错就不挂，任务照常跑')
  assert.equal(logs.length, 1)
  assert.equal(logs[0].includes('sk-wrap-key'), false, '日志里不带钥匙')
  two.finish({ type: 'end', taskId: 't2', at: 1, status: 'done' })
  assert.equal((await handle2.done).status, 'done')

  // 句柄先交出去，登记慢一拍：这中间停下就一次 runTask 都不起
  const three = stub()
  const events = []
  const run3 = toolsRunTask(three.runTask, { catalog: () => catalog, keyring: () => keyring, log: () => {} })
  const handle3 = run3({ taskId: 't3', workspace: ws, mcpServers: [], mcpSecrets: [], onEvent: (event) => events.push(event) })
  handle3.cancel()
  assert.equal((await handle3.done).status, 'cancelled')
  assert.equal(events.some((event) => event.type === 'end' && event.status === 'cancelled'), true)
  let started3 = false
  await Promise.race([three.started.then(() => { started3 = true }), new Promise((ok) => setTimeout(ok, 200))])
  assert.equal(started3, false, '停下在先：不起 runTask')
})

// ─── 交给 dsh（要真 dsh：没打 payload 的 CI 就跳过） ───────

function ensureNode() {
  if (existsSync(layout.node)) return
  mkdirSync(join(layout.root, 'node'), { recursive: true })
  copyFileSync(process.execPath, layout.node)
  chmodSync(layout.node, 0o755)
}

const skip = existsSync(layout.dsh) ? false : '没有随包 dsh（npm run payload）'

describe('这两个工具交给 dsh', { concurrency: 1, skip }, () => {
  test('默认模型是 DeepSeek：模型那边看得到两个工具；交给 dsh 的文件里找不到密钥明文', { timeout: 180_000 }, async () => {
    ensureNode()
    // 走哪条线跟默认模型走：这条线路用 DeepSeek 那把钥匙转发（这轮模型只回一句话，不会真去调上游）
    const OCR_KEY = 'ocr-e2e-test-key'
    const catalog = { ...defaults(), default: { entry: 'deepseek', model: 'deepseek-flash', effort: null } }
    const keyring = { read: (id) => (id === 'deepseek' ? OCR_KEY : null) }
    assert.equal(toolsRoute({ catalog, hasKey: (id) => id === 'deepseek' }), 'deepseek')
    // 跟任务窗同一个包法：toolsRunTask 包 runTask，mcpServers 里多出这一条
    const run = toolsRunTask(runTask, { catalog: () => catalog, keyring: () => keyring, log: () => {} })
    const fake = await startFake({ expectKey: MODEL_KEY, respond: () => ({ kind: 'text', text: '好了' }) })
    try {
      const events = []
      const workspace = scratch('sidemate-dt-ws-e2e-')
      const lowRoot = scratch('sidemate-dt-low-')
      const handle = run({
        taskId: 'deepseek-tools-e2e',
        apiKey: MODEL_KEY,
        baseUrl: fake.url,
        prompt: '说一声好了',
        workspace,
        lowRoot,
        mcpServers: [],
        mcpSecrets: [],
        onEvent: (event) => events.push(event),
      })
      const end = await handle.done
      assert.equal(end.status, 'done', JSON.stringify(events.map((event) => event.type)))
      assert.equal(events.some((event) => event.type === 'mcp-config-failed'), false, '这一轮带上了这两个工具')
      const tools = (fake.calls[0]?.tools || []).map((one) => one?.name ?? one?.function?.name)
      assert.equal(tools.includes('mcp__sidemate-tools__read_scanned_file'), true, JSON.stringify(tools))
      assert.equal(tools.includes('mcp__sidemate-tools__fetch_blocked_page'), true, JSON.stringify(tools))
      // 钥匙只在主进程内存里转发，不进交给 dsh 的文件（dsh 的家、补丁、日志都在 lowRoot 下）
      assert.deepEqual(filesContaining(lowRoot, OCR_KEY), [])
    } finally {
      await fake.close()
    }
  })
})
