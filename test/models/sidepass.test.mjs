import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { addCustom, defaults, normalizeEntry, saveCatalog } from '../../app/models/catalog.mjs'
import { globalPatchTexts } from '../../app/models/global.mjs'
import { envName } from '../../app/models/keys.mjs'
import { isSidepass, normalizeCode, sidepassEntry, sidepassSearch, SIDEPASS_SEARCH_BASE_URL } from '../../app/models/sidepass.mjs'

const withPass = () => ({ ...defaults(), entries: [...defaults().entries, normalizeEntry(sidepassEntry())] })

test('通行证是一条固定 id 的自定义条目，读进清单不丢 pass 标记', () => {
  const entry = normalizeEntry(sidepassEntry())
  assert.equal(entry.kind, 'custom')
  assert.equal(entry.protocol, 'anthropic')
  assert.equal(entry.baseUrl, 'https://api.deskware.cn')
  assert.equal(isSidepass(entry), true)
  // 用户自己加的、碰巧叫 sidepass 的自定义条目不算
  assert.equal(isSidepass({ id: 'sidepass', kind: 'custom' }), false)
})

test('联网搜索跟着默认模型走：选通行证走通行证，选 DeepSeek 走 DeepSeek，选别的先 DeepSeek 再通行证', async () => {
  const { searchRoute } = await import('../../app/models/sidepass.mjs')
  const both = (id) => id === 'deepseek' || id === 'sidepass'
  const at = (entry, model) => ({ ...withPass(), default: { entry, model, effort: null } })
  // 两样都有：默认是通行证 → 通行证；默认是 DeepSeek → DeepSeek
  assert.equal(searchRoute({ catalog: at('sidepass', 'deepseek-flash'), hasKey: both }), 'sidepass')
  assert.deepEqual(sidepassSearch({ catalog: at('sidepass', 'deepseek-flash'), hasKey: both }), { baseUrl: SIDEPASS_SEARCH_BASE_URL, apiKeyEnv: envName('sidepass') })
  assert.equal(searchRoute({ catalog: at('deepseek', 'deepseek-v4-flash'), hasKey: both }), 'deepseek')
  assert.equal(sidepassSearch({ catalog: at('deepseek', 'deepseek-v4-flash'), hasKey: both }), null)
  // 默认是自定义：有 DeepSeek 密钥走 DeepSeek，没有、登着通行证走通行证，都没有就搜不了
  assert.equal(searchRoute({ catalog: at('c-qwen', 'x'), hasKey: both }), 'deepseek')
  assert.equal(searchRoute({ catalog: at('c-qwen', 'x'), hasKey: (id) => id === 'sidepass' }), 'sidepass')
  assert.equal(searchRoute({ catalog: at('c-qwen', 'x'), hasKey: () => false }), null)
  // 默认写着通行证、码却没了（退出一半）：有 DeepSeek 就走 DeepSeek
  assert.equal(searchRoute({ catalog: at('sidepass', 'deepseek-flash'), hasKey: (id) => id === 'deepseek' }), 'deepseek')
})

test('搜索走不走 sidemate 服务器', () => {
  const catalog = withPass()
  // 只有通行证：走服务器，钥匙用通行证那把
  assert.deepEqual(sidepassSearch({ catalog, hasKey: (id) => id === 'sidepass' }), { baseUrl: SIDEPASS_SEARCH_BASE_URL, apiKeyEnv: envName('sidepass') })
  // 自己有 DeepSeek 钥匙：照旧，不配
  assert.equal(sidepassSearch({ catalog, hasKey: () => true }), null)
  // 条目在、码没了（退出一半）：不配
  assert.equal(sidepassSearch({ catalog, hasKey: () => false }), null)
  // 没登通行证：不配
  assert.equal(sidepassSearch({ catalog: defaults(), hasKey: (id) => id === 'sidepass' }), null)
})

