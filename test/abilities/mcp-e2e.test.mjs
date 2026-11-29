// 从头走到尾验外部工具服务（11-29：直接拿 dsh 的配置方式来）：
// 本机起一个要 Authorization: Bearer test 的 Streamable HTTP 服务，照服务商给的那种 mcpServers 配置粘进来，
// 走桌伴自己的那几步（粘贴解析 → 测试 → 保存 → 起任务前算给 dsh 的那份），再用真 dsh 跑一轮：
//   钥匙对：测试说「已连接 1 个工具」，存下的明文里没有钥匙，交给 dsh 的那份带着请求头，模型那边看得到这个工具；
//   钥匙错：测试说「密钥无效 · Si401 错误」，照样能存（那一行写「没测通，先存下了」），
//          带着它起任务也不会整轮挂掉（以前 dsh 只回一句 Internal error，任务直接报错），只是这一轮没带上它。
import assert from 'node:assert/strict'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after, describe } from 'node:test'
import { abilityFiles, abilitiesForTask } from '../../app/abilities/launch.mjs'
import { parsePasted } from '../../app/abilities/mcp-paste.mjs'
import { abilitiesView, probeForm, saveMcpForm } from '../../app/settings/abilities.mjs'
import { createKeyring } from '../../app/models/keys.mjs'
import { payloadLayout, runTask } from '../../app/dsh/index.mjs'
import { startFake } from '../dsh/fake-messages.mjs'

const MODEL_KEY = 'sidemate-test-key'
const layout = payloadLayout()
const roots = []
const servers = []

function scratch(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  roots.push(dir)
  return dir
}

function ensureNode() {
  if (existsSync(layout.node)) return
  mkdirSync(join(layout.root, 'node'), { recursive: true })
  copyFileSync(process.execPath, layout.node)
  chmodSync(layout.node, 0o755)
}

// 假加密：异或一下，走真的钥匙串代码（密文存在 mcp.json 那一条上）
function xorKeyring(root) {
  const flip = (buf) => Buffer.from(Buffer.from(buf).map((one) => one ^ 0x5a))
  return createKeyring({ root, crypto: { available: () => true, encrypt: (text) => flip(Buffer.from(text, 'utf8')), decrypt: (buf) => flip(buf).toString('utf8') } })
}

// 最小的 Streamable HTTP 工具服务：只认 Authorization: Bearer test，会 initialize 和 tools/list
function bearerMcp() {
  const hits = []
  const server = createServer((req, res) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      hits.push({ method: req.method, auth: req.headers.authorization })
      if (req.headers.authorization !== 'Bearer test') {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'unauthorized' }))
        return
      }
      // 服务端往客户端推的那条流：这里不开，405 是允许的
      if (req.method !== 'POST') {
        res.writeHead(405)
        res.end()
        return
      }
      let msg = {}
      try {
        msg = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      } catch {
        msg = {}
      }
      if (msg.id === undefined) {
        res.writeHead(202)
        res.end()
        return
      }
      const result = msg.method === 'initialize'
        ? { protocolVersion: msg.params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'bearer-mcp', version: '1.0.0' } }
        : msg.method === 'tools/list'
          ? { tools: [{ name: 'web_search', description: '搜网页', inputSchema: { type: 'object', properties: { q: { type: 'string' } } } }] }
          : {}
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }))
    })
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const entry = { hits, url: `http://127.0.0.1:${server.address().port}/mcp`, close: () => new Promise((done) => server.close(() => done())) }
      servers.push(entry)
      resolve(entry)
    })
  })
}

// 服务商给的那种配置（跟智谱文档里那段一个样），只是网址换成本机这个服务
function providerConfig(url, key) {
  return JSON.stringify({ mcpServers: { 'web-search-prime': { type: 'streamableHttp', url, headers: { Authorization: `Bearer ${key}` } } } }, null, 2)
}

// 页面把粘贴出来的一个服务换成交给主进程的那份（跟 abilities-view.js 的 entryForm 一样）
function formOf(entry) {
  return { id: '', name: entry.name, enabled: true, type: 'http', url: entry.url, headers: Object.entries(entry.headers).map(([name, value]) => ({ name, value })) }
}

after(async () => {
  for (const one of servers) await one.close()
  // Windows 上刚收掉的 dsh 可能还占着临时目录里的文件：删不掉就留给系统清，不算测试失败
  for (const dir of roots) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    } catch {
      // 删不掉的临时目录不影响结果
    }
  }
})

// 要真 dsh：没打 payload（公开仓的 CI 就没有）就跳过
const skip = existsSync(layout.dsh) ? false : '没有随包 dsh（npm run payload）'

