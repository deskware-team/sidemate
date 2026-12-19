import { envName } from '../models/keys.mjs'
import { COMPACT_CAP, DEFAULT_HEADROOM } from './compaction-watch.mjs'

// DeepSeek 条目走 dsh 内置的 llm-deepseek，不进 pi-ai。
const DEEPSEEK_ROUTE = 'deepseek-official'

// 字符串值一律按 JSON 的双引号形式写，名字里的冒号和 # 不会破坏 YAML 结构。
function q(value) {
  return JSON.stringify(String(value))
}

// 重试由 dsh 自己管（dsh-llm-retry）；桌伴的补丁不写重试策略。
// dsh 的默认是「正常」模式——最多 5 次、间隔 0.5–10 秒、抖动 0.1，
// 空回复（EMPTY_RESPONSE）也重试；重试的码是那五个：
// EMPTY_RESPONSE、RATE_LIMIT、SERVER、TIMEOUT、TRANSPORT。
//
// 桌伴自己也不在外面套一层重试：再发一次 session/prompt 会把用户那句话在会话里再记一遍，
// 模型以为要求又说了一遍、可能从头重做；dsh 的重试只重发那一次模型请求。
//
// dsh 的重试事件（llm/retry）留在它自己内部：会话投影缓存那一行只有 {retry, retryId}
// （payload dsh-llm-retry/lib/index.js），ACP 也只转发 assistant/tool 事件。
// 所以桌伴自己挂一个小插件（app/dsh/retry-plugin.mjs），把每次重试的
// 种类、第几次、等几秒一行一行写给桌伴，等待行照那个出，次数不漏号；
// 这一轮最后那次失败（dsh 的码、HTTP 状态、原文）也由那个插件写来。

// 清单条目在 dsh 里的路线名。
export function providerOf(entryId) {
  if (entryId === 'deepseek') return DEEPSEEK_ROUTE
  return entryId
}

// 会话里选模型的值：不是裸模型名，是 JSON 序列化的 [路线, 模型]。
export function choiceValue(entryId, modelId) {
  return JSON.stringify([providerOf(entryId), modelId])
}

function modelBaseLines(model) {
  return [`          - id: ${q(model.id)}`, `            name: ${q(model.name || model.id)}`]
}

// 思考档位：空档位写成 false（非推理模型）；每档的值是用户填的「发送值」，
// off 留空就什么都不发，其余档位没填值就照档位名发。
function effortsLines(efforts, effortValues) {
  if (!Array.isArray(efforts) || efforts.length === 0) return ['            reasoningEfforts: false']
  const values = effortValues && typeof effortValues === 'object' ? effortValues : {}
  const lines = ['            reasoningEfforts:']
  for (const effort of efforts) {
    const fallback = effort === 'off' ? '' : effort
    const given = Object.prototype.hasOwnProperty.call(values, effort) ? String(values[effort] ?? '') : fallback
    lines.push(given === '' ? `              ${q(effort)}:` : `              ${q(effort)}: ${q(given)}`)
  }
  return lines
}

// rc.3 里没写容量的自定义模型按 1M/128K 处理（dsh-llm-pi-ai 的默认值）。
// 自己写明：换模型前 dsh 要先压缩，压缩按这个窗口算，写不明就当 1M，容易压得太晚。
export const DEFAULT_CONTEXT_WINDOW = 1_000_000
export const DEFAULT_MAX_TOKENS = 128_000

function customModelLines(model) {
  const lines = modelBaseLines(model)
  lines.push(`            contextWindow: ${model.contextWindow ?? DEFAULT_CONTEXT_WINDOW}`)
  lines.push(`            maxTokens: ${model.maxTokens ?? DEFAULT_MAX_TOKENS}`)
  lines.push(...effortsLines(model.efforts, model.effortValues))
  lines.push(model.vision === true ? '            input: ["text", "image"]' : '            input: ["text"]')
  // 思考参数格式：用户在下拉里选的那一种，写成 pi-ai 的 compat.thinkingFormat
  if (typeof model.thinkingFormat === 'string' && model.thinkingFormat !== '') {
    lines.push('            compat:')
    lines.push(`              thinkingFormat: ${q(model.thinkingFormat)}`)
  }
  return lines
}