test('全局配置里多一行搜索地址；环境变量配了的照环境变量', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sidepass-'))
  try {
    const files = { catalog: join(dir, 'model.json') }
    saveCatalog(files.catalog, withPass())
    const keyring = { has: (id) => id === 'sidepass', read: (id) => (id === 'sidepass' ? 'sk-test' : ''), env: () => ({}), list: () => ['sidepass'] }
    const texts = globalPatchTexts({ files, keyring })
    const search = texts.find((one) => one.includes('web-deepseek-api'))
    assert.ok(search, '应该有搜索那一行')
    assert.match(search, /searchBaseURL: "https:\/\/api\.deskware\.cn\/v1\/tools"/)
    assert.match(search, new RegExp(`searchApiKeyEnv: "${envName('sidepass')}"`))
    const own = globalPatchTexts({ files, keyring, search: { baseUrl: 'https://search.example/v1/tools', apiKeyEnv: '' } }).find((one) => one.includes('web-deepseek-api'))
    assert.match(own, /search\.example/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('退出了通行证：dsh 配置里留一个 sidepass 空壳（老会话接得上），壳不指服务器、不带请求头；登着时不重复', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sidepass-'))
  try {
    const files = { catalog: join(dir, 'model.json') }
    const keyring = { has: () => false, read: () => '', env: () => ({}), list: () => [] }
    saveCatalog(files.catalog, defaults())
    const out = globalPatchTexts({ files, keyring, passHeaders: { 'X-Sidemate-Device': 'dev-1' } }).join('\n')
    assert.match(out, /^ {6}sidepass:$/m)
    assert.match(out, /baseURL: "http:\/\/127\.0\.0\.1:9"/)
    assert.doesNotMatch(out, /api\.deskware\.cn/)
    assert.doesNotMatch(out, /X-Sidemate-Device/)
    saveCatalog(files.catalog, withPass())
    const logged = globalPatchTexts({ files, keyring }).join('\n')
    assert.equal(logged.match(/^ {6}sidepass:$/gm).length, 1)
    assert.doesNotMatch(logged, /127\.0\.0\.1:9/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('调网关都带上是哪台电脑：搜索地址里写设备号；配置里每一处 api.deskware.cn 不是带请求头就是地址里有设备号', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sidepass-'))
  try {
    const files = { catalog: join(dir, 'model.json') }
    saveCatalog(files.catalog, withPass())
    const keyring = { has: (id) => id === 'sidepass', read: (id) => (id === 'sidepass' ? 'sk-test' : ''), env: () => ({}), list: () => ['sidepass'] }
    const device = 'a1b2c3d4-0000-4000-8000-000000000001'
    const passHeaders = { 'X-Sidemate-Device': device, 'X-Sidemate-Computer': 'PC', 'X-Sidemate-Client': '0.4.3' }
    const all = globalPatchTexts({ files, keyring, passHeaders }).join('\n')
    assert.match(all, new RegExp(`searchBaseURL: "https://api\\.deskware\\.cn/v1/tools/d/${device}"`))
    // 以后加了新的调用（读网页、别的工具）漏了标签，这里就不过
    const lines = all.split('\n')
    lines.forEach((line, i) => {
      if (!line.includes('api.deskware.cn')) return
      const inPath = line.includes(`/d/${device}`)
      const withHeaders = /baseURL:/.test(line) && lines.slice(i + 1, i + 8).some((next) => next.includes(`X-Sidemate-Device: "${device}"`))
      assert.ok(inPath || withHeaders, `这一行调网关没带电脑标签：${line.trim()}`)
    })
    // 设备号格式不对（拿不到）：照旧不带，不拼出怪地址
    assert.equal(sidepassSearch({ catalog: withPass(), hasKey: (id) => id === 'sidepass', device: '../x' }).baseUrl, SIDEPASS_SEARCH_BASE_URL)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// dsh 0.2.2-rc.4 起：对话走 DeepSeek 官方线路时，搜索默认改用 DeepSeek 服务端的 Messages 搜索（web-search-deepseek），
// 它只读 DEEPSEEK_API_KEY、默认发 api.deepseek.com。规矩是钥匙不跨线路：通行证的钥匙永远不能接到这个插件上，
// 桌伴也不给它改地址。通行证的搜索只走 web-deepseek-api 那一行（网关）。
test('通行证的钥匙不接到 DeepSeek 自家的搜索上：全局配置不碰 web-search-deepseek，也不钉搜索走哪家', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sidepass-'))
  try {
    const files = { catalog: join(dir, 'model.json') }
    saveCatalog(files.catalog, withPass())
    const passOnly = { has: (id) => id === 'sidepass', read: (id) => (id === 'sidepass' ? 'sk-test' : ''), env: () => ({}), list: () => ['sidepass'] }
    const both = { has: () => true, read: (id) => `sk-${id}`, env: () => ({}), list: () => ['deepseek', 'sidepass'] }
    for (const keyring of [passOnly, both]) {
      const texts = globalPatchTexts({ files, keyring })
      const all = texts.join('\n')
      assert.doesNotMatch(all, /web-search-deepseek/, '不改 DeepSeek 自家搜索那一行（钥匙、地址都用它自己的默认）')
      assert.doesNotMatch(all, /searchProvider|DSH_WEB_SEARCH_PROVIDER/, '不钉搜索走哪家：让 dsh 按对话的线路挑')
      assert.doesNotMatch(all, /DEEPSEEK_SEARCH_BASE_URL/)
      // 通行证那把钥匙的名字只出现在走网关的那几行里
      for (const text of texts.filter((one) => one.includes(envName('sidepass')))) assert.match(text, /api\.deskware\.cn/, text)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// 上面那条靠的是 dsh 自己的默认：web-search-deepseek 读的是 DEEPSEEK_API_KEY。dsh 哪天改了这个默认，这里要报出来。
test('dsh 的基础配置里，DeepSeek 自家搜索读的是 DEEPSEEK_API_KEY、不另配地址', (t) => {
  const base = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'payload', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-base', 'cordis.patch.yml')
  if (!existsSync(base)) return t.skip('没打 payload')
  const text = readFileSync(base, 'utf8')
  const at = text.indexOf('id: web-search-deepseek')
  assert.ok(at > 0, '基础配置里应该有 web-search-deepseek 这一行')
  const block = text.slice(at, text.indexOf('\n    - id:', at + 1))
  assert.match(block, /apiKeyEnv: DEEPSEEK_API_KEY/)
  assert.doesNotMatch(block, /baseURL/)
})

test('码前后的空格去掉，没带 sk- 的补上', () => {
  assert.equal(normalizeCode(''), '')
  // 码：16 位，带不带空格、横线、大小写都行，发出去是 16 位大写
  assert.equal(normalizeCode('abcd 2345 efgh 6789'), 'ABCD2345EFGH6789')
  assert.equal(normalizeCode(' ABCD2345EFGH6789 \n'), 'ABCD2345EFGH6789')
  assert.equal(normalizeCode('ABCD-2345-EFGH-6789'), 'ABCD2345EFGH6789')
  // 原来 sk- 开头的老码、长短不对的：不认（回空串，当码不对）
  for (const bad of ['sk-' + 'aB3'.repeat(16), 'sk-ABCD2345EFGH6789', 'ABCD 2345 EFGH 678', 'abc 123']) assert.equal(normalizeCode(bad), '', bad)
  assert.ok(addCustom)
})
