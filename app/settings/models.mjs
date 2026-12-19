// 设置这边的纯函数：「模型」页每行显示什么，加上选默认、删钥匙、删条目三个动作；
// 另外两处判断也放这儿：用户页输体验码说哪一句、删东西时问哪一句。
// 不碰 electron，node --test 直接测。钥匙原文只留在 keyring，rows 和返回值里都不带。

import { defaults, fallbackDefault, loadCatalog, removeEntry, removeModel as removeModelFromCatalog, saveCatalog, setDefault, updateEntry } from '../models/catalog.mjs'
import { SIDEPASS_CONCURRENCY, isSidepass } from '../models/sidepass.mjs'
import { keyLooksWrong } from '../models/probe.mjs'
import { codeHint } from '../byok/code-hint.mjs'
import { t } from '../copy/copy.mjs'

// 默认那条选不了（没钥匙）时，页面顶上提醒这一句
export const BROKEN_DEFAULT_TEXT = t('modelPage.warn')

// 圆点不能选时鼠标停上去的说明
const WHY_NOT_KEY = t('modelPage.needKey')

// 存着的钥匙读不出来时，那一行上写的话
const KEY_BROKEN_TEXT = t('modelPage.keyBroken')

// 条目的小字：DeepSeek 看钥匙，自定义看格式和模型数（几段之间用「，」，设置里的行不用「· 」隔开）
function noteOf(entry, kind, { withKey, broken, maskedKey }) {
  if (broken) return KEY_BROKEN_TEXT
  // 打码只用真那把密钥的头尾（maskKey）；拿不到就只写 ***，不摆一个像密钥的占位（P2-7）
  if (kind === 'deepseek') return withKey ? (maskedKey || t('modelPage.maskedShort')) : t('modelPage.noKey')
  const label = entry.protocol === 'anthropic' ? t('modelPage.formatAnthropic') : t('modelPage.formatOpenai')
  const count = (entry.models || []).length
  const parts = [label, t('modelPage.modelCount', { count })]
  if (!withKey) parts.push(t('modelPage.noKey'))
  return parts.join('，')
}

// 三块固定的次序（跟首次运行一样）：DeepSeek、桌伴通行证，再是自己配置的
const ORDER = { deepseek: 0, sidepass: 1, custom: 2 }

// 每行的数据：id、kind、name、note、tags（名字旁的小标）、withKey、isDefault、canBeDefault、whyNot、buttons。
// hasKey 是函数。
export function modelRows({ catalog, hasKey, brokenKey, maskedKey } = {}) {
  const base = catalog && Array.isArray(catalog.entries) ? catalog : defaults()
  const has = typeof hasKey === 'function' ? hasKey : () => false
  const isBroken = typeof brokenKey === 'function' ? brokenKey : () => false
  const rows = []
  for (const entry of base.entries) {
    if (!entry) continue
    const kind = entry.kind === 'deepseek' ? 'deepseek' : isSidepass(entry) ? 'sidepass' : 'custom'
    const withKey = has(entry.id) === true
    // 桌伴通行证：登录了才有这一行；只有名字和「去通行证页」（额度、有效期只在「通行证」页，这里不写）
    if (kind === 'sidepass') {
      if (!withKey) continue
      const isDefault = base.default?.entry === entry.id
      rows.push({
        id: entry.id, kind, name: entry.name || entry.id,
        note: '',
        tags: isDefault ? [t('modelPage.tagDefault')] : [],
        withKey: true, broken: false, isDefault, canBeDefault: true, whyNot: null,
        concurrency: SIDEPASS_CONCURRENCY, canSetConcurrency: false, models: [],
        buttons: [{ id: 'go-user', label: t('modelPage.goUser') }],
      })
      continue
    }
    const broken = isBroken(entry.id) === true
    const canBeDefault = withKey && !broken
    const isDefault = base.default?.entry === entry.id
    const buttons = []
    if (kind === 'deepseek' && withKey) {
      buttons.push({ id: 'change-key', label: t('modelPage.changeKey') })
      buttons.push({ id: 'remove-key', label: t('modelPage.removeKey') })
    }
    // 没填密钥：先给「填写密钥」（点了展开密钥框）；一条能用的都没有时下面直接展开、不摆这个按钮
    if (kind === 'deepseek' && !withKey) buttons.push({ id: 'change-key', label: t('modelPage.fillKey') })
    if (kind === 'custom') {
      buttons.push({ id: 'add-model', label: t('modelPage.addModel') })
      buttons.push({ id: 'remove', label: t('modelPage.remove') })
    }
    const tags = []
    if (kind === 'custom') tags.push(t('modelPage.tagCustom'))
    if (isDefault) tags.push(t('modelPage.tagDefault'))
    rows.push({
      id: entry.id,
      kind,
      name: entry.name || entry.id,
      note: noteOf(entry, kind, { withKey, broken, maskedKey: typeof maskedKey === 'function' ? maskedKey(entry.id) : maskedKey }),
      tags,
      withKey,
      broken,
      isDefault,
      canBeDefault,
      whyNot: canBeDefault ? null : broken ? KEY_BROKEN_TEXT : WHY_NOT_KEY,
      // 这一条线路同一时间最多几个请求：0 表示不限。用得了的才摆（没密钥的摆了也没用，还占地方）
      concurrency: Number.isInteger(entry.concurrency) && entry.concurrency > 0 ? entry.concurrency : 0,
      canSetConcurrency: canBeDefault,
      // DeepSeek 的密钥框一开始展不展开：一条能用的都没有才展开（下面统一算）
      keyOpen: false,
      // 这一把钥匙底下的模型：界面上一个一个列出来，各自带一个「改」
      models: kind === 'custom'
        ? (entry.models || []).map((model) => ({ id: model.id, name: model.name || model.id }))
        : [],
      buttons,
    })
  }
  // DeepSeek 没填密钥：别的都用不了就直接展开密钥框（第一件事就是填它）；
  // 别的能用（比如用着公司模型，展开的话 DeepSeek 那个空框最抢眼）就收起来，只留「填写密钥」
  if (!rows.some((row) => row.canBeDefault)) {
    for (const row of rows) {
      if (row.kind !== 'deepseek' || row.withKey) continue
      row.keyOpen = true
      row.buttons = row.buttons.filter((one) => one.id !== 'change-key')
    }
  }
  // 次序：三块固定，同一类里照清单原来的先后
  return rows.map((row, i) => ({ row, i })).sort((a, b) => (ORDER[a.row.kind] - ORDER[b.row.kind]) || (a.i - b.i)).map((x) => x.row)
}

