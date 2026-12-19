import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { noDeepseekYaml, singleRequestYaml } from '../../app/dsh/models.mjs'
import { addCustom, defaults, markTested, saveCatalog } from '../../app/models/catalog.mjs'
import { envName, KEY_BROKEN_MESSAGE } from '../../app/models/keys.mjs'
import { resolveModel } from '../../app/models/resolve.mjs'
import { t } from '../../app/copy/copy.mjs'

// 假钥匙：不带 sk- 开头。
const DEEPSEEK_KEY = 'test-key-deepseek'
const ZHIPU_KEY = 'test-key-zhipu'

// 假 keyring：只记在内存里，够用就行。
function fakeKeyring(keys = {}) {
  const map = new Map(Object.entries(keys))
  return {
    read(id) {
      return map.has(id) ? map.get(id) : null
    },
    has(id) {
      return map.has(id)
    },
    env(ids) {
      const out = {}
      for (const id of Array.isArray(ids) ? ids : []) {
        if (!map.has(id)) continue
        out[envName(id)] = map.get(id)
      }
      return out
    },
  }
}

// 临时目录 + 清单文件的路径。
function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-resolve-'))
  return {
    dir,
    files: {
      catalog: join(dir, 'models.json'),
    },
  }
}

// 写清单：可带一条自定义条目。
function writeCatalog(file, { custom = false } = {}) {
  const base = defaults()
  const catalog = custom
    ? addCustom(base, { preset: 'zhipu', models: [{ id: 'glm-4-flash', name: 'GLM-4-Flash', efforts: ['low', 'high'] }] }).catalog
    : base
  saveCatalog(file, catalog)
  return catalog
}

