// 提问卡在一段对话里的接线（./session.mjs 调，只有伙伴的对话有）：
// 模型这一轮叫了 ask_user（./bot-asks.mjs 记着最后那一次），这一轮做完、收场之前挂到这一轮最后（./state.mjs 的 ask-card）；
// 挂上的、答过的记进对话记录（./history.mjs 的 addAsk / answerAsks），重开时摆回原处（./history-open.mjs）。
// 卡长什么样、答没答过在 ./ask-card.mjs。只给主进程用，不引 electron。

import { ASK_KIND } from './ask-card.mjs'

// bot：这段对话是哪个伙伴的（0.4 那种任务是 null，什么都不做）；feed / note：session 的喂事件、记对话；
// state()、historyId()：现在的状态、记在哪条对话上
export function createAskFlow({ bot, deps, feed, note, state, historyId }) {
  let hung = null // 刚挂上、还没记进对话记录的那张：等这一轮的回答都记上再记，重开时卡在回答后面
  let seen = [] // 记录里那几张答过没有（按先后；卡只往后加，不删）
  let seenId // 上回看的时候记在哪条对话上：换了（头一回开、重开）就照记录里的重新对一遍
  const take = () => (bot ? deps.bots?.asks?.takeAsk?.(bot.id) || null : null)

  // 换了一条对话：记录里那几张答过没有。张数对不上（坏记录、没摆回去的）就当跟屏上一样
  function recorded(id, cards) {
    let list = null
    try { list = id ? deps.history?.get?.(id)?.asks : null } catch { list = null }
    return Array.isArray(list) && list.length === cards.length ? list.map((one) => one.answered === true) : cards.map((one) => one.card.answered)
  }

  return {
    // 新的一轮开工：上一轮剩下的（定时任务那一段叫的）不带进来
    begin: () => void take(),
    // 这一轮要收场了（end 还没归约，onEnd 看得到卡、小岛照「等你回话」）：模型叫过 ask_user 就把最后那一次挂上。
    // 停下的、出错的、被拦下的不挂：话没说完，或者下一句开的是新会话、模型不记得问过
    end(event) {
      const now = state()
      if (!bot || event.taskId !== now.runId || now.phase !== 'working') return
      const card = take()
      if (!card || event.status !== 'done' || event.note === 'refusal') return
      hung = card
      feed({ type: 'ask-card', taskId: event.taskId, card })
    },
    // 每个事件以后（./session.mjs 的 recordHistory，屏上的话记完之后）：刚答过的记上；刚挂的等这一轮收场再记
    sync() {
      if (!bot) return
      const now = state()
      const cards = now.flow.filter((one) => one.kind === ASK_KIND)
      const id = historyId()
      if (id !== seenId) {
        seenId = id
        seen = recorded(id, cards)
      }
      const fresh = cards.filter((one, i) => one.card.answered && seen[i] === false)
      seen = cards.map((one) => one.card.answered)
      if (fresh.length) note('answerAsks', { picked: fresh[fresh.length - 1].card.picked })
      if (hung && now.phase !== 'working') {
        note('addAsk', hung)
        hung = null
      }
    },
  }
}
