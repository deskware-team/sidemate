import { DEFAULT_CONTEXT_WINDOW, DEFAULT_MAX_TOKENS, choiceValue, headroomTokens, noDeepseekYaml, routesYaml, singleRequestYaml } from '../dsh/models.mjs'
import { loadCatalog } from './catalog.mjs'
import { keyBroken } from './keys.mjs'
import { t } from '../copy/copy.mjs'

// 算不通：带上错误码（Si）和停工那句用哪一条（app/copy/errors.mjs 的 stops），
// message 是填好的那句（新闻那边、日志里用）
function refuse(reason, code, stop, vars) {
  return { ok: false, reason, code, stop, ...(vars ? { vars } : {}), message: t(`stops.${stop}`, vars) }
}

// 线路的类别：通行证那条也是 custom 形状，按 id 认出来
export function routeKind(entry) {
  if (entry?.id === 'sidepass' && entry?.pass === true) return 'sidepass'
  return entry?.kind === 'deepseek' ? 'deepseek' : 'custom'
}

// 找不到条目或模型（Si103）
function missing() {
  return refuse('missing', 'Si103', 'missing')
}

// 在清单里找条目。
function findEntry(catalog, entryId) {
  const entries = Array.isArray(catalog?.entries) ? catalog.entries : []
  return entries.find((entry) => entry && entry.id === entryId) || null
}

// 读 DeepSeek 的钥匙，读不到就是空串。
function readDeepseekKey(keyring) {
  if (!keyring || typeof keyring.read !== 'function') return ''
  try {
    return keyring.read('deepseek') || ''
  } catch {
    return ''
  }
}

// 有没有这把钥匙：DeepSeek 看读得出来，自定义看有没有存过。
export function hasKeyOf(keyring) {
  return (id) => {
    if (id === 'deepseek') return Boolean(readDeepseekKey(keyring))
    if (!keyring || typeof keyring.has !== 'function') return false
    try {
      return keyring.has(id) === true
    } catch {
      return false
    }
  }
}

// 干活前先算清楚：用哪个模型、能不能用、要交给 dsh 什么。
// 算不通就回一句人话，钥匙原文不出现在返回值和话里。
export function resolveModel({ choice, files, keyring } = {}) {
  const catalog = loadCatalog(files?.catalog)
  const fallback = catalog.default && typeof catalog.default === 'object' ? catalog.default : {}

  // 清单里明写了「没有默认」（没有一条能接住的线路，见 catalog.mjs 的 fallbackDefault）的，
  // 跟「默认是 DeepSeek、但没填密钥」一样处理：任务窗说「密钥未填写」；
  // 用过桌伴通行证的在 app/task/pass-out.mjs 换成「通行证退出了」。
  const entryId = choice?.entry || fallback.entry || 'deepseek'
  const entry = findEntry(catalog, entryId)
  if (!entry) return missing()

  const modelId = choice?.model ?? (entryId === fallback.entry ? fallback.model : entry.models?.[0]?.id)
  const model = (entry.models || []).find((item) => item && item.id === modelId)
  if (!model) return missing()

  const effort = choice?.effort !== undefined
    ? choice.effort
    : entryId === fallback.entry
      ? fallback.effort ?? null
      : null

  if (entry.kind === 'deepseek') {
    if (keyBroken(keyring, 'deepseek')) return refuse('key', 'Si101', 'keyBroken')
    if (!readDeepseekKey(keyring)) return refuse('key', 'Si101', 'noKey', { vendor: entry.name || 'DeepSeek' })
    // 清单明写了「没有默认」（退出通行证时一条能接住的都没有），DeepSeek 这把钥匙最后一次测试又没通：
    // 不拿它替用户发请求（x6c P2：退出通行证后照样拿没测通的假密钥发了，回 401），跟没填密钥一样说（用过通行证的说通行证退出了）
    if (!choice?.entry && fallback.entry === '' && entry.lastTest === 'failed') return refuse('key', 'Si101', 'noKey', { vendor: entry.name || 'DeepSeek' })
  }

  if (entry.kind === 'custom') {
    if (keyBroken(keyring, entry.id)) return refuse('key', 'Si101', 'keyBroken')
    if (!hasKeyOf(keyring)(entry.id)) return refuse('key', 'Si101', 'noKey', { vendor: entry.name })
  }

  // DeepSeek 的钥匙照旧带：选了别家模型时，联网搜索也走 DeepSeek 的搜索接口。
  const apiKey = readDeepseekKey(keyring)
  // 自定义模型的钥匙只带这一轮选的那一家：一轮一个 dsh 进程，中途不换模型，别家的钥匙用不上。
  const env = entry.kind === 'custom' && keyring && typeof keyring.env === 'function' ? keyring.env([entry.id]) : {}
  const patchTexts = [routesYaml(catalog)]
  // DeepSeek 路线（dsh 内置的 llm-deepseek）没钥匙时挂一份手写目录，别去官方列目录。
  // 重试策略不归桌伴管了：照 dsh 自己的默认。
  if (!apiKey) patchTexts.push(noDeepseekYaml())
  // 同时只能 1 个请求的模型：子智能体关掉，免得一轮里同时发好几个请求。
  if (model.singleConcurrent === true) patchTexts.push(singleRequestYaml())

  return {
    ok: true,
    apiKey,
    env,
    patchTexts,
    model: { value: choiceValue(entry.id, model.id), effort: effort ?? null },
    // 这一轮用的是哪个条目、哪个模型：排队（每把密钥的并发上限）按条目算
    entry: entry.id,
    modelId: model.id,
    vendor: entry.name,
    // 走的哪一类线路（用量记录、分享统计数据按这个分）：sidepass / deepseek / custom
    route: routeKind(entry),
    // dsh 什么时候自动压缩要用的两个数（快压缩时提醒 bot 存记忆，app/dsh/compaction-watch.mjs）：
    // 这条线路的输出上限、余量。DeepSeek 官方线路 dsh 按 256000 算（rc.5 实测）；自定义的照清单
    limits: entry.kind === 'deepseek'
      ? { maxOutput: DEEPSEEK_MAX_OUTPUT, headroom: 65_536 }
      : { maxOutput: model.maxTokens ?? DEFAULT_MAX_TOKENS, headroom: headroomTokens(model.contextWindow ?? DEFAULT_CONTEXT_WINDOW, model.maxTokens ?? DEFAULT_MAX_TOKENS) ?? 65_536 },
  }
}

// DeepSeek 官方线路上 dsh 用的输出上限
const DEEPSEEK_MAX_OUTPUT = 256_000
