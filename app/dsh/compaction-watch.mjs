// 快压缩时提醒 bot 存记忆：dsh 不报「快要压缩了」，桌伴自己按 dsh 的公式算触发点，
// 算出离压缩还差多少，就在两轮之间悄悄给 bot 发一句「把要紧的存进今天的 memory 文件」。
// 这里只管「什么时候提醒」和「提醒的那句话」；接 ACP 事件、真去发那句话是主进程的事。

import { t } from '../copy/copy.mjs'

// dsh 的压缩余量默认值（compaction-basic 的 headroomTokens）
export const DEFAULT_HEADROOM = 65_536

// 压缩门槛的固定数（词元）：窗口再大也到这个数就压。上下文窗口 1M 的模型按 0.8 的比例要等到七八十万才压，
// 压缩前那一轮缓存整段失效、按没命中算钱，十二轮「收到」就把周额度从 18% 吃到 45%；
// 照 autoCompactWindow 的思路压到固定数。dsh 只认比例不认绝对数，同一个数在 app/dsh/models.mjs
// 里按窗口换算成比例写进路线配置（跟清单一起重写，换模型跟着变），这边算提醒点用同一个数，
// 两边一致才不会先压缩后提醒（先记忆再压缩的顺序不能乱）
//
// 这个数是真用量（服务端报的那个词元数）。dsh 判断压不压拿的也是真用量：
// token-meter 的 measurement.totalTokens 以服务端报的那个数为锚（payload dsh-token-meter/src/index.ts 的 measure()），
// 门槛按真用量写比例（app/dsh/models.mjs 的 compactThresholdRatio）。
// 两边指的是同一个真用量：这边到 17 万（20 万提前 3 万）提醒存记忆，dsh 那边到 20 万就压，
// 顺序不能反（先记忆再压缩）
export const COMPACT_CAP = 200_000

// dsh 的触发点公式：floor(min(size × ratio, size − 输出上限 − 余量))，再压到固定数
export function compactTrigger({ size, maxOutput, headroom = DEFAULT_HEADROOM, ratio = 0.8 } = {}) {
  const w = Number(size)
  const o = Number(maxOutput)
  const h = headroom === null || headroom === undefined ? DEFAULT_HEADROOM : Number(headroom)
  const r = ratio === null || ratio === undefined ? 0.8 : Number(ratio)
  if (!Number.isFinite(w) || !Number.isFinite(o) || !Number.isFinite(h) || !Number.isFinite(r)) return 0
  if (w <= 0 || o <= 0 || h < 0 || r <= 0) return 0
  const trigger = Math.floor(Math.min(w * r, w - o - h, COMPACT_CAP))
  // 算不出正数就是不知道，不提醒
  return trigger > 0 ? trigger : 0
}

// 离触发点差这么多就该提醒了。
// 不用 OpenClaw 那个 4000：实测读一份文件一步就涨约 7000，太紧，放宽到 5%，最少 3 万。
export function flushMargin(trigger) {
  const t = Number(trigger)
  if (!Number.isFinite(t) || t <= 0) return 0
  return Math.max(30_000, Math.floor(t * 0.05))
}

// 压缩以后用量降了多少算「新的一段对话」：少 3 万以上，或者（掉到提醒线以下时）少了至少一成
const DROP_ABSOLUTE = 30_000
const DROP_RATIO = 0.1

// 每个会话一份小状态：上一次报的用量、这一轮压缩周期里提醒过没有。
export function createFlushWatch({ limitsOf } = {}) {
  const states = new Map()

  return {
    // limitsOf(sessionId) 给这条会话用的 { maxOutput, headroom }；给不出来就什么都不做。
    onUsage(sessionId, update) {
      if (typeof sessionId !== 'string' || sessionId === '') return false
      const used = Number(update?.used)
      const size = Number(update?.size)
      if (!Number.isFinite(used) || used < 0) return false
      if (!Number.isFinite(size) || size <= 0) return false

      let limits = null
      try {
        limits = typeof limitsOf === 'function' ? limitsOf(sessionId) : null
      } catch {
        return false
      }
      if (!limits || typeof limits !== 'object') return false

      const trigger = compactTrigger({ size, maxOutput: limits.maxOutput, headroom: limits.headroom })
      if (trigger <= 0) return false

      const state = states.get(sessionId) ?? { lastUsed: null, reminded: false }
      const margin = flushMargin(trigger)
      // 压缩复位：用量跟上次比降了一截 = 新的一段对话，重新武装，下一次快到门槛再提醒一次。
      // 不用「掉一半」：实测压完还剩 11 万 8 千（压之前 22 万），掉一半以下判不出来，
      // 提醒就再也不会来（第二个周期过了 20 万都没存记忆）。
      // 「降了一截」取两种：少 3 万以上，或者掉到提醒线以下而且少了至少一成
      // （小窗口的模型压完只掉一点点，但掉到提醒线以下就说明是新的一段）。
      const dropped = state.lastUsed === null ? 0 : state.lastUsed - used
      const rearm = state.lastUsed !== null
        && (dropped >= DROP_ABSOLUTE || (used < trigger - margin && dropped >= state.lastUsed * DROP_RATIO))
      if (rearm) state.reminded = false
      state.lastUsed = used
      states.set(sessionId, state)

      if (state.reminded) return false
      if (trigger - used < margin) {
        state.reminded = true
        return true
      }
      return false
    },

    // 会话关了、对话清空了：状态一起清掉
    forget(sessionId) {
      states.delete(sessionId)
    },
  }
}

// 提醒的那句话。day 是 YYYY-MM-DD，存到 memory/<day>.md。
export function flushPrompt(day) {
  const d = typeof day === 'string' && day !== '' ? day : today()
  return t('flush.prompt', { day: d })
}

// 这一轮回答不显示：正好是 NO_REPLY
export function isSilent(text) {
  if (typeof text !== 'string') return false
  return text.trim() === 'NO_REPLY'
}

// 没给日期就用今天（本机时区）
function today() {
  const now = new Date()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${m}-${day}`
}
