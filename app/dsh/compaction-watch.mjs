// 快压缩时提醒 bot 存记忆：dsh 不报「快要压缩了」，桌伴自己按 dsh 的公式算触发点，
// 算出离压缩还差多少，就在两轮之间悄悄给 bot 发一句「把要紧的存进今天的 memory 文件」。
// 这里只管「什么时候提醒」和「提醒的那句话」；接 ACP 事件、真去发那句话是主进程的事。

import { t } from '../copy/copy.mjs'

// dsh 的压缩余量默认值（compaction-basic 的 headroomTokens）
export const DEFAULT_HEADROOM = 65_536

// dsh 的触发点公式：floor(min(size × ratio, size − 输出上限 − 余量))
export function compactTrigger({ size, maxOutput, headroom = DEFAULT_HEADROOM, ratio = 0.8 } = {}) {
  const w = Number(size)
  const o = Number(maxOutput)
  const h = headroom === null || headroom === undefined ? DEFAULT_HEADROOM : Number(headroom)
  const r = ratio === null || ratio === undefined ? 0.8 : Number(ratio)
  if (!Number.isFinite(w) || !Number.isFinite(o) || !Number.isFinite(h) || !Number.isFinite(r)) return 0
  if (w <= 0 || o <= 0 || h < 0 || r <= 0) return 0
  const trigger = Math.floor(Math.min(w * r, w - o - h))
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
      // used 突然掉到上次的一半以下 = 压缩过了，新的一段对话开始，可以再提醒
      if (state.lastUsed !== null && used < state.lastUsed / 2) {
        state.reminded = false
        state.lastUsed = used
        states.set(sessionId, state)
        return false
      }
      state.lastUsed = used
      states.set(sessionId, state)

      if (state.reminded) return false
      if (trigger - used < flushMargin(trigger)) {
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