// 压缩门槛的固定数（词元）：上下文真用到这个数就压，窗口再大也压。
// 跟 app/dsh/compaction-watch.mjs 的 COMPACT_CAP 同一个数（那边拿服务端报的真用量算提醒点）。
// dsh 的 compaction-basic 只认比例（thresholdRatio，默认 0.8），这里按窗口换算成比例写进 modelPolicies。
// 这份补丁跟模型清单一起重写（换模型跟着变）
export const COMPACT_CAP_TOKENS = COMPACT_CAP

// dsh 判断压不压，比的是真用量：token-meter 的 measurement.totalTokens 以服务端报的那个词元数为锚
// （payload dsh-token-meter/src/index.ts 的 measure()：请求头一样、而且服务报的用量不比估的少，就拿真用量当基数）。
// 0.5.2 复测：门槛写成真用量 20 万 ÷ 2.5 会变成 8 万，一轮里连着压；所以门槛不折算，直接按真用量写比例。
// 只有压完留下的尾巴按 dsh 自己的估法算（它挑哪一段压、留多少尾巴时估的是 4 个字符 1 个词元）。
export function compactThresholdRatio(contextWindow) {
  const w = Number(contextWindow)
  if (!Number.isFinite(w) || w <= 0) return null
  const real = Math.min(COMPACT_CAP_TOKENS, Math.floor(w * 0.8))
  return real / w
}

// 压完原样留下的尾巴（dsh 估的词元，4 个字符 1 个）：写死 2 万，中文约合真 5 万，
// 加上系统提示约 2.2 万，压完还剩 7–9 万真用量，远低于 20 万的门槛，下一轮不会连着压。
// dsh 校验保留数必须小于它折出来的门槛，窗口小的线路按门槛的四分之一取小。
export const COMPACT_RETAIN_TOKENS = 20_000
export const COMPACT_RETAIN_RATIO = 0.25

// dsh 内置目录里 DeepSeek 两台的窗口都是 1048576（payload dsh-llm-deepseek/src/models.ts 的 OFFICIAL_CONTEXT_WINDOW）；
// 清单里 DeepSeek 那条不写容量，压缩比例按这个算
const DEEPSEEK_CONTEXT_WINDOW = 1_048_576

// 一条压缩门槛补丁：DeepSeek 官方那条不走 pi-ai，但门槛照样要写，provider 用它在 dsh 里的路线名。
// 模型 id 不成样的不写（空 id 的策略行会让 dsh 拒绝加载整个插件）。
// 门槛比的是真用量，比例 = min(20 万, 窗口×0.8) ÷ 窗口；
// 保留数（压完原样留下的尾巴）是 dsh 的估法单位，写死 2 万、窗口小的按门槛的四分之一取小，
// 必须小于门槛（大了 dsh 拒绝加载整个插件，小了压完还在门槛上面、一轮里连压两次）
function thresholdPolicy(provider, model, contextWindow, maxTokens) {
  if (typeof provider !== 'string' || !provider || typeof model !== 'string' || !model) return null
  const ratio = compactThresholdRatio(contextWindow)
  if (ratio === null) return null
  const w = Number(contextWindow)
  // dsh 那边真正拿来比的门槛：窗口 × 比例，但不能超过「窗口减输出上限减余量」
  const room = w - Number(maxTokens)
  const budget = room - (headroomTokens(contextWindow, maxTokens) ?? DEFAULT_HEADROOM)
  if (budget <= 0) return null
  const threshold = Math.min(Math.floor(w * ratio), budget)
  const retain = Math.min(COMPACT_RETAIN_TOKENS, Math.floor(threshold * COMPACT_RETAIN_RATIO))
  if (retain <= 0 || retain >= threshold) return null
  return { provider, model, thresholdRatio: ratio, retainTokens: retain }
}

// 换模型前 dsh 会先压缩：余量是 65536，窗口不够大就压不了，报 MODEL_SWITCH_COMPACTION_FAILED。
// 窗口小的线路单独给一份余量（按剩下的一成多算），压得动就行。
export function headroomTokens(contextWindow, maxTokens) {
  const w = Number(contextWindow)
  const o = Number(maxTokens)
  if (!Number.isFinite(w) || !Number.isFinite(o)) return null
  const room = w - o
  if (room <= 0) return null
  if (room > 65_536) return null
  return Math.max(1024, Math.floor(room / 4))
}