// 默认那一行选不了时提醒一句，能选就返回 null
export function rowsWarning(rows) {
  const row = (rows || []).find((item) => item && item.isDefault)
  return row && !row.canBeDefault ? BROKEN_DEFAULT_TEXT : null
}

// 动作返回的 rows 要跟页面刚画的一样：hasKey 缺了就现读；坏钥匙、打码也照传，
// 不然动一下以后 DeepSeek 那行的打码就变回占位的样子（P2-7）。
// removeKey / removeCustom 自带 keyring；chooseDefault 不碰钥匙，hasKey 由 view 传进来。
function viewOf(files, keyring, view) {
  const given = view && typeof view === 'object' ? view : {}
  return {
    hasKey:
      typeof given.hasKey === 'function' ? given.hasKey : (id) => keyring?.has(id) === true,
    ...(typeof given.brokenKey === 'function' ? { brokenKey: given.brokenKey } : {}),
    ...(given.maskedKey !== undefined ? { maskedKey: given.maskedKey } : {}),
  }
}

// 换默认时这条能不能接住：有钥匙、读得出（跟圆点能不能选同一个口径）
export function usableOf(view) {
  const has = typeof view?.hasKey === 'function' ? view.hasKey : () => false
  const broken = typeof view?.brokenKey === 'function' ? view.brokenKey : () => false
  return (id) => has(id) === true && broken(id) !== true
}

// 删掉某把钥匙以后清单长什么样（不写盘）：删的是默认那条就换一条还能用的（设置窗先拿它算要不要重起 dsh）
export function catalogWithoutKey(catalog, id, view = {}) {
  if (catalog?.default?.entry !== id) return catalog
  const usable = usableOf(view)
  return { ...catalog, default: fallbackDefault(catalog, (one) => one !== id && usable(one), id) }
}

function answer(ok, message, catalog, view) {
  const rows = modelRows({ catalog, ...view })
  return { ok, message, rows, warning: rowsWarning(rows) }
}

// 选默认：圆点只挑条目，模型用该条目第一个，档位留空。选不了的（没钥匙）不写盘。
export function chooseDefault(files, id, view = {}) {
  const fresh = viewOf(files, null, view)
  const catalog = loadCatalog(files.catalog)
  const row = modelRows({ catalog, ...fresh }).find((item) => item.id === id)
  if (!row) return answer(false, '', catalog, fresh)
  if (!row.canBeDefault) return answer(false, row.whyNot || WHY_NOT_KEY, catalog, fresh)
  const entry = catalog.entries.find((item) => item && item.id === id)
  const first = entry && Array.isArray(entry.models) ? entry.models[0] : null
  const picked = first ? setDefault(catalog, { entry: id, model: first.id, effort: null }) : null
  if (!picked || !picked.ok) {
    return answer(false, picked ? picked.errors[0] : '', catalog, fresh)
  }
  saveCatalog(files.catalog, picked.catalog)
  return answer(true, '', picked.catalog, fresh)
}

