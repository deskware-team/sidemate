// 问题反馈往服务器发的那几件事（后端）：传图、交反馈、看反馈、看图。
//
// 凭据跟问额度一样：Authorization: Bearer 凭据，再加 passHeaders 那几个头（设备号、电脑名、版本）。
// 失败只回机器看得懂的分类（net/auth/limit/too_big/bad/other）和服务器的 type，不回给用户看的中文，
// 密钥、凭据都不进返回值。纯 Node 模块，不引 electron。

// 一张图最大 2 MB
const MAX_IMAGE_BYTES = 2 * 1024 * 1024
const IMAGE_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }
const TIMEOUT_MS = 30_000

// 交一条反馈：先逐张传图（拿到编号），再交正文、图编号、诊断信息。
// 成功回 { ok: true, list, images }，失败回 { ok: false, kind, status, type }
export async function submitFeedback({
  base,
  key,
  headers = {},
  text = '',
  images = [],
  diagnostics = null,
  client = '',
  fetchImpl = fetch,
} = {}) {
  const ids = []
  for (const image of Array.isArray(images) ? images : []) {
    const bytes = image?.bytes
    const type = String(image?.type || '')
    if (!bytes || !IMAGE_TYPES[type]) return { ok: false, kind: 'bad', status: 0, type: 'image' }
    if (bytes.length > MAX_IMAGE_BYTES) return { ok: false, kind: 'too_big', status: 0, type: 'image' }
    const form = new FormData()
    form.append('file', new Blob([bytes], { type }), `image.${IMAGE_TYPES[type]}`)
    const up = await call(fetchImpl, `${base}/v1/sidemate/feedback/upload`, {
      method: 'POST',
      headers: authHeaders(key, headers),
      body: form,
    })
    if (!up.ok) return up
    ids.push(String(up.body?.id ?? ''))
  }
  const payload = {
    text: String(text ?? ''),
    images: ids,
    ...(diagnostics ? { diagnostics } : {}),
    client: String(client || headers['X-Sidemate-Client'] || ''),
  }
  const back = await call(fetchImpl, `${base}/v1/sidemate/feedback`, {
    method: 'POST',
    headers: { ...authHeaders(key, headers), 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (!back.ok) return back
  return { ok: true, list: Array.isArray(back.body?.list) ? back.body.list : [], images: ids }
}

// 看已有的反馈：回 { ok: true, list }
export async function listFeedback({ base, key, headers = {}, fetchImpl = fetch } = {}) {
  const back = await call(fetchImpl, `${base}/v1/sidemate/feedback`, {
    method: 'GET',
    headers: authHeaders(key, headers),
  })
  if (!back.ok) return back
  return { ok: true, list: Array.isArray(back.body?.list) ? back.body.list : [] }
}

// 取一张图：回 { ok: true, bytes, contentType }
export async function feedbackImage({ base, key, headers = {}, name = '', fetchImpl = fetch } = {}) {
  const url = `${base}/v1/sidemate/feedback/image?name=${encodeURIComponent(String(name ?? ''))}`
  let res = null
  try {
    res = await fetchImpl(url, { method: 'GET', headers: authHeaders(key, headers), signal: AbortSignal.timeout(TIMEOUT_MS) })
  } catch {
    return { ok: false, kind: 'net', status: 0, type: '' }
  }
  const status = Number(res?.status) || 0
  if (status < 200 || status >= 300) return { ok: false, kind: kindOf(status), status, type: '' }
  let bytes = null
  try {
    bytes = new Uint8Array(await res.arrayBuffer())
  } catch {
    bytes = null
  }
  if (!bytes) return { ok: false, kind: 'other', status, type: '' }
  return { ok: true, bytes, contentType: String(res.headers?.get?.('content-type') || 'image/jpeg') }
}

// —————————————————————————————— 小的 ——————————————————————————————

// 请求头：凭据 + 通行证那几个头
function authHeaders(key, headers) {
  const rest = headers && typeof headers === 'object' ? headers : {}
  return { Authorization: `Bearer ${String(key ?? '')}`, ...rest }
}

// HTTP 状态码 → 分类：401/403 算凭据不对，429 限流，413 太大，400 请求不对，别的算 other
function kindOf(status) {
  if (status === 401 || status === 403) return 'auth'
  if (status === 429) return 'limit'
  if (status === 413) return 'too_big'
  if (status === 400) return 'bad'
  return 'other'
}

// 发一次请求：2xx 回 { ok: true, body }，别的回 { ok: false, kind, status, type }
async function call(fetchImpl, url, init) {
  let res = null
  try {
    res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) })
  } catch {
    return { ok: false, kind: 'net', status: 0, type: '' }
  }
  const status = Number(res?.status) || 0
  let body = null
  try {
    body = await res.json()
  } catch {
    body = null
  }
  if (status >= 200 && status < 300) return { ok: true, status, body }
  return { ok: false, kind: kindOf(status), status, type: String(body?.error?.type || '') }
}