// 自定义线路：不写重试策略，照 dsh 默认。
// 桌伴通行证那条多带三个头：本机设备号、电脑名、桌伴版本（服务器数「一个码几台电脑」、风控记录用；见 app/models/sidepass-account.mjs）
function customLines(entry, passHeaders) {
  const lines = [
    `      ${entry.id}:`,
    `        displayName: ${q(entry.name || entry.id)}`,
    `        apiKeyEnv: ${q(envName(entry.id))}`,
    `        api: ${q(entry.protocol === 'anthropic' ? 'anthropic-messages' : 'openai-completions')}`,
    `        baseURL: ${q(entry.baseUrl)}`,
  ]
  const heads = entry.pass === true && passHeaders && typeof passHeaders === 'object' ? Object.entries(passHeaders).filter(([, v]) => typeof v === 'string' && v !== '') : []
  if (heads.length) {
    lines.push('        headers:')
    for (const [name, value] of heads) lines.push(`          ${name}: ${q(value)}`)
  }
  lines.push('        models:')
  for (const model of entry.models) lines.push(...customModelLines(model))
  return lines
}

// 把模型清单变成 pi-ai 的路线配置：自定义条目各占一条路线，
// 钥匙只写环境变量名，绝不写钥匙值；DeepSeek 条目不进来（走现有的 llm-deepseek）。
export function routesYaml(catalog, options) {
  const entries = Array.isArray(catalog?.entries) ? catalog.entries : []
  const routes = []
  const taken = new Set()
  // 窗口小的线路要单独给压缩留余量；0.8 倍窗口超过固定数的要压门槛（两样都写就写在同一条里）
  const policies = []
  for (const entry of entries) {
    if (!entry || taken.has(entry.id)) continue
    if (entry.kind === 'deepseek') {
      for (const model of Array.isArray(entry.models) ? entry.models : []) {
        const one = thresholdPolicy(DEEPSEEK_ROUTE, model.id, DEEPSEEK_CONTEXT_WINDOW, DEFAULT_MAX_TOKENS)
        if (one) policies.push(one)
      }
      continue
    }
    if (entry.kind !== 'custom') continue
    if (!Array.isArray(entry.models) || entry.models.length === 0) continue
    taken.add(entry.id)
    routes.push(...customLines(entry, options?.passHeaders))
    for (const model of entry.models) {
      const contextWindow = model?.contextWindow ?? DEFAULT_CONTEXT_WINDOW
      const maxTokens = model?.maxTokens ?? DEFAULT_MAX_TOKENS
      const headroom = headroomTokens(contextWindow, maxTokens)
      const threshold = thresholdPolicy(entry.id, model.id, contextWindow, maxTokens)
      if (headroom === null && threshold === null) continue
      policies.push({
        provider: entry.id,
        model: model.id,
        ...(threshold ? { thresholdRatio: threshold.thresholdRatio, retainTokens: threshold.retainTokens } : {}),
        ...(headroom !== null ? { headroomTokens: headroom } : {}),
      })
    }
  }
  // 空壳线路（ghosts）：清单里已经没有的线路（退出了通行证）照样登记一条，不带请求头，钥匙变量也没人填。
  // dsh 接老会话时要先找回上一轮用的那条线路，找不到就回 Internal error（no adapter registered for provider），
  // 任务窗报「这一步没做成」（12-11 退出通行证、换 DeepSeek 接着说）。有这个壳就接得上，接上马上切到现在选的模型。
  for (const entry of Array.isArray(options?.ghosts) ? options.ghosts : []) {
    if (!entry || entry.kind !== 'custom' || taken.has(entry.id)) continue
    if (!Array.isArray(entry.models) || entry.models.length === 0) continue
    taken.add(entry.id)
    routes.push(...customLines({ ...entry, pass: false }, null))
  }
  const providers = routes.length === 0 ? ['    providers: {}'] : ['    providers:', ...routes]
  const lines = [
    '# 由模型清单生成的路线配置：覆盖的是 pi-ai 的整行 config。',
    '- id: llm-pi-ai',
    '  config:',
    ...providers,
  ]
  if (policies.length > 0) {
    lines.push(
      '- id: compaction-basic',
      '  config:',
      '    modelPolicies:',
    )
    for (const policy of policies) {
      lines.push(
        `      - provider: ${q(policy.provider)}`,
        `        model: ${q(policy.model)}`,
        ...(policy.thresholdRatio !== undefined ? [`        thresholdRatio: ${policy.thresholdRatio}`] : []),
        ...(policy.retainTokens !== undefined ? [`        retainTokens: ${policy.retainTokens}`] : []),
        ...(policy.headroomTokens !== undefined ? [`        headroomTokens: ${policy.headroomTokens}`] : []),
      )
    }
  }
  lines.push('')
  return lines.join('\n')
}

