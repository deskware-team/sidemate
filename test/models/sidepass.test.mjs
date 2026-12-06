import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