test('默认 DeepSeek 有钥匙：能开工，补丁只有路线一段（重试交给 dsh）', () => {
  const { dir, files } = scratch()
  try {
    writeCatalog(files.catalog)
    const result = resolveModel({ choice: null, files, keyring: fakeKeyring({ deepseek: DEEPSEEK_KEY }) })
    assert.equal(result.ok, true)
    assert.equal(result.apiKey, DEEPSEEK_KEY)
    assert.equal(result.vendor, 'DeepSeek')
    assert.equal(result.model.value, JSON.stringify(['deepseek-official', 'deepseek-flash']))
    assert.equal(result.model.effort, null)
    // 路线一段：重试策略不归桌伴管了，dsh 用它自己的默认
    assert.equal(result.patchTexts.length, 1)
    assert.ok(result.patchTexts[0].includes('llm-pi-ai'))
    assert.equal(result.patchTexts.some((one) => one.includes('retryPolicy')), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('DeepSeek 没密钥：密钥无效（12-15 起任务窗那头跟密钥不对同一句，不带厂商名）', () => {
  const { dir, files } = scratch()
  try {
    writeCatalog(files.catalog)
    const result = resolveModel({ choice: null, files, keyring: fakeKeyring() })
    assert.equal(result.ok, false)
    assert.equal(result.reason, 'key')
    // 错误码 Si101，停工那句在 app/copy/errors.mjs 的 stops.noKey（指到 stops.keyBroken）
    assert.equal(result.code, 'Si101')
    assert.equal(result.stop, 'noKey')
    assert.equal(result.message, t('stops.keyBroken'))
    assert.equal(result.message, '密钥无效')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('任务窗记着的是 0.4.1 下线的那条线路：模型不可用（Si103），不再问同意', () => {
  const { dir, files } = scratch()
  try {
    writeCatalog(files.catalog)
    const result = resolveModel({
      choice: { entry: 'kilo', model: 'kilo-auto/free', effort: null },
      files,
      keyring: fakeKeyring({ deepseek: DEEPSEEK_KEY }),
    })
    assert.equal(result.ok, false)
    assert.equal(result.reason, 'missing')
    assert.equal(result.code, 'Si103')
    assert.equal(result.message, '模型不可用')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('清单里没有默认（一条能接住的线路都没有）：跟没填密钥的 DeepSeek 一样', () => {
  const { dir, files } = scratch()
  try {
    const base = defaults()
    saveCatalog(files.catalog, { ...base, default: { entry: '', model: '', effort: null } })
    const result = resolveModel({ choice: null, files, keyring: fakeKeyring({}) })
    assert.equal(result.ok, false)
    assert.equal(result.reason, 'key')
    assert.equal(result.stop, 'noKey')
    assert.equal(result.message, '密钥无效')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// 12-15（x6c P2）：退出通行证后清单明写「没有默认」，DeepSeek 那把钥匙最后一次测试又没通——
// 不拿它替用户发请求（原来照样发，回 401），跟没填密钥一样拒
test('清单没有默认、DeepSeek 有钥匙但最后一次测试没通：照没填密钥拒（不拿那把钥匙去发）', () => {
  const { dir, files } = scratch()
  try {
    saveCatalog(files.catalog, { ...markTested(defaults(), 'deepseek', 'failed'), default: { entry: '' } })
    const result = resolveModel({ choice: null, files, keyring: fakeKeyring({ deepseek: DEEPSEEK_KEY }) })
    assert.equal(result.ok, false)
    assert.equal(result.reason, 'key')
    assert.equal(result.code, 'Si101')
    assert.equal(result.stop, 'noKey')
    assert.equal(result.message, t('stops.noKey'))
    assert.equal(result.message, '密钥无效')
    assert.equal(JSON.stringify(result).includes(DEEPSEEK_KEY), false, '钥匙原文不出现在返回值里')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('清单没有默认、DeepSeek 有钥匙、最后一次测试不是没通（测通了 / 没测过）：照常能用', () => {
  for (const tested of ['ok', '']) {
    const { dir, files } = scratch()
    try {
      saveCatalog(files.catalog, { ...markTested(defaults(), 'deepseek', tested), default: { entry: '' } })
      const result = resolveModel({ choice: null, files, keyring: fakeKeyring({ deepseek: DEEPSEEK_KEY }) })
      assert.equal(result.ok, true, `lastTest: ${tested || '（没有）'}`)
      assert.equal(result.apiKey, DEEPSEEK_KEY)
      assert.equal(result.entry, 'deepseek')
      assert.equal(result.route, 'deepseek')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

test('同时只能 1 个请求的自定义模型、没 DeepSeek 钥匙：能开工，多挂两段补丁', () => {
  const { dir, files } = scratch()
  try {
    // 智谱预设的 GLM-4.7-Flash 标着 singleConcurrent
    saveCatalog(files.catalog, addCustom(defaults(), { preset: 'zhipu' }).catalog)
    const result = resolveModel({
      choice: { entry: 'c-zhipu', model: 'glm-4.7-flash', effort: null },
      files,
      keyring: fakeKeyring({ 'c-zhipu': ZHIPU_KEY }),
    })
    assert.equal(result.ok, true)
    assert.equal(result.vendor, 'GLM')
    assert.equal(result.apiKey, '')
    assert.equal(result.route, 'custom')
    // 路线一段、没有 DeepSeek 钥匙的手写目录一段、只发一个请求的那段
    assert.equal(result.patchTexts.length, 3)
    assert.ok(result.patchTexts[0].includes('      c-zhipu:'))
    assert.equal(result.patchTexts[1], noDeepseekYaml())
    assert.equal(result.patchTexts[2], singleRequestYaml())
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('自定义条目没钥匙：也说「密钥无效」，不再带厂商名（12-15）', () => {
  const { dir, files } = scratch()
  try {
    writeCatalog(files.catalog, { custom: true })
    const result = resolveModel({
      choice: { entry: 'c-zhipu', model: 'glm-4-flash', effort: null },
      files,
      keyring: fakeKeyring(),
    })
    assert.equal(result.ok, false)
    assert.equal(result.reason, 'key')
    assert.equal(result.code, 'Si101')
    assert.equal(result.stop, 'noKey')
    assert.equal(result.message, '密钥无效')
    assert.equal(result.message.includes('GLM'), false, '不带厂商名')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('自定义条目有钥匙：模型值是 JSON 化的 [条目, 模型]', () => {
  const { dir, files } = scratch()
  try {
    writeCatalog(files.catalog, { custom: true })
    const result = resolveModel({
      choice: { entry: 'c-zhipu', model: 'glm-4-flash', effort: null },
      files,
      keyring: fakeKeyring({ 'c-zhipu': ZHIPU_KEY }),
    })
    assert.equal(result.ok, true)
    assert.equal(result.model.value, JSON.stringify(['c-zhipu', 'glm-4-flash']))
    assert.equal(result.vendor, 'GLM')
    assert.equal(result.apiKey, '')
    assert.equal(result.env[envName('c-zhipu')], ZHIPU_KEY)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('钥匙只带这一轮用的模型那家：别的自定义条目的钥匙不进 env', () => {
  const { dir, files } = scratch()
  try {
    const base = writeCatalog(files.catalog, { custom: true })
    // 再加一条同预设的：id 是 c-zhipu-2
    const second = addCustom(base, { preset: 'zhipu', models: [{ id: 'glm-4-plus', name: 'GLM-4-Plus' }] })
    assert.equal(second.id, 'c-zhipu-2')
    saveCatalog(files.catalog, second.catalog)
    const keyring = fakeKeyring({ deepseek: DEEPSEEK_KEY, 'c-zhipu': ZHIPU_KEY, 'c-zhipu-2': 'test-key-zhipu-2' })
    const custom = resolveModel({ choice: { entry: 'c-zhipu', model: 'glm-4-flash', effort: null }, files, keyring })
    assert.equal(custom.ok, true)
    assert.deepEqual(Object.keys(custom.env), [envName('c-zhipu')])
    // DeepSeek 的钥匙照旧带：联网搜索走 DeepSeek 的搜索接口
    assert.equal(custom.apiKey, DEEPSEEK_KEY)
    // 选 DeepSeek 那一轮：自定义条目的钥匙一把都不带
    const deepseek = resolveModel({ choice: null, files, keyring })
    assert.equal(deepseek.ok, true)
    assert.deepEqual(deepseek.env, {})
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('选的模型不在清单里：模型不可用', () => {
  const { dir, files } = scratch()
  try {
    writeCatalog(files.catalog)
    const result = resolveModel({
      choice: { entry: 'deepseek', model: '没有的模型', effort: null },
      files,
      keyring: fakeKeyring({ deepseek: DEEPSEEK_KEY }),
    })
    assert.equal(result.ok, false)
    assert.equal(result.reason, 'missing')
    assert.equal(result.message, '模型不可用')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('档位原样带出去', () => {
  const { dir, files } = scratch()
  try {
    writeCatalog(files.catalog, { custom: true })
    const result = resolveModel({
      choice: { entry: 'c-zhipu', model: 'glm-4-flash', effort: 'high' },
      files,
      keyring: fakeKeyring({ 'c-zhipu': ZHIPU_KEY }),
    })
    assert.equal(result.ok, true)
    assert.equal(result.model.effort, 'high')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('钥匙解不开：说「密钥无效」（横幅上只给「设置」），不报模型没提供', () => {
  const { dir, files } = scratch()
  try {
    writeCatalog(files.catalog)
    // 钥匙文件在，但解不开（换了系统、换了用户、文件坏了）
    const broken = {
      read: () => null,
      has: (id) => id === 'deepseek',
      env: () => ({}),
    }
    const result = resolveModel({ choice: null, files, keyring: broken })
    assert.equal(result.ok, false)
    assert.equal(result.reason, 'key')
    assert.equal(result.message, KEY_BROKEN_MESSAGE)
    assert.equal(result.message.includes('模型没提供'), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('自定义条目的钥匙解不开：也是同一句', () => {
  const { dir, files } = scratch()
  try {
    writeCatalog(files.catalog, { custom: true })
    const broken = {
      read: () => null,
      has: (id) => id === 'c-zhipu',
      env: () => ({}),
    }
    const result = resolveModel({
      choice: { entry: 'c-zhipu', model: 'glm-4-flash', effort: null },
      files,
      keyring: broken,
    })
    assert.equal(result.ok, false)
    assert.equal(result.reason, 'key')
    assert.equal(result.message, KEY_BROKEN_MESSAGE)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('现在能选的模型列出来', () => {
  const { dir, files } = scratch()
  try {
    writeCatalog(files.catalog, { custom: true })
    const result = resolveModel({
      choice: { entry: 'c-zhipu', model: 'glm-4-flash', effort: null },
      files,
      keyring: fakeKeyring({ 'c-zhipu': ZHIPU_KEY }),
    })
    assert.equal(result.ok, true)
    assert.equal(result.model.value, JSON.stringify(['c-zhipu', 'glm-4-flash']))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
