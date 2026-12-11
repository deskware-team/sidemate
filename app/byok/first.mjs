// 首次运行第二步「先选一个模型」的纯逻辑：哪一步、按钮能不能点、成了以后设哪个默认。
// 不引 electron，node --test 直接测；钥匙原文只在参数里过一趟，不进返回值。

import { loadCatalog, markTested, saveCatalog, setDefault } from '../models/catalog.mjs'
import { t } from '../copy/copy.mjs'
import { applyPreset, blankForm, missingText, quickForm, saveForm, testAndSave } from '../settings/custom.mjs'

// 成了以后设的默认：DeepSeek 是内置的那条，固定写死
export function deepseekChoice() {
  return { entry: 'deepseek', model: 'deepseek-flash', effort: null }
}

// 智谱新条目里那个默认模型：GLM-4.7-Flash 会调工具，老的 GLM-4-Flash 只会编正文
const ZHIPU_MODEL = 'glm-4.7-flash'

// 要不要走首次运行：模型能用、开场也放过，就不用了
export function needFirstRun({ ready, introPlayed } = {}) {
  return !(ready === true && introPlayed === true)
}

// 模型配好了没有：看 resolveModel 的结果。
export function modelConfigured(result) {
  if (!result || typeof result !== 'object') return false
  return result.ok === true
}

// 第二屏底下那句「已配好：…」：默认模型能用才说（resolveModel 的结果），说的是哪条线路——
// 通行证、DeepSeek 密钥，自己配置的说它的名字。用不了就空着
export function modelDone(result) {
  if (!modelConfigured(result)) return ''
  const name = result.route === 'sidepass' ? t('firstRun.passTitle') : result.route === 'deepseek' ? t('firstRun.doneDeepseek') : String(result.vendor ?? '')
  return name ? t('firstRun.modelDone', { name }) : ''
}

// 开窗先摆哪一步：模型能用但开场没放过，直接补开场；否则从「关于桌伴」看起
export function firstStep({ ready, introPlayed } = {}) {
  return ready === true && introPlayed !== true ? 'intro' : 'about'
}

// 「测一下」「用它开始」能不能点：贴了钥匙而且不在忙
export function canSubmit(key, busy) {
  return busy !== true && String(key ?? '').trim() !== ''
}

// 智谱的表单：预设填好地址和模型，再带上钥匙
export function zhipuForm(key) {
  return { ...applyPreset(blankForm(), 'zhipu'), key: String(key ?? '').trim() }
}

// 智谱成了以后设的默认：测试并保存把新条目排在清单最后，模型用 glm-4.7-flash
export function zhipuChoice(rows) {
  const list = Array.isArray(rows) ? rows : []
  const row = list.length > 0 ? list[list.length - 1] : null
  return { entry: row && typeof row.id === 'string' ? row.id : '', model: ZHIPU_MODEL, effort: null }
}

// 把默认写进清单：选择不合法就不动盘上的文件。tested 给了就顺手记下这条测没测通
export function applyDefault(files, choice, tested = '') {
  const loaded = loadCatalog(files.catalog)
  const catalog = tested ? markTested(loaded, choice?.entry, tested) : loaded
  const picked = setDefault(catalog, choice)
  if (!picked.ok) return { ok: false, message: picked.errors[0] || t('common.saveFailed') }
  saveCatalog(files.catalog, picked.catalog)
  return { ok: true }
}

// DeepSeek：先测，通了才存钥匙，再把默认设到 deepseek / deepseek-flash
export async function saveDeepseek({ files, keyring, key, probe } = {}) {
  if (typeof probe !== 'function') return { ok: false, message: t('custom.probeMissing') }
  let probed
  try {
    // probe 的签名是 ({ key, fetchImpl, timeoutMs })：要传对象，
    // 传字符串的话 probe 里拿不到 key，会当成空密钥（Si101），密钥根本没发出去
    probed = await probe({ key })
  } catch {
    return { ok: false, message: t('probe.failFirst') }
  }
  if (!probed || probed.ok !== true) {
    // detail：服务商回的原话，页面收进能展开的「详情」，第一眼只看 message
    return { ok: false, message: (probed && probed.message) || t('probe.failFirst'), detail: String(probed?.raw ?? '') }
  }
  const saved = keyring.save('deepseek', key)
  if (!saved || saved.ok !== true) return { ok: false, message: (saved && saved.message) || t('common.saveFailed') }
  // 测通了才存：记成测通，以前在设置里记的「没测通」不再挡着它接默认
  const applied = applyDefault(files, deepseekChoice(), 'ok')
  if (!applied.ok) return applied
  return { ok: true, message: probed.message }
}

