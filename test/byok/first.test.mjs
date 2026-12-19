// 首次运行第二步「先选一个模型」的纯逻辑：临时目录 + 假加密 + 假 probe，照 test/settings 那一套。
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { addCustom, loadCatalog, saveCatalog } from '../../app/models/catalog.mjs'
import { modelFiles } from '../../app/models/files.mjs'
import { createKeyring } from '../../app/models/keys.mjs'
import { probeDeepseek } from '../../app/models/probe.mjs'
import { testAndSave } from '../../app/settings/custom.mjs'
import {
  applyDefault,
  canSubmit,
  deepseekChoice,
  firstStep,
  guideView,
  modelDone,
  needFirstRun,
  saveCustom,
  saveDeepseek,
  saveZhipu,
  zhipuChoice,
  zhipuForm,
} from '../../app/byok/first.mjs'
import { resolveModel } from '../../app/models/resolve.mjs'

// 假钥匙不以 sk- 开头
const DEEPSEEK_KEY = 'demo-key-deepseek-value'
const ZHIPU_KEY = 'demo-key-zhipu-value'

// 假加密：异或一下，够测试用
function xor() {
  return {
    available: () => true,
    encrypt(text) {
      const buf = Buffer.from(text, 'utf8')
      for (let i = 0; i < buf.length; i++) buf[i] ^= 0x5a
      return buf
    },
    decrypt(buf) {
      const copy = Buffer.from(buf)
      for (let i = 0; i < copy.length; i++) copy[i] ^= 0x5a
      return copy.toString('utf8')
    },
  }
}

// 搭一个临时桌伴根：清单和钥匙都落在里面
function stage() {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-byok-first-'))
  const files = modelFiles(root)
  return {
    files,
    keyring: createKeyring({ root, crypto: xor() }),
    done: () => rmSync(root, { recursive: true, force: true }),
  }
}

function defaultOf(files) {
  return loadCatalog(files.catalog).default
}

test('the wizard step follows the resolved model and the played intro', () => {
  // 模型能用、开场没放过：直接补开场
  assert.equal(firstStep({ ready: true, introPlayed: false }), 'intro')
  // 还没有能用的模型：从「关于桌伴」看起
  assert.equal(firstStep({ ready: false, introPlayed: false }), 'about')
  // 要不要走首次运行：两样都齐了才不用
  assert.equal(needFirstRun({ ready: true, introPlayed: true }), false)
  assert.equal(needFirstRun({ ready: true, introPlayed: false }), true)
  assert.equal(needFirstRun({ ready: false, introPlayed: true }), true)
})

test('快速使用退回第二屏：认得出已经配好了哪个（没配好不说；DeepSeek、自己配置的名字、通行证）', async () => {
  assert.equal(modelDone(null), '')
  assert.equal(modelDone({ ok: false, code: 'Si101' }), '')
  assert.equal(modelDone({ ok: true, route: 'sidepass', vendor: '桌伴通行证' }), '已配好：桌伴通行证')
  const one = stage()
  try {
    assert.equal(modelDone(resolveModel({ files: one.files, keyring: one.keyring })), '', '新装的：DeepSeek 没填密钥')
    await saveDeepseek({ files: one.files, keyring: one.keyring, key: DEEPSEEK_KEY, probe: async () => ({ ok: true, message: '通了。' }) })
    assert.equal(modelDone(resolveModel({ files: one.files, keyring: one.keyring })), '已配好：DeepSeek 密钥')
    const input = { name: '我的 Qwen', protocol: 'openai', baseUrl: 'https://x.example/v1', key: 'demo-key-qwen-value', modelId: 'qwen-max', contextWindow: '128000', maxOutput: '8192' }
    assert.equal((await saveCustom({ files: one.files, keyring: one.keyring, input })).ok, true)
    assert.equal(modelDone(resolveModel({ files: one.files, keyring: one.keyring })), '已配好：我的 Qwen')
  } finally {
    one.done()
  }
  // 页面：退回第二屏重新问一遍，配好了「下一步」能点，旧的红字清掉
  const page = readFileSync(new URL('../../app/byok/page.js', import.meta.url), 'utf8')
  assert.match(page, /'#intro-prev'\)\.addEventListener\('click', \(\) => \{ demo\.stop\(\); void backToModel\(\) \}\)/)
  assert.match(page, /const now = await window\.byok\.boot\(\)/)
  assert.match(page, /'#model-next'\)\.disabled = boot\.ready !== true/)
})

