// 桌伴通行证：输码登录、看状态、退出。只给主进程用（要联网、要写清单和钥匙）。
// 码先拿去问 sidemate 服务器（核码、记这台电脑），问通了才写清单、存钥匙。
// 码原文只在这里过一下，不进返回值、不进日志。

import { fallbackDefault, loadCatalog, normalizeEntry, saveCatalog, setDefault } from './catalog.mjs'
import { SIDEPASS_BASE_URL, SIDEPASS_ENTRY_ID, SIDEPASS_MODEL_ID, isSidepass, normalizeCode, sidepassEntry } from './sidepass.mjs'

const TIMEOUT_MS = 15_000

// 问服务器：这个码能不能用、什么时候到期。
// 带上这台电脑的编号、电脑名、版本（passHeaders）：服务器核码的同时把这台电脑记上，算「绑定的电脑」里的一台。
// 回 { ok: true, until }（until 是码的 expired_time，-1 表示不过期；码第一次用以前那是「最晚哪天开始用」，
// 不是权益到期日，界面上的有效期用额度接口的，见 sidepass.mjs 的 passUntil），或 { ok: false, kind }：
//   bad 码不对或者停用了 · expired 过期了 · limit 已经绑满了电脑 · removed 这台电脑被解除过 · bound 码已经兑换进微信账号 · net 连不上 · other 别的
export async function checkCode(code, { fetchImpl = fetch, base = SIDEPASS_BASE_URL, headers: extra = {} } = {}) {
  const key = normalizeCode(code)
  if (!key) return { ok: false, kind: 'bad' }
  const headers = { ...extra, Authorization: `Bearer ${key}` }
  let res
  try {
    res = await fetchImpl(`${base}/v1/dashboard/billing/subscription`, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) })
  } catch {
    return { ok: false, kind: 'net' }
  }
  if (res.status === 403) {
    let type = ''
    try { type = String((await res.json())?.error?.type || '') } catch { type = '' }
    const kind = { device_limit: 'limit', device_removed: 'removed', code_bound: 'bound' }[type]
    return { ok: false, kind: kind || 'bad' }
  }
  if (res.status === 401) return { ok: false, kind: 'bad' }
  if (!res.ok) return { ok: false, kind: 'other', status: res.status }
  let body = null
  try { body = await res.json() } catch { return { ok: false, kind: 'other', status: res.status } }
  const until = Number(body?.access_until)
  const now = Math.floor(Date.now() / 1000)
  if (Number.isFinite(until) && until > 0 && until <= now) return { ok: false, kind: 'expired' }
  return { ok: true, until: Number.isFinite(until) && until > 0 ? until : -1 }
}

// 输码登录：码问通了才写。清单里没有通行证那条就加上；还没有能用的默认模型时（首次运行）设成默认。
export async function loginSidepass({ files, keyring, code, name, fetchImpl, base, headers, makeDefault = 'if-none' } = {}) {
  const key = normalizeCode(code)
  const checked = await checkCode(key, { fetchImpl, base, headers })
  if (!checked.ok) return checked
  const saved = saveSidepass({ files, keyring, key, name, makeDefault })
  return saved.ok ? { ok: true, until: checked.until } : saved
}

// 加上通行证以后清单长什么样（不写盘）：设置那边先拿它算要不要重起 dsh，再真的存
export function withSidepass(catalog, { name, keyring, makeDefault = 'if-none' } = {}) {
  let next = catalog
  if (!(catalog.entries || []).some(isSidepass)) {
    next = { ...catalog, entries: [...catalog.entries.filter((one) => one?.id !== SIDEPASS_ENTRY_ID), normalizeEntry(sidepassEntry(name))] }
  }
  const usableDefault = defaultUsable(next, keyring)
  if (makeDefault === true || (makeDefault === 'if-none' && !usableDefault)) {
    const picked = setDefault(next, { entry: SIDEPASS_ENTRY_ID, model: SIDEPASS_MODEL_ID, effort: null })
    if (picked.ok) next = picked.catalog
  }
  return next
}

// 退出以后清单长什么样（不写盘）。默认是通行证的话换到还能用的那条（有密钥、最后一次测试没失败的；
// 跟删默认那条一样走 fallbackDefault），都用不了才回 DeepSeek（任务窗那时说「通行证退出了」，见 app/task/pass-out.mjs）
export function withoutSidepass(catalog, { keyring = null } = {}) {
  const next = { ...catalog, entries: (catalog.entries || []).filter((one) => !isSidepass(one)) }
  if (catalog.default?.entry === SIDEPASS_ENTRY_ID) {
    const usable = (id) => { try { return keyring?.has?.(id) === true } catch { return false } }
    next.default = fallbackDefault(next, usable)
  }
  return next
}

// 写清单、存钥匙（输码登录问通了以后、微信扫码绑好拿到凭据以后都走这里）
export function saveSidepass({ files, keyring, key, name, makeDefault = 'if-none' } = {}) {
  const next = withSidepass(loadCatalog(files.catalog), { name, keyring, makeDefault })
  // 清单先写：钥匙的密文存在清单对应的那一条上，那一条得先在
  saveCatalog(files.catalog, next)
  const saved = keyring.save(SIDEPASS_ENTRY_ID, key)
  if (!saved?.ok) return { ok: false, kind: 'other', message: saved?.message || '' }
  return { ok: true }
}

// 现在的默认模型能不能用：DeepSeek、自定义都要有钥匙（这里只管「还没有能用的」那种情况）
function defaultUsable(catalog, keyring) {
  const id = catalog?.default?.entry
  if (!id) return false
  const entry = (catalog.entries || []).find((one) => one?.id === id)
  if (!entry) return false
  try { return keyring?.has?.(id) === true } catch { return false }
}

// 退出：钥匙删掉、条目删掉；默认是它的话，默认交还给清单（下次读清单时按规则挑）
export function logoutSidepass({ files, keyring } = {}) {
  // 钥匙先删（密文挂在清单那一条上），再把条目从清单里拿掉
  try { keyring?.remove?.(SIDEPASS_ENTRY_ID) } catch { /* 钥匙删不掉也不留条目 */ }
  saveCatalog(files.catalog, withoutSidepass(loadCatalog(files.catalog), { keyring }))
  return { ok: true }
}