// 智谱：走「测试并保存」，通了把默认设到新条目的 glm-4.7-flash
export async function saveZhipu({ files, keyring, key, test = testAndSave, probe } = {}) {
  let back
  try {
    back = await test(files, keyring, zhipuForm(key), { probe })
  } catch {
    return { ok: false, message: t('probe.failFirst') }
  }
  if (!back || back.ok !== true) {
    return { ok: false, message: (back && back.message) || t('probe.failFirst') }
  }
  const applied = applyDefault(files, zhipuChoice(back.rows))
  if (!applied.ok) return applied
  return { ok: true, message: '' }
}

// 自己配置的那几格缺了什么：缺地址、缺模型 ID 这些先说（测试和保存都先看这个）。
// 上下文、最大输出长度不预填（跟设置窗一样），「测试」用不上这两个数，只有保存才要
function customMissing(form, { forTest = false } = {}) {
  if (!form.baseUrl) return t('firstRun.customNeedUrl')
  if (forTest && !form.model.id) return t('custom.needId')
  return (forTest ? '' : missingText(form)) || (form.key ? '' : t('custom.keyRequired'))
}

// 自己配置的「测试」：只测不存，跟设置窗的「测试」同一个探针
export async function probeCustom({ input, probe } = {}) {
  const form = quickForm(input)
  const missing = customMissing(form, { forTest: true })
  if (missing) return { ok: false, message: missing }
  try {
    const back = await probe({ protocol: form.protocol, baseUrl: form.baseUrl, key: form.key, model: form.model.id })
    return { ok: back?.ok === true, message: String(back?.message ?? '') || (back?.ok === true ? t('common.probeOk') : t('probe.failFirst')), detail: String(back?.raw ?? '') }
  } catch {
    return { ok: false, message: t('probe.failFirst') }
  }
}

// 自己配置（直接在首次运行里填，不再叫人去设置窗）：缺了什么先说；
// 「保存」不再先测，测没测通都存（跟设置窗同一套 saveForm），存好把默认设到新条目的这个模型，接着往下走。
// tested 是页面上最后一次「测试」的结果：'failed' 就回一句「没测通，先存下了」。页面字段拼表单在 settings/custom.mjs 的 quickForm
export async function saveCustom({ files, keyring, input, tested = '', save = saveForm } = {}) {
  const form = quickForm(input)
  const missing = customMissing(form)
  if (missing) return { ok: false, message: missing }
  let back
  try {
    back = await save(files, keyring, form, { tested })
  } catch {
    return { ok: false, message: t('common.saveFailed') }
  }
  if (!back || back.ok !== true) return { ok: false, message: (back && back.message) || t('common.saveFailed') }
  const rows = Array.isArray(back.rows) ? back.rows : []
  const row = rows.length ? rows[rows.length - 1] : null
  const applied = applyDefault(files, { entry: row && typeof row.id === 'string' ? row.id : '', model: form.model.id, effort: null })
  if (!applied.ok) return applied
  return { ok: true, message: back.message || '' }
}

// 教程小页的数据：标题、开头、编号步骤（带链接的那步才有 url）、结尾
export function guideView(guide) {
  const src = guide && typeof guide === 'object' ? guide : {}
  return {
    title: typeof src.title === 'string' ? src.title : '',
    intro: typeof src.intro === 'string' ? src.intro : '',
    steps: (Array.isArray(src.steps) ? src.steps : []).map((step) => ({
      text: step && typeof step.text === 'string' ? step.text : '',
      url: step && typeof step.url === 'string' ? step.url : null,
    })),
    outro: typeof src.outro === 'string' ? src.outro : '',
  }
}
