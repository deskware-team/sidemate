// 这一轮屏上的东西按先后记进对话记录（./history.mjs），重开时顺序跟屏上一样：
// 它说的话（reply）、插的话（steer，插的时候对话记录已经开了的那些）、要留着的那几行灰字（note 带 lasting 的：
// 照放行过的放行了、桌伴拦下了、你让我停下了）、权限卡（点过的记着点了什么，没点就收场的记成跳过）。
// 排队中、等重连这些过程提示不带 lasting，不记。
// 它说的话还在长，平时不记，收场时一起记上；插的话、留着的灰字一来就记，记之前先把它前面那几段话记上。
// 插话前面那个气泡还在把半句说完（open，见 ./state.mjs 的 onReply）：它和它后面的先不记，等它说完。
// 只算记哪几条、按什么顺序，写文件的是 session 给的 note（记不上它自己写日志）。

import { pendingPerm, permRecord } from './perm-record.mjs'

const isOpen = (one) => Number.isInteger(one?.open)

export function createFlowRecord(note) {
  let round = null // 记的是哪一轮
  let done = 0 // 这一轮要记的里面已经记了几条
  const steers = new Set() // 要记的插话（编号）

  // 权限卡也记（12-15：点过以后卡留在对话里，重开还在，./perm-record.mjs）
  const wanted = (one) => one.kind === 'reply' || one.kind === 'permission' || (one.kind === 'steer' && steers.has(one.steerId)) || (one.kind === 'note' && one.lasting === true)

  function write(one) {
    if (one.kind === 'reply') note('say', 'it', one.text)
    else if (one.kind === 'steer') note('say', 'me', one.text, one.files || [])
    else if (one.kind === 'permission') {
      // 桌伴正在退出、卡还没点：记成跳过
      const perm = permRecord({ ...one.permission, answer: one.permission?.answer || 'skip' })
      if (perm) note('addNote', { text: perm.target || perm.files[0] || perm.action || perm.id, perm })
    }
    // stop：停下的那一行（重开时最后一样是它就补回「重试」）。12-15 起那行只有「重试」，靠 stop 标记认，不再看有没有「继续」
    else note('addNote', { text: one.text, quiet: one.quiet === true, stop: one.stop === true || (one.buttons || []).some((b) => b?.action === 'continue') })
  }

  // 换了一轮：从头数
  function sync(state) {
    if (state.round === round) return
    round = state.round
    done = 0
  }

  // 这一轮出错收场的：记下错在哪、那句人话、横幅给哪些钮（重开时照旧摆出来，./history-open.mjs）
  function writeError(state) {
    if (state.phase !== 'error' && state.phase !== 'paused') return
    const one = state.flow.findLast((it) => it.kind === 'error' && it.round === state.round)
    if (!one) return
    note('addError', {
      text: one.text,
      code: one.code || '',
      raw: one.raw || '',
      // 横幅上不摆原话（只接 DeepSeek 的）：重开时照旧不摆
      ...(one.hideRaw === true ? { hideRaw: true } : {}),
      reason: one.reason || '',
      phase: state.phase === 'paused' ? 'paused' : 'error',
      buttons: (one.buttons || []).filter((b) => b && b.action).map((b) => ({ action: b.action, label: b.label || '' })),
    })
  }

  // all：这一轮收场了，全记上。不然记到最后一句插话 / 留着的灰字为止（它前面那几段话都说完了），
  // 在把半句说完的那个气泡和它后面的先不记
  // abandoned：桌伴正在退出、这一轮是被丢下的（不是收场）：对话记录里的「开工」记号留着（重开看得出被关掉了）
  function flush(state, all = false, abandoned = false) {
    sync(state)
    const list = state.flow.filter((one) => one.round === state.round && wanted(one))
    let end = all ? list.length : list.findLastIndex((one) => one.kind !== 'reply') + 1
    const open = list.findIndex(isOpen)
    if (!all && open >= 0) end = Math.min(end, open)
    // 还在等用户点的权限卡：它和它后面的先不记，点了（或者这一轮收场标了跳过）再记，记下的是点了什么
    const asking = list.findIndex(pendingPerm)
    if (!all && asking >= 0) end = Math.min(end, asking)
    for (const one of list.slice(done, end)) write(one)
    done = Math.max(done, end)
    // 这一轮收场了：把「开工」的记号清掉（做完、报错、停下、挂上提问卡等回答都是收场）
    if (all && !abandoned) { writeError(state); note('closeRound') }
  }

  return {
    flush,
    // 插了一句（对话记录已经开了）：轮到它就记上
    steer(id, state) {
      sync(state)
      steers.add(id)
      flush(state)
    },
    // 换了一段对话（新开的、重开的）：从头数
    reset() {
      round = null
      done = 0
      steers.clear()
    },
  }
}