// 思考档位要以当前回包为准：回包里有这个档位才返回它，否则空。
export function pickEffort(configOptions, wanted) {
  const effort = (Array.isArray(configOptions) ? configOptions : []).find((item) => item && item.id === 'reasoning_effort')
  if (!effort || !Array.isArray(effort.options)) return null
  return effort.options.some((option) => option && option.value === wanted) ? wanted : null
}

// 模型选项是分组的，组里再有 options；能找到这个值才算一个可用的选择。
export function hasChoice(configOptions, value) {
  const model = (Array.isArray(configOptions) ? configOptions : []).find((item) => item && item.id === 'model')
  if (!model || !Array.isArray(model.options)) return false
  for (const option of model.options) {
    if (Array.isArray(option?.options)) {
      if (option.options.some((item) => item && item.value === value)) return true
    } else if (option && option.value === value) {
      return true
    }
  }
  return false
}

// 这一轮要的重试策略：给「等不起重试」的场合用（测试里 429/500 的重试要调短）。
// dsh 的重试策略挂在 DeepSeek 那条线路的配置里（payload dsh-llm/lib/index.js 的 RetryPolicySchema）：
// mode、maxRetries、retryableCodes、backoff{initialDelayMs、maxDelayMs、jitterRatio}。
// 写出来是一份补丁：起 dsh 的时候挂上去，只影响这一轮的这个进程。
// 桌伴自己的线路照 dsh 的默认（最多 5 次、间隔 0.5–10 秒），不写这份补丁。
export function retryPolicyYaml(policy) {
  const maxRetries = Number(policy?.maxRetries)
  const initialDelayMs = Number(policy?.initialDelayMs)
  const maxDelayMs = Number(policy?.maxDelayMs)
  if (!Number.isFinite(maxRetries) || maxRetries < 0) return ''
  if (!Number.isFinite(initialDelayMs) || initialDelayMs <= 0) return ''
  if (!Number.isFinite(maxDelayMs) || maxDelayMs <= 0) return ''
  return [
    '# 这一轮的重试策略（app/dsh/models.mjs 生成）：只影响挂上这份补丁的这个 dsh 进程。',
    '- id: llm-deepseek',
    '  config:',
    '    retryPolicy:',
    '      mode: normal',
    `      maxRetries: ${maxRetries}`,
    '      backoff:',
    `        initialDelayMs: ${initialDelayMs}`,
    `        maxDelayMs: ${maxDelayMs}`,
    '        jitterRatio: 0',
    '',
  ].join('\n')
}

// 搜索地址的补丁：改 web-deepseek-api 这一行的 config。
// searchBaseURL 是 Search API 的地址（带路径前缀，/search 由 dsh 接）；不写钥匙那一项时，
// dsh 自己找对话那条线路的凭据，没有凭据就把 web_search 从那一次请求里撤掉。
export function searchPatchYaml(baseUrl, apiKeyEnv) {
  const lines = [
    '- id: web-deepseek-api',
    '  config:',
    `    searchBaseURL: ${JSON.stringify(String(baseUrl))}`,
  ]
  if (typeof apiKeyEnv === 'string' && apiKeyEnv !== '') lines.push(`    searchApiKeyEnv: ${JSON.stringify(apiKeyEnv)}`)
  lines.push('')
  return lines.join('\n')
}

// 用户没有 DeepSeek 钥匙时挂这份补丁。llm-deepseek 只在手写目录与内置目录完全一致、
// 且端点是官方 API 时才去请求 GET /models 列目录；给它一份只有一项的手写目录后，
// 列目录请求就此停止。没有钥匙时真正的推理请求也在发出去之前因缺凭据失败，
// 所以 DeepSeek 路线不会向官方地址发任何请求。
export function noDeepseekYaml() {
  return [
    '- id: llm-deepseek',
    '  config:',
    '    models:',
    '      - id: "deepseek-v4-flash"',
    '',
  ].join('\n')
}

// 「同时只能 1 个请求」的模型：子智能体关掉。模型一轮里能同时开好几个子智能体，
// 每个子智能体自己发模型请求，会同时有好几个请求在路上，这类模型扛不住。
export function singleRequestYaml() {
  return [
    '# 同时只能 1 个请求的模型：关掉子智能体，免得一轮里同时发好几个请求。',
    '- id: tool-subagent',
    '  disabled: true',
    '- id: tool-subagent-fork',
    '  disabled: true',
    '',
  ].join('\n')
}