// DeepSeek 钥匙框的「保存」：不再先测，测没测通都存（空着才拦）；tested 是页面上最后一次「测试」的结果，
// 'failed' 就在模型页上面写一句「没测通，先存下了」。要不要重起 dsh 由设置窗那边先问过。
// 回 { ok, message }，模型页那一包由设置窗那边照常拼。
export function saveDeepseekKey(keyring, key, { tested = '' } = {}) {
  const text = String(key ?? '').trim()
  if (!text) return { ok: false, message: t('probe.empty') }
  // 有中文、全角、空格的一定用不了（放不进请求头）：没测通照存那条规矩不管它，直接说
  if (keyLooksWrong(text)) return { ok: false, message: t('probe.keyFormat') }
  const saved = keyring.save('deepseek', text)
  if (!saved || saved.ok !== true) return { ok: false, message: saved?.message || t('common.saveFailed') }
  return { ok: true, message: tested === 'failed' ? t('common.savedUnverified') : '' }
}

// 删一把钥匙：条目留在清单里，那一行变回「还没填钥匙」；删的是默认条目时换到还能用的一条
// （先通行证，再有密钥的），都用不了才留着、顶上提醒。
export function removeKey(files, keyring, id, view = {}) {
  const fresh = viewOf(files, keyring, view)
  const catalog = loadCatalog(files.catalog)
  const next = catalogWithoutKey(catalog, id, fresh)
  // 清单先写、钥匙后删：读进来的清单还带着这把钥匙的密文，后写清单会把它写回去
  if (next !== catalog) saveCatalog(files.catalog, next)
  keyring.remove(id)
  return answer(true, '', next, fresh)
}

// 删一条自定义：先删条目再删钥匙；删的是默认时换到还能用的一条（removeEntry 的规矩）。
export function removeCustom(files, keyring, id, view = {}) {
  const fresh = viewOf(files, keyring, view)
  const catalog = loadCatalog(files.catalog)
  const removed = removeEntry(catalog, id, { usable: usableOf(fresh) })
  if (!removed.ok) return answer(false, removed.errors[0], catalog, fresh)
  keyring.remove(id)
  saveCatalog(files.catalog, removed.catalog)
  return answer(true, '', removed.catalog, fresh)
}

// 删一个模型（条目留着，钥匙也留着）：这个模型没了。
export function removeModel(files, id, modelId, view = {}) {
  const fresh = viewOf(files, null, view)
  const catalog = loadCatalog(files.catalog)
  const removed = removeModelFromCatalog(catalog, id, modelId)
  if (!removed.ok) return answer(false, removed.errors[0], catalog, fresh)
  saveCatalog(files.catalog, removed.catalog)
  return answer(true, '', removed.catalog, fresh)
}

// —— 用户页输体验码：说哪一句 ——
// 输码没成的几种说法（跟首次运行那边同一套字）
export const CODE_ERRORS = { bad: 'firstRun.codeError_bad', expired: 'firstRun.codeError_expired', limit: 'firstRun.codeError_limit', removed: 'firstRun.codeError_removed', bound: 'firstRun.codeError_bound', net: 'firstRun.codeError_net', other: 'firstRun.codeError_other' }

// 用户输的原文 + 核码的结果 → 一句给人看的话。
// 输错的可能性（位数不对、混进了字符、O 和 0 抄混了）照首次运行那套字说（app/byok/code-hint.mjs）；
// 别的错（过期、绑满、已经兑换）各有自己那一句，codeHint 说不清就回那一句。
export function codeMessage(raw, checked = {}) {
  const hint = codeHint(raw, checked)
  if (hint) return hint
  return t(CODE_ERRORS[checked?.kind] || CODE_ERRORS.other)
}

// —— 删东西的时候问哪一句 ——
// 删模型、删条目：只有真有任务在用被删的模型才问一句（「删除模型会中断正在使用它的任务」），
// 没人用就直接删，不问「要不要重起」。
// 不用「要不要重起」那套的理由：删模型不改钥匙，acp 那行也不因为删一个模型而变——
// 退出通行证以后清单里的默认模型正好是被删的那个时，那套算法会把「默认模型没了」这一头的
// 差异算成「acp 那行的模型变了」，冒出一句「编辑模型会中断已有会话」，问错了。
export function deleteAskOf(plan, isConfirmed) {
  if (isConfirmed === true) return null
  if (!plan || plan.ask !== 'delete') return null
  return { kind: 'delete', text: t('modelPage.deleteAsk'), stage: 'before' }
}

// 删掉的正好是默认那个模型：默认换到还能用的那条（不然清单里的默认指着没了的模型，任务起不来）
export function defaultAfterModel(catalog, entryId, modelId, view = {}) {
  if (catalog?.default?.entry !== entryId || catalog?.default?.model !== modelId) return catalog
  return { ...catalog, default: fallbackDefault(catalog, usableOf(view)) }
}

// 改一把密钥的并发上限：0 表示不限。
export function setConcurrency(files, id, value, view = {}) {
  const fresh = viewOf(files, null, view)
  const catalog = loadCatalog(files.catalog)
  const num = Number(value)
  const limit = Number.isInteger(num) && num >= 0 ? num : 0
  const updated = updateEntry(catalog, id, { concurrency: limit })
  if (!updated.ok) return answer(false, updated.errors[0], catalog, fresh)
  saveCatalog(files.catalog, updated.catalog)
  return answer(true, '', updated.catalog, fresh)
}