test('a submit button needs a key and must not be busy', () => {
  assert.equal(canSubmit('', false), false)
  assert.equal(canSubmit('  ', false), false)
  assert.equal(canSubmit(null, false), false)
  assert.equal(canSubmit(ZHIPU_KEY, false), true)
  assert.equal(canSubmit(ZHIPU_KEY, true), false)
  assert.equal(canSubmit(`  ${DEEPSEEK_KEY}  `, true), false)
})

test('the fixed default points at the builtin DeepSeek entry', () => {
  assert.deepEqual(deepseekChoice(), { entry: 'deepseek', model: 'deepseek-flash', effort: null })
})

test('the zhipu form carries the preset and the key', () => {
  const form = zhipuForm(`  ${ZHIPU_KEY}  `)
  assert.equal(form.preset, 'zhipu')
  assert.equal(form.name, 'GLM')
  assert.equal(form.protocol, 'openai')
  assert.equal(form.baseUrl, 'https://open.bigmodel.cn/api/paas/v4')
  assert.equal(form.key, ZHIPU_KEY)
  assert.equal(form.model.id, 'glm-4.7-flash')
})

test('the zhipu default goes to the newly added last row', () => {
  const rows = [
    { id: 'deepseek', kind: 'deepseek' },
    { id: 'custom', kind: 'custom' },
    { id: 'c-zhipu', kind: 'custom' },
  ]
  assert.deepEqual(zhipuChoice(rows), { entry: 'c-zhipu', model: 'glm-4.7-flash', effort: null })
  assert.deepEqual(zhipuChoice([]), { entry: '', model: 'glm-4.7-flash', effort: null })
  assert.deepEqual(zhipuChoice(null), { entry: '', model: 'glm-4.7-flash', effort: null })
})

test('applyDefault writes the catalog only for a legal choice', () => {
  const one = stage()
  try {
    // setDefault 只看条目、模型在不在清单里，档位这个模型有没有：内置 DeepSeek 的「高」写得进去
    const back = applyDefault(one.files, { ...deepseekChoice(), effort: 'high' })
    assert.equal(back.ok, true)
    assert.deepEqual(defaultOf(one.files), { entry: 'deepseek', model: 'deepseek-flash', effort: 'high' })
    const missing = applyDefault(one.files, { entry: 'no-such', model: 'x', effort: null })
    assert.equal(missing.ok, false)
    // 批注把「没有这个条目」删了，只剩一句存不上
    assert.equal(missing.message, '保存失败')
    const badModel = applyDefault(one.files, { entry: 'deepseek', model: 'no-such-model', effort: null })
    assert.equal(badModel.ok, false)
    assert.equal(badModel.message, '配置错误')
    // 写坏的那次不动盘上的文件
    assert.deepEqual(defaultOf(one.files), { entry: 'deepseek', model: 'deepseek-flash', effort: 'high' })
  } finally {
    one.done()
  }
})

// 假 probe：按真签名接对象，并记下收到的入参（形状不对要当场看出来）
function fakeProbe(back) {
  const seen = []
  const probe = async (args) => {
    seen.push(args)
    return typeof back === 'function' ? back(args) : back
  }
  return { probe, seen }
}

test('saveDeepseek stores the key and the default only after the probe passes', async () => {
  const one = stage()
  try {
    const refusedProbe = fakeProbe({ ok: false, message: '密钥无效' })
    const refused = await saveDeepseek({ files: one.files, keyring: one.keyring, key: DEEPSEEK_KEY, probe: refusedProbe.probe })
    assert.equal(refused.ok, false)
    assert.equal(refused.message, '密钥无效')
    // 传给 probe 的必须是对象，key 在里面：传字符串的话 probe 里拿不到钥匙
    assert.equal(typeof refusedProbe.seen[0], 'object')
    assert.equal(refusedProbe.seen[0].key, DEEPSEEK_KEY)
    assert.equal(one.keyring.has('deepseek'), false)
    assert.equal(one.keyring.read('deepseek'), null)
    assert.equal(defaultOf(one.files).entry, 'deepseek') // 初始清单本来就是 deepseek，看模型没被换
    const thrown = await saveDeepseek({ files: one.files, keyring: one.keyring, key: DEEPSEEK_KEY, probe: async () => { throw new Error('offline') } })
    assert.equal(thrown.ok, false)
    assert.equal(thrown.message, '测试失败')
    const wiredProbe = fakeProbe({ ok: true, message: '通了。' })
    const wired = await saveDeepseek({ files: one.files, keyring: one.keyring, key: `  ${DEEPSEEK_KEY}  `, probe: wiredProbe.probe })
    assert.equal(wired.ok, true)
    assert.equal(wired.message, '通了。')
    assert.equal(wiredProbe.seen[0].key, `  ${DEEPSEEK_KEY}  `)
    assert.equal(one.keyring.read('deepseek'), DEEPSEEK_KEY)
    assert.deepEqual(defaultOf(one.files), { entry: 'deepseek', model: 'deepseek-flash', effort: null })
  } finally {
    one.done()
  }
})

