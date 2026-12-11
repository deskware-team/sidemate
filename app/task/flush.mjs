// 快压缩时提醒 bot 存记忆（照开源项目 OpenClaw 的 memory flush）：
// dsh 不报「快要压缩了」，桌伴按 dsh 的公式自己算（app/dsh/compaction-watch.mjs）。
// 一轮结束时离压缩已经不远，就在同一个 dsh 会话里悄悄补一轮：发那句「把要紧的存进今天的 memory 文件，没有就回 NO_REPLY」。
// 这一轮用户看不到：不进对话流、不进对话记录、不出卡、不动小岛。只对 bot 的那段对话做（0.4 那种任务没有记忆文件）。
// 只给主进程用，不引 electron；runTask 和模型都从外面传进来。

import { createFlushWatch, flushPrompt, isSilent } from '../dsh/compaction-watch.mjs'

// 今天的日期 YYYY-MM-DD（本机时区）：memory/<日期>.md 用
function today(now = new Date()) {
  const two = (n) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`
}

// 一段 bot 对话一个：note(context) 在每次 dsh 报用量时记下；after(...) 在一轮正常收场后调，该提醒就补一轮
export function createFlusher({ log = () => {} } = {}) {
  let limits = null
  let last = null
  const watch = createFlushWatch({ limitsOf: () => limits })
  const key = 'bot'

  return {
    // 这一轮用的模型的输出上限、余量（resolveModel 的 limits）
    setLimits(next) {
      limits = next && typeof next === 'object' ? next : null
    },
    // dsh 报的上下文用量：一轮里会报好几次，留最后一次
    note(event) {
      if (event && Number(event.size) > 0) last = { used: Number(event.used) || 0, size: Number(event.size) }
    },
    // 清空对话：换了一段新的会话，从头算
    forget() {
      last = null
      watch.forget(key)
    },
    // 一轮正常做完以后：该提醒就在同一个会话里悄悄补一轮。返回补了没有
    async after({ runTask, base, sessionId, now = new Date() }) {
      const usage = last
      last = null
      if (!usage || !sessionId || typeof runTask !== 'function') return false
      if (!watch.onUsage(key, usage)) return false
      log('memory-flush', { used: usage.used, size: usage.size })
      try {
        const replies = []
        const handle = runTask({
          ...base,
          taskId: `${base.taskId}-flush`,
          prompt: flushPrompt(today(now)),
          files: [],
          sessionId,
          // 这一轮的事件一概不往外报，只收回答（看是不是 NO_REPLY，记进日志）
          onEvent: (event) => { if (event?.type === 'reply' && event.text) replies.push(event.text) },
        })
        const end = await handle.done
        const text = replies.join('\n')
        log('memory-flush-end', { status: end?.status || '', silent: isSilent(text) })
        return true
      } catch (error) {
        log('memory-flush-failed', { error: error?.message || '' })
        return false
      }
    },
  }
}