describe('外部工具服务从粘贴到 dsh', { concurrency: 1, skip }, () => {
  test('钥匙对：测试报几个工具，存下的明文里没钥匙，交给 dsh 的那份带着请求头，模型那边有这个工具', { timeout: 180_000 }, async () => {
    ensureNode()
    const mcp = await bearerMcp()
    const desk = scratch('sidemate-mcp-e2e-desk-')
    const files = abilityFiles({ repo: scratch('sidemate-mcp-e2e-repo-'), deskRoot: desk })
    const keyring = xorKeyring(desk)

    const parsed = parsePasted(providerConfig(mcp.url, 'test'))
    assert.deepEqual(parsed.problems, [])
    const form = formOf(parsed.entries[0])
    const probed = await probeForm(files.mcpFile, form, keyring)
    assert.equal(probed.ok, true, JSON.stringify(probed))
    assert.equal(probed.message, '已连接 1 个工具')
    assert.deepEqual(probed.tools.map((one) => one.name), ['web_search'])

    const saved = saveMcpForm(files.mcpFile, form, { ok: true, tools: ['web_search'], message: probed.message }, keyring)
    assert.equal(saved.ok, true, JSON.stringify(saved))
    assert.equal(readFileSync(files.mcpFile, 'utf8').includes('Bearer test'), false, '明文里没有钥匙')
    assert.equal(abilitiesView(files).mcp[0].note, '已连接 1 个工具')

    // 起任务前算给 dsh 的那份：就是服务商配置里的那几样，请求头原样带着
    const picked = abilitiesForTask({ files, keyring })
    assert.deepEqual(picked.mcpServers, [{ type: 'http', name: 'web-search-prime', url: mcp.url, headers: [{ name: 'Authorization', value: 'Bearer test' }] }])

    const fake = await startFake({ expectKey: MODEL_KEY, respond: () => ({ kind: 'text', text: '好了' }) })
    try {
      const events = []
      const handle = runTask({
        taskId: 'mcp-e2e-ok',
        apiKey: MODEL_KEY,
        baseUrl: fake.url,
        prompt: '说一声好了',
        workspace: scratch('sidemate-mcp-e2e-ws-'),
        lowRoot: scratch('sidemate-mcp-e2e-low-'),
        mcpServers: picked.mcpServers,
        mcpSecrets: picked.mcpSecrets,
        onEvent: (event) => events.push(event),
      })
      const end = await handle.done
      assert.equal(end.status, 'done', JSON.stringify(events.map((event) => event.type)))
      assert.equal(events.some((event) => event.type === 'mcp-config-failed'), false)
      const tools = (fake.calls[0]?.tools || []).map((one) => one?.name ?? one?.function?.name)
      assert.equal(tools.includes('mcp__web-search-prime__web_search'), true, JSON.stringify(tools))
      // dsh 真的带着这个请求头去连了
      const posts = mcp.hits.filter((one) => one.method === 'POST')
      assert.ok(posts.length >= 2, JSON.stringify(mcp.hits))
      assert.equal(posts.every((one) => one.auth === 'Bearer test'), true, JSON.stringify(posts))
    } finally {
      await fake.close()
    }
  })

  test('钥匙错：测试说「密钥无效」，照样能存；带着它起任务不整轮挂掉，只是这一轮没带上它', { timeout: 180_000 }, async () => {
    ensureNode()
    const mcp = await bearerMcp()
    const desk = scratch('sidemate-mcp-e2e-desk-')
    const files = abilityFiles({ repo: scratch('sidemate-mcp-e2e-repo-'), deskRoot: desk })
    const keyring = xorKeyring(desk)

    const form = formOf(parsePasted(providerConfig(mcp.url, 'YOUR_API_KEY')).entries[0])
    const probed = await probeForm(files.mcpFile, form, keyring)
    assert.equal(probed.ok, false)
    assert.equal(probed.message, '密钥无效 · Si401 错误')

    const saved = saveMcpForm(files.mcpFile, form, { ok: false, tools: [], message: probed.message }, keyring)
    assert.equal(saved.ok, true, '没测通也能存')
    assert.equal(abilitiesView(files).mcp[0].note, '没测通，先存下了')
    const picked = abilitiesForTask({ files, keyring })
    assert.deepEqual(picked.mcpServers[0].headers, [{ name: 'Authorization', value: 'Bearer YOUR_API_KEY' }])

    const fake = await startFake({ expectKey: MODEL_KEY, respond: () => ({ kind: 'text', text: '好了' }) })
    try {
      const events = []
      const handle = runTask({
        taskId: 'mcp-e2e-bad',
        apiKey: MODEL_KEY,
        baseUrl: fake.url,
        prompt: '说一声好了',
        workspace: scratch('sidemate-mcp-e2e-ws-'),
        lowRoot: scratch('sidemate-mcp-e2e-low-'),
        mcpServers: picked.mcpServers,
        mcpSecrets: picked.mcpSecrets,
        onEvent: (event) => events.push(event),
      })
      const end = await handle.done
      assert.equal(end.status, 'done', JSON.stringify(events))
      assert.equal(events.some((event) => event.type === 'mcp-config-failed'), true, '任务窗里说一句这一轮没带上')
      assert.ok(fake.calls.length >= 1, '模型照样收到请求')
      const tools = (fake.calls[0].tools || []).map((one) => one?.name ?? one?.function?.name)
      assert.equal(tools.some((name) => String(name).startsWith('mcp__')), false, JSON.stringify(tools))
      assert.equal(mcp.hits.some((one) => one.auth === 'Bearer YOUR_API_KEY'), true, 'dsh 带着这个请求头去连过')
    } finally {
      await fake.close()
    }
  })
})