test('saveDeepseek really sends the key to DeepSeek with the real probe', async () => {
  const one = stage()
  // 假服务：记下每个请求的 url 和头，不联网
  const calls = []
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, headers: options.headers ?? {} })
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      // 列表给空的；聊天那一下得是真 Anthropic 回复才算通（：只回 200 头不算）
      async text() { return String(url).endsWith('/v1/messages') ? '{"type":"message","content":[{"type":"text","text":"hi"}]}' : '{"data":[]}' },
    }
  }
  try {
    // 包一层把假 fetch 塞进去，别碰真网络
    const back = await saveDeepseek({
      files: one.files,
      keyring: one.keyring,
      key: 'sk-x',
      probe: (args) => probeDeepseek({ ...args, fetchImpl }),
    })
    assert.equal(back.ok, true)
    assert.equal(one.keyring.read('deepseek'), 'sk-x')
    assert.ok(calls.length > 0, '至少发出去一个请求')
    for (const call of calls) {
      assert.match(String(call.url), /^https:\/\/api\.deepseek\.com\//)
      // DeepSeek 走的是它的 Anthropic 路线，钥匙放在 x-api-key 头里（跟 Authorization: Bearer 一个意思）
      assert.equal(call.headers['x-api-key'], 'sk-x')
      assert.equal(call.headers['anthropic-version'], '2023-06-01')
    }
  } finally {
    one.done()
  }
})

test('saveDeepseek with an empty key sends nothing and answers Si101', async () => {
  const one = stage()
  const calls = []
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, headers: options.headers ?? {} })
    return { ok: true, status: 200, headers: { get: () => null }, async text() { return '{}' } }
  }
  try {
    const back = await saveDeepseek({
      files: one.files,
      keyring: one.keyring,
      key: '   ',
      probe: (args) => probeDeepseek({ ...args, fetchImpl }),
    })
    assert.equal(back.ok, false)
    assert.equal(back.message, '密钥未填写')
    assert.equal(calls.length, 0, '空密钥一个请求都不发')
    assert.equal(one.keyring.has('deepseek'), false)
  } finally {
    one.done()
  }
})

test('saveDeepseek keeps the chosen default when the user had picked another entry', async () => {
  const one = stage()
  try {
    // 先加一条自定义、把默认换过去，再存 DeepSeek：默认要回到 deepseek
    const added = addCustom(loadCatalog(one.files.catalog), { name: '自定', protocol: 'openai', baseUrl: 'https://a.example/v1', models: [{ id: 'm1' }] })
    assert.equal(added.ok, true)
    saveCatalog(one.files.catalog, added.catalog)
    assert.equal(applyDefault(one.files, { entry: added.id, model: 'm1', effort: null }).ok, true)
    assert.equal(defaultOf(one.files).entry, added.id)
    const back = await saveDeepseek({ files: one.files, keyring: one.keyring, key: DEEPSEEK_KEY, probe: async ({ key }) => ({ ok: true, message: '通了。' }) })
    assert.equal(back.ok, true)
    assert.deepEqual(defaultOf(one.files), { entry: 'deepseek', model: 'deepseek-flash', effort: null })
  } finally {
    one.done()
  }
})

