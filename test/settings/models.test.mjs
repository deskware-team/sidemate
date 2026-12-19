// 「模型」页的行数据和三个动作：临时目录 + 假加密，照 test/models/keys.test.mjs 那一套。
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { addCustom, defaults, loadCatalog, markTested, saveCatalog, setDefault, updateEntry } from '../../app/models/catalog.mjs'
import { sidepassEntry } from '../../app/models/sidepass.mjs'
import { modelFiles } from '../../app/models/files.mjs'
import { createKeyring } from '../../app/models/keys.mjs'
import {
  chooseDefault,
  modelRows,
  removeCustom,
  removeKey,
  rowsWarning,
  saveDeepseekKey,
  setConcurrency,
} from '../../app/settings/models.mjs'

test('DeepSeek 钥匙框的「保存」：不先测，测没测通都存；最后一次测试没通回一句「没测通，先存下了」；空着才拦', () => {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-settings-dskey-'))
  try {
    const keyring = createKeyring({ root, crypto: xor() })
    assert.deepEqual(saveDeepseekKey(keyring, '  '), { ok: false, message: '密钥未填写' })
    assert.equal(keyring.has('deepseek'), false)
    assert.deepEqual(saveDeepseekKey(keyring, ` ${KEY_DEEPSEEK} `), { ok: true, message: '' })
    assert.equal(keyring.read('deepseek'), KEY_DEEPSEEK)
    assert.deepEqual(saveDeepseekKey(keyring, KEY_CUSTOM, { tested: 'failed' }), { ok: true, message: '没测通，先存下了' })
    assert.equal(keyring.read('deepseek'), KEY_CUSTOM, '没测通也换上了')
    assert.deepEqual(saveDeepseekKey(keyring, KEY_DEEPSEEK, { tested: 'ok' }), { ok: true, message: '' })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
  // 页面上那一排：「测试」走只测不存的探针，「保存」带上最后一次测试的结果（钥匙改过就不算）
  const page = readFileSync(new URL('../../app/settings/page.js', import.meta.url), 'utf8')
  const form = page.slice(page.indexOf('function keyForm'), page.indexOf('function openCustom'))
  assert.match(form, /button\(t\('common\.test'\)\)/)
  assert.match(form, /button\(t\('common\.save'\)\)/)
  assert.match(form, /window\.settings\.deepseekProbe\(key\)/)
  assert.match(form, /last && last\.key === input\.value/)
  assert.match(form, /window\.settings\.deepseekSave\(input\.value, \{ tested \}\)/)
  assert.equal(form.includes('testSave'), false, '不再有「测试并保存」')
})

// 假钥匙不以 sk- 开头
const KEY_DEEPSEEK = 'demo-key-deepseek-value'
const KEY_CUSTOM = 'demo-key-custom-value'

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

// 两条自定义条目的输入：一条两个模型的 Anthropic 格式，一条预设智谱
const CUSTOM_TWO = {
  name: '测试接口',
  protocol: 'anthropic',
  baseUrl: 'https://api.example.test/v1',
  models: [{ id: 'one' }, { id: 'two' }],
}
const CUSTOM_ZHIPU = { preset: 'zhipu' }

// 搭一个临时桌伴根：清单、钥匙都落在里面，view 跟页面用的同一种形状
function stage(options = {}) {
  const { deepseekKey = true, custom = null, customKey = false, defaultEntry = null } = options
  const root = mkdtempSync(join(tmpdir(), 'sidemate-settings-models-'))
  const files = modelFiles(root)
  const keyring = createKeyring({ root, crypto: xor() })
  let catalog = loadCatalog(files.catalog)
  let customId = null
  if (custom) {
    const added = addCustom(catalog, custom)
    assert.equal(added.ok, true)
    catalog = added.catalog
    customId = added.id
  }
  if (defaultEntry) {
    const entry = catalog.entries.find((item) => item.id === defaultEntry)
    const picked = setDefault(catalog, { entry: defaultEntry, model: entry.models[0].id, effort: null })
    assert.equal(picked.ok, true)
    catalog = picked.catalog
  }
  const written = catalog
  saveCatalog(files.catalog, written)
  if (deepseekKey) keyring.save('deepseek', KEY_DEEPSEEK)
  if (customId && customKey) keyring.save(customId, KEY_CUSTOM)
  const view = {
    hasKey: (id) => keyring.has(id),
  }
  return {
    root,
    files,
    keyring,
    view,
    customId,
    done: () => rmSync(root, { recursive: true, force: true }),
  }
}

function rowOf(rows, id) {
  return rows.find((row) => row.id === id)
}

test('钥匙解不开：那一行写去设置·模型里重新填一次，圆点不能选', () => {
  const s = stage({ deepseekKey: true, custom: CUSTOM_ZHIPU, customKey: true })
  try {
    const rows = modelRows({
      catalog: loadCatalog(s.files.catalog),
      ...s.view,
      brokenKey: (id) => id === s.customId,
    })
    const custom = rowOf(rows, s.customId)
    assert.equal(custom.note, '密钥无效')
    assert.equal(custom.broken, true)
    assert.equal(custom.canBeDefault, false)
    assert.equal(custom.whyNot, '密钥无效')
    // 没坏的那一行不受影响
    const deepseek = rowOf(rows, 'deepseek')
    assert.equal(deepseek.note, '***', '拿不到真打码就只写 ***，不摆像密钥的占位')
    assert.equal(deepseek.canBeDefault, true)
  } finally {
    s.done()
  }
})

test('没钥匙时两类行的小字，圆点都不能选', () => {
  const s = stage({ deepseekKey: false, custom: CUSTOM_TWO, customKey: false })
  try {
    const rows = modelRows({ catalog: loadCatalog(s.files.catalog), ...s.view })
    assert.deepEqual(rows.map((row) => row.kind), ['deepseek', 'custom'])
    const deepseek = rowOf(rows, 'deepseek')
    assert.equal(deepseek.note, '未填写密钥')
    assert.equal(deepseek.canBeDefault, false)
    // 一条能用的都没有：DeepSeek 的密钥框直接展开，不另摆按钮
    assert.equal(deepseek.keyOpen, true)
    assert.deepEqual(deepseek.buttons, [])
    assert.equal(deepseek.isDefault, true)
    assert.deepEqual(deepseek.tags, ['默认'])
    // 用不了的不摆「同时请求数」
    assert.equal(deepseek.canSetConcurrency, false)
    const custom = rowOf(rows, s.customId)
    assert.equal(custom.kind, 'custom')
    assert.equal(custom.note, 'Anthropic 格式，2 个模型，未填写密钥')
    assert.equal(custom.canBeDefault, false)
    assert.equal(custom.canSetConcurrency, false)
    assert.deepEqual(custom.buttons, [
      { id: 'add-model', label: '添加模型' },
      { id: 'remove', label: '删除' },
    ])
    assert.deepEqual(custom.tags, ['自定义'])
  } finally {
    s.done()
  }
})

test('有钥匙时小字换成状态，圆点能选，按钮齐全', () => {
  const s = stage({ deepseekKey: true, custom: CUSTOM_ZHIPU, customKey: true })
  try {
    const rows = modelRows({ catalog: loadCatalog(s.files.catalog), ...s.view })
    const deepseek = rowOf(rows, 'deepseek')
    assert.equal(deepseek.note, '***', '拿不到真打码就只写 ***，不摆像密钥的占位')
    assert.equal(deepseek.canBeDefault, true)
    assert.equal(deepseek.keyOpen, false)
    assert.deepEqual(deepseek.buttons, [
      { id: 'change-key', label: '修改密钥' },
      { id: 'remove-key', label: '删除密钥' },
    ])
    const custom = rowOf(rows, s.customId)
    assert.equal(custom.note, 'OpenAI 格式，1 个模型')
    assert.equal(custom.canBeDefault, true)
    assert.deepEqual(custom.buttons, [
      { id: 'add-model', label: '添加模型' },
      { id: 'remove', label: '删除' },
    ])
    assert.equal(rowsWarning(rows), null)
  } finally {
    s.done()
  }
})

// 用的是公司模型时，DeepSeek 没填密钥那一行要是整个展开一个空密钥框，最抢眼的就成了用不上的东西
test('DeepSeek 没填密钥、别的能用：密钥框收起来，只给一个「填写密钥」，不摆「同时请求数」', () => {
  const s = stage({ deepseekKey: false, custom: CUSTOM_TWO, customKey: true, defaultEntry: 'custom' })
  try {
    const rows = modelRows({ catalog: loadCatalog(s.files.catalog), ...s.view })
    const deepseek = rowOf(rows, 'deepseek')
    assert.equal(deepseek.keyOpen, false)
    assert.deepEqual(deepseek.buttons, [{ id: 'change-key', label: '填写密钥' }])
    assert.equal(deepseek.canSetConcurrency, false)
    assert.equal(rowOf(rows, s.customId).canSetConcurrency, true)
  } finally {
    s.done()
  }
})

test('没钥匙不能把 DeepSeek 选成默认，写盘不动', () => {
  const s = stage({ deepseekKey: false, custom: CUSTOM_TWO, customKey: true, defaultEntry: 'custom' })
  try {
    const back = chooseDefault(s.files, 'deepseek', s.view)
    assert.equal(back.ok, false)
    assert.equal(back.message, '需填入密钥')
    assert.equal(loadCatalog(s.files.catalog).default.entry, 'custom')
  } finally {
    s.done()
  }
})

test('没钥匙不能把自定义条目选成默认', () => {
  const s = stage({ custom: CUSTOM_TWO, customKey: false })
  try {
    const back = chooseDefault(s.files, s.customId, s.view)
    assert.equal(back.ok, false)
    assert.equal(back.message, '需填入密钥')
    assert.equal(loadCatalog(s.files.catalog).default.entry, 'deepseek')
  } finally {
    s.done()
  }
})

test('chooseDefault 写盘：模型取该条目第一个，档位留空', () => {
  const s = stage({ custom: CUSTOM_TWO, customKey: true })
  try {
    const back = chooseDefault(s.files, s.customId, s.view)
    assert.equal(back.ok, true)
    assert.deepEqual(loadCatalog(s.files.catalog).default, {
      entry: s.customId,
      model: 'one',
      effort: null,
    })
    assert.equal(rowOf(back.rows, s.customId).isDefault, true)
    assert.equal(rowOf(back.rows, 'deepseek').isDefault, false)
    assert.equal(back.warning, null)
    chooseDefault(s.files, 'deepseek', s.view)
    assert.deepEqual(loadCatalog(s.files.catalog).default, {
      entry: 'deepseek',
      model: 'deepseek-flash',
      effort: null,
    })
  } finally {
    s.done()
  }
})

test('chooseDefault 不认识的条目报错不写盘', () => {
  const s = stage()
  try {
    const back = chooseDefault(s.files, 'nope', s.view)
    assert.equal(back.ok, false)
    assert.equal(back.message, '')
    assert.equal(loadCatalog(s.files.catalog).default.entry, 'deepseek')
  } finally {
    s.done()
  }
})

test('removeCustom 把条目和钥匙都删：没有能接住的线路就默认空着', () => {
  const s = stage({ deepseekKey: false, custom: CUSTOM_TWO, customKey: true, defaultEntry: null })
  try {
    const picked = chooseDefault(s.files, s.customId, s.view)
    assert.equal(picked.ok, true)
    const back = removeCustom(s.files, s.keyring, s.customId, s.view)
    assert.equal(back.ok, true)
    assert.equal(rowOf(back.rows, s.customId), undefined)
    assert.equal(rowOf(back.rows, 'deepseek').isDefault, false, '没有一条能接住：默认空着')
    assert.equal(back.warning, null)
    const onDisk = loadCatalog(s.files.catalog)
    assert.equal(onDisk.entries.some((entry) => entry.id === s.customId), false)
    assert.deepEqual(onDisk.default, { entry: '', model: '', effort: null })
    assert.equal(s.keyring.has(s.customId), false)
  } finally {
    s.done()
  }
})

test('removeCustom 删的不是默认时顶上不提醒', () => {
  const s = stage({ custom: CUSTOM_ZHIPU, customKey: true })
  try {
    const back = removeCustom(s.files, s.keyring, s.customId, s.view)
    assert.equal(back.ok, true)
    assert.equal(back.warning, null)
    assert.equal(rowOf(back.rows, 'deepseek').isDefault, true)
  } finally {
    s.done()
  }
})

test('removeKey 后该行变回还没填钥匙；删的是默认时没有能接住的了，默认空着', () => {
  const s = stage({ deepseekKey: true })
  try {
    const back = removeKey(s.files, s.keyring, 'deepseek', s.view)
    assert.equal(back.ok, true)
    const deepseek = rowOf(back.rows, 'deepseek')
    assert.equal(deepseek.note, '未填写密钥')
    assert.equal(deepseek.canBeDefault, false)
    assert.equal(deepseek.keyOpen, true, '一条能用的都没了：密钥框直接展开')
    assert.deepEqual(deepseek.buttons, [])
    assert.equal(deepseek.isDefault, false, '默认空着：没有一条能接住')
    assert.equal(back.warning, null)
    assert.equal(s.keyring.has('deepseek'), false)
  } finally {
    s.done()
  }
})

test('removeKey 删的不是默认条目时顶上不提醒', () => {
  const s = stage({ custom: CUSTOM_TWO, customKey: true })
  try {
    const back = removeKey(s.files, s.keyring, s.customId, s.view)
    assert.equal(back.ok, true)
    assert.equal(back.warning, null)
    assert.equal(rowOf(back.rows, s.customId).note, 'Anthropic 格式，2 个模型，未填写密钥')
    assert.equal(s.keyring.has('deepseek'), true)
  } finally {
    s.done()
  }
})

test('rows 里没有钥匙原文', () => {
  const s = stage({ deepseekKey: true, custom: CUSTOM_ZHIPU, customKey: true })
  try {
    for (const back of [
      modelRows({ catalog: loadCatalog(s.files.catalog), ...s.view }),
      chooseDefault(s.files, s.customId, s.view).rows,
      removeKey(s.files, s.keyring, 'c-zhipu', s.view).rows,
    ]) {
      const text = JSON.stringify(back)
      assert.equal(text.includes(KEY_DEEPSEEK), false)
      assert.equal(text.includes(KEY_CUSTOM), false)
    }
  } finally {
    s.done()
  }
})

test('并发上限能改：0 是不限，写进清单', () => {
  const s = stage({ custom: CUSTOM_ZHIPU, customKey: true })
  try {
    const back = setConcurrency(s.files, s.customId, 4, s.view)
    assert.equal(back.ok, true)
    const entry = loadCatalog(s.files.catalog).entries.find((row) => row.id === s.customId)
    assert.equal(entry.concurrency, 4)
    const zero = setConcurrency(s.files, s.customId, 0, s.view)
    assert.equal(zero.ok, true)
    assert.equal(loadCatalog(s.files.catalog).entries.find((row) => row.id === s.customId).concurrency, 0)
  } finally {
    s.done()
  }
})

test('自定义那一行：底下几个模型各有一个名字，另有「加模型」那个按钮', () => {
  const catalog = addCustom(defaults(), { preset: 'zhipu' }).catalog
  const withTwo = updateEntry(catalog, 'c-zhipu', {
    models: [
      ...catalog.entries.find((item) => item.id === 'c-zhipu').models,
      { id: 'glm-4.6', name: 'GLM-4.6', contextWindow: 200000, maxTokens: 8192 },
    ],
  })
  const rows = modelRows({ catalog: withTwo.catalog, hasKey: () => true })
  const row = rows.find((one) => one.id === 'c-zhipu')
  assert.deepEqual(row.models.map((one) => one.id), ['glm-4.7-flash', 'glm-4.6'])
  assert.deepEqual(row.models.map((one) => one.name), ['GLM-4.7-Flash', 'GLM-4.6'])
  assert.ok(row.buttons.some((one) => one.id === 'add-model'))
  assert.ok(row.buttons.some((one) => one.id === 'remove'))
})

test('并发上限：每个条目都能改，DeepSeek 默认不限', () => {
  const rows = modelRows({ catalog: defaults(), hasKey: () => true })
  const deepseek = rowOf(rows, 'deepseek')
  assert.equal(deepseek.concurrency, 0)
  assert.equal(deepseek.canSetConcurrency, true)
  // 智谱那把密钥默认 1
  const catalog = addCustom(defaults(), { preset: 'zhipu' }).catalog
  const zhipu = rowOf(modelRows({ catalog, hasKey: () => true }), 'c-zhipu')
  assert.equal(zhipu.concurrency, 1)
  assert.equal(zhipu.canSetConcurrency, true)
})

test('三块固定次序；通行证登录了才有那一行，不是自定义、不能删、不能改请求数，只有名字和「去通行证页」（不写额度和有效期）', async () => {
  const { normalizeEntry } = await import('../../app/models/catalog.mjs')
  const { sidepassEntry } = await import('../../app/models/sidepass.mjs')
  const base = defaults()
  const custom = addCustom(base, { name: '我的 Qwen', protocol: 'openai', baseUrl: 'https://x.example/v1', models: [{ id: 'qwen-max' }] })
  const catalog = { ...custom.catalog, entries: [normalizeEntry(sidepassEntry('桌伴通行证')), ...custom.catalog.entries] }
  const out = modelRows({ catalog, hasKey: () => false })
  assert.equal(out.some((r) => r.kind === 'sidepass'), false, '没登录：没有通行证那一行')
  const rows = modelRows({ catalog, hasKey: () => true })
  assert.deepEqual(rows.map((r) => r.kind), ['deepseek', 'sidepass', 'custom'])
  const pass = rows[1]
  assert.deepEqual(pass.buttons.map((b) => b.id), ['go-user'])
  assert.equal(pass.canSetConcurrency, false)
  assert.equal(pass.concurrency, 10)
  assert.equal(pass.tags.includes('自定义'), false)
  assert.deepEqual(pass.models, [])
  assert.equal(pass.note, '')
  assert.equal(pass.buttons[0].label, '去通行证页')
})

// —— 删掉默认、删掉默认那条的密钥以后落到哪；页面上的几处 ——

// 在 stage 搭好的清单上加一条登着的通行证
function withPass(s) {
  const catalog = loadCatalog(s.files.catalog)
  saveCatalog(s.files.catalog, { ...catalog, entries: [...catalog.entries, sidepassEntry('桌伴通行证')] })
  s.keyring.save('sidepass', 'ABCDEFGHJKMNPQRS')
}

test('删掉设成默认的自定义模型：通行证登着就落到通行证，不落到没密钥的 DeepSeek（P1-1）', () => {
  const s = stage({ deepseekKey: false, custom: CUSTOM_TWO, customKey: true, defaultEntry: 'custom' })
  try {
    withPass(s)
    const back = removeCustom(s.files, s.keyring, s.customId, s.view)
    assert.equal(back.ok, true)
    assert.equal(loadCatalog(s.files.catalog).default.entry, 'sidepass')
    assert.equal(rowOf(back.rows, 'sidepass').isDefault, true)
    assert.equal(back.warning, null, '顶上不再出「默认模型不可用」')
  } finally {
    s.done()
  }
})

test('删掉默认那条（DeepSeek）的密钥：换到测通了的那条；钥匙真删掉了（P1-2）', () => {
  const s = stage({ deepseekKey: true, custom: CUSTOM_TWO, customKey: true })
  try {
    assert.equal(loadCatalog(s.files.catalog).default.entry, 'deepseek')
    // 自定义线路测通过了才接得住默认（没测过的接住，下一句就报错）
    saveCatalog(s.files.catalog, markTested(loadCatalog(s.files.catalog), s.customId, 'ok'))
    const back = removeKey(s.files, s.keyring, 'deepseek', s.view)
    assert.equal(back.ok, true)
    assert.equal(s.keyring.has('deepseek'), false, '清单先写、钥匙后删：密文没被写回去')
    assert.equal(loadCatalog(s.files.catalog).default.entry, s.customId)
    assert.equal(rowOf(back.rows, s.customId).isDefault, true)
    assert.equal(back.warning, null)
  } finally {
    s.done()
  }
})

test('设置里没测通先存下的 DeepSeek 密钥（lastTest: failed）不接删掉的默认；都没有时默认空着', () => {
  const s = stage({ deepseekKey: true, custom: CUSTOM_TWO, customKey: true, defaultEntry: 'custom' })
  try {
    saveCatalog(s.files.catalog, markTested(loadCatalog(s.files.catalog), 'deepseek', 'failed'))
    const back = removeCustom(s.files, s.keyring, s.customId, s.view)
    assert.equal(back.ok, true)
    // 没有别的能接住（这条自定义的也没测过）：默认空着
    assert.equal(loadCatalog(s.files.catalog).default.entry, '')
  } finally {
    s.done()
  }
  const t2 = stage({ deepseekKey: true, custom: CUSTOM_TWO, customKey: true, defaultEntry: 'custom' })
  try {
    // 再有一条测通了的有密钥的自定义：没测通的 DeepSeek 让开，落到这一条
    const added = addCustom(loadCatalog(t2.files.catalog), { name: '第三条', protocol: 'openai', baseUrl: 'https://c.example.test/v1', models: [{ id: 'm3' }] })
    saveCatalog(t2.files.catalog, markTested(added.catalog, 'deepseek', 'failed'))
    saveCatalog(t2.files.catalog, markTested(loadCatalog(t2.files.catalog), added.id, 'ok'))
    t2.keyring.save(added.id, KEY_CUSTOM)
    removeCustom(t2.files, t2.keyring, t2.customId, t2.view)
    assert.equal(loadCatalog(t2.files.catalog).default.entry, added.id)
  } finally {
    t2.done()
  }
})

test('DeepSeek 密钥里有中文、全角、空格：保存直接说格式不对，不存', () => {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-settings-dsfmt-'))
  try {
    const keyring = createKeyring({ root, crypto: xor() })
    for (const bad of ['随便一串字', 'ｓｋ－１２３', 'sk-abc def']) {
      assert.deepEqual(saveDeepseekKey(keyring, bad), { ok: false, message: '密钥格式不对：里面有中文、全角字符或空格，重新复制一遍' })
    }
    assert.equal(keyring.has('deepseek'), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('动过以后 DeepSeek 那行的打码跟页面刚画的一样（不变回占位的样子）', () => {
  const s = stage({ deepseekKey: true, custom: CUSTOM_TWO, customKey: true })
  try {
    const view = { ...s.view, maskedKey: (id) => (id === 'deepseek' ? 'demo***alue' : '') }
    assert.equal(rowOf(chooseDefault(s.files, s.customId, view).rows, 'deepseek').note, 'demo***alue')
    assert.equal(rowOf(removeKey(s.files, s.keyring, s.customId, view).rows, 'deepseek').note, 'demo***alue')
  } finally {
    s.done()
  }
})

test('模型页那几处（页面脚本）：删密钥先问一句；切到能力页重新问；同时请求数收进「高级」；一个模型时不摆「删掉这个模型」', () => {
  const page = readFileSync(new URL('../../app/settings/page.js', import.meta.url), 'utf8')
  const removeKeyPart = page.slice(page.indexOf("one.id === 'remove-key'"), page.indexOf("one.id === 'remove')"))
  assert.match(removeKeyPart, /openAskDialog\(\{ text: t\('modelPage\.removeKeyConfirm'/)
  assert.match(removeKeyPart, /danger: true/)
  assert.match(removeKeyPart, /if \(!yes\) return/)
  const show = page.slice(page.indexOf('function showPage'), page.indexOf('async function refreshUser'))
  assert.match(show, /if \(id === 'caps'\) refreshAbilities\(\)/)
  const conc = page.slice(page.indexOf('function concurrencyField'), page.indexOf('function renderModels'))
  assert.match(conc, /createElement\('details'\)/)
  assert.match(conc, /t\('custom\.advanced'\)/)
  assert.match(page, /const several = \(row\.models \|\| \[\]\)\.length > 1/)
  assert.match(page, /several \? quiet\(t\('modelPage\.removeModel'\)/)
})