test('saveZhipu goes through testAndSave and defaults to the new glm-4.7-flash', async () => {
  const one = stage()
  try {
    const okProbe = async ({ key }) => ({ ok: true, listed: true, models: [], message: '通了' })
    const back = await saveZhipu({ files: one.files, keyring: one.keyring, key: ZHIPU_KEY, test: testAndSave, probe: okProbe })
    assert.equal(back.ok, true)
    assert.equal(one.keyring.read('c-zhipu'), ZHIPU_KEY)
    const entry = loadCatalog(one.files.catalog).entries.find((item) => item.id === 'c-zhipu')
    assert.equal(entry.kind, 'custom')
    assert.deepEqual(defaultOf(one.files), { entry: 'c-zhipu', model: 'glm-4.7-flash', effort: null })
    // 再来一遍：条目往后排，默认跟到新的那条
    const again = await saveZhipu({ files: one.files, keyring: one.keyring, key: ZHIPU_KEY, test: testAndSave, probe: okProbe })
    assert.equal(again.ok, true)
    assert.deepEqual(defaultOf(one.files), { entry: 'c-zhipu-2', model: 'glm-4.7-flash', effort: null })
  } finally {
    one.done()
  }
})

test('saveZhipu shows the reason and changes nothing when the probe fails', async () => {
  const one = stage()
  try {
    const back = await saveZhipu({ files: one.files, keyring: one.keyring, key: ZHIPU_KEY, test: testAndSave, probe: async ({ key }) => ({ ok: false, kind: 'key', message: '密钥无效' }) })
    assert.equal(back.ok, false)
    assert.equal(back.message, '密钥无效')
    assert.equal(one.keyring.has('c-zhipu'), false)
    assert.equal(defaultOf(one.files).entry, 'deepseek')
    const empty = await saveZhipu({ files: one.files, keyring: one.keyring, key: '', test: testAndSave, probe: async ({ key }) => ({ ok: true, message: '通了' }) })
    assert.equal(empty.ok, false)
    assert.equal(empty.message, '密钥未填写')
    assert.equal(existsSync(join(dirname(one.files.catalog), '钥匙')), false)
  } finally {
    one.done()
  }
})

test('the guide view is plain data for the sandboxed page', () => {
  const guide = guideView({
    title: '钥匙怎么拿',
    intro: '大约需要 5 分钟。',
    steps: [
      ['打开官网。', 'https://example.com/'],
      ['复制钥匙。', null],
    ].map(([text, url]) => ({ text, url })),
    outro: '以官方页面为准。',
  })
  assert.deepEqual(guide, {
    title: '钥匙怎么拿',
    intro: '大约需要 5 分钟。',
    steps: [
      { text: '打开官网。', url: 'https://example.com/' },
      { text: '复制钥匙。', url: null },
    ],
    outro: '以官方页面为准。',
  })
  const blank = guideView(null)
  assert.equal(blank.title, '')
  assert.deepEqual(blank.steps, [])
})

test('the files on disk never hold the key in the clear', async () => {
  const one = stage()
  try {
    await saveDeepseek({ files: one.files, keyring: one.keyring, key: DEEPSEEK_KEY, probe: async ({ key }) => ({ ok: true, message: '通了。' }) })
    await saveZhipu({ files: one.files, keyring: one.keyring, key: ZHIPU_KEY, test: testAndSave, probe: async ({ key }) => ({ ok: true, listed: true, models: [], message: '通了' }) })
    const catalogText = readFileSync(one.files.catalog, 'utf8')
    assert.equal(catalogText.includes(DEEPSEEK_KEY), false)
    assert.equal(catalogText.includes(ZHIPU_KEY), false)
    // 密文就存在 model.json 里那一条上，不另存文件
    const raw = JSON.parse(catalogText)
    const sealed = raw.entries.find((entry) => typeof entry.sealed === 'string' && entry.sealed !== '')
    assert.equal(typeof sealed.sealed, 'string')
    assert.equal(Buffer.from(sealed.sealed, 'base64').includes(Buffer.from(ZHIPU_KEY, 'utf8')), false)
  } finally {
    one.done()
  }
})

test('首次运行三个入口：DeepSeek 在上面，下面两个小框是桌伴通行证、自己配置（智谱拿掉，0.4.1 下线的那条也拿掉）', () => {
  const html = readFileSync(new URL('../../app/byok/page.html', import.meta.url), 'utf8')
  // DeepSeek 那块在上面
  assert.ok(html.indexOf('id="deepseek-key"') < html.indexOf('id="others"'), 'DeepSeek 要在两个小框上面')
  // 下面两个小框
  for (const id of ['to-pass', 'to-custom']) {
    assert.ok(html.includes(`id="${id}"`), `缺少入口 ${id}`)
  }
  assert.equal(html.includes('id="to-zhipu"'), false, '智谱入口拿掉了')
  assert.equal(html.match(/class="other"/g).length, 2, '只剩两个小框')
  // 两个小框的次序：桌伴通行证、自己配置
  assert.ok(html.indexOf('id="to-pass"') < html.indexOf('id="to-custom"'))
})

test('自己配置在首次运行里：缺地址、缺模型 ID 先说；「保存」不测、测没测通都存下，默认设到新条目的这个模型', async () => {
  const { saveCustom } = await import('../../app/byok/first.mjs')
  const one = stage()
  try {
    const input = { name: '我的 Qwen', protocol: 'openai', baseUrl: 'https://x.example/v1', key: 'demo-key-qwen-value', modelId: 'qwen-max', contextWindow: '128000', maxOutput: '8192' }
    assert.equal((await saveCustom({ files: one.files, keyring: one.keyring, input: { ...input, baseUrl: ' ' } })).message, '请填写接口地址')
    assert.equal((await saveCustom({ files: one.files, keyring: one.keyring, input: { ...input, modelId: '' } })).message, '请填写模型 ID')
    assert.equal((await saveCustom({ files: one.files, keyring: one.keyring, input: { ...input, maxOutput: 'abc' } })).ok, false)
    assert.equal((await saveCustom({ files: one.files, keyring: one.keyring, input: { ...input, key: ' ' } })).ok, false, '密钥空着还是拦')
    // 没测过：照存，接着往下走，不多说话
    const back = await saveCustom({ files: one.files, keyring: one.keyring, input })
    assert.deepEqual(back, { ok: true, message: '' })
    const entry = loadCatalog(one.files.catalog).entries.find((item) => item.kind === 'custom' && item.name === '我的 Qwen')
    assert.ok(entry)
    assert.equal(entry.models[0].id, 'qwen-max')
    assert.equal(one.keyring.read(entry.id), 'demo-key-qwen-value')
    assert.deepEqual(defaultOf(one.files), { entry: entry.id, model: 'qwen-max', effort: null })
    // 最后一次测试没通：照样存下、默认换过去，第三页写一句「没测通，先存下了」
    const unverified = await saveCustom({ files: one.files, keyring: one.keyring, input: { ...input, name: '没测通的', modelId: 'qwen-plus' }, tested: 'failed' })
    assert.deepEqual(unverified, { ok: true, message: '没测通，先存下了' })
    const second = loadCatalog(one.files.catalog).entries.find((item) => item.kind === 'custom' && item.name === '没测通的')
    assert.deepEqual(defaultOf(one.files), { entry: second.id, model: 'qwen-plus', effort: null })
  } finally {
    one.done()
  }
})

test('自己配置的「测试」：只测不存，缺什么先说，测不通说原因', async () => {
  const { probeCustom } = await import('../../app/byok/first.mjs')
  const seen = []
  const probe = async (args) => {
    seen.push(args)
    return args.key === 'good-key-value' ? { ok: true, message: '测试成功' } : { ok: false, kind: 'key', message: '密钥不对，看看是不是复制全了', raw: 'Authentication Fails (request_id: r-1)' }
  }
  const input = { protocol: 'anthropic', baseUrl: 'https://x.example/v1', key: 'good-key-value', modelId: 'm1', contextWindow: '128000', maxOutput: '8192' }
  assert.deepEqual(await probeCustom({ input, probe }), { ok: true, message: '测试成功', detail: '' })
  assert.deepEqual(seen[0], { protocol: 'anthropic', baseUrl: 'https://x.example/v1', key: 'good-key-value', model: 'm1' })
  // 第一眼一句人话，服务商的原话放 detail（页面收进能展开的「详情」）
  assert.deepEqual(await probeCustom({ input: { ...input, key: 'bad-key-value' }, probe }), { ok: false, message: '密钥不对，看看是不是复制全了', detail: 'Authentication Fails (request_id: r-1)' })
  assert.deepEqual(await probeCustom({ input: { ...input, baseUrl: '' }, probe }), { ok: false, message: '请填写接口地址' })
  assert.equal(seen.length, 2, '缺地址不发请求')
  // 上下文、最大输出长度不预填（跟设置窗一样）：「测试」用不上这两个数，空着也能测；缺模型 ID 先说
  assert.equal((await probeCustom({ input: { ...input, contextWindow: '', maxOutput: '' }, probe })).ok, true)
  assert.deepEqual(await probeCustom({ input: { ...input, modelId: '' }, probe }), { ok: false, message: '请填写模型 ID' })
  assert.equal((await probeCustom({ input, probe: async () => { throw new Error('offline') } })).ok, false)
})
