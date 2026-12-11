// 这一轮屏上的东西按先后记进对话记录（./history.mjs），重开时顺序跟屏上一样：
// 它说的话（reply）、插的话（steer，插的时候对话记录已经开了的那些）、要留着的那几行灰字（note 带 lasting 的：
// 照放行过的放行了、桌伴拦下了、你让我停下了）。排队中、等重连这些过程提示不带 lasting，不记。
// 它说的话还在长，平时不记，收场时一起记上；插的话、留着的灰字一来就记，记之前先把它前面那几段话记上。
// 插话前面那个气泡还在把半句说完（open，见 ./state.mjs 的 onReply）：它和它后面的先不记，等它说完。
// 只算记哪几条、按什么顺序，写文件的是 session 给的 note（记不上它自己写日志）。

const isOpen = (one) => Number.isInteger(one?.open)

export function createFlowRecord(note) {
  let round = null // 记的是哪一轮
  let done = 0 // 这一轮要记的里面已经记了几条
  const steers = new Set() // 要记的插话（编号）

  const wanted = (one) => one.kind === 'reply' || (one.kind === 'steer' && steers.has(one.steerId)) || (one.kind === 'note' && one.lasting === true)

  function write(one) {
    if (one.kind === 'reply') note('say', 'it', one.text)
    else if (one.kind === 'steer') note('say', 'me', one.text, one.files || [])
    else note('addNote', { text: one.text, quiet: one.quiet === true, stop: (one.buttons || []).some((b) => b?.action === 'continue') })
  }

  // 换了一轮：从头数
  function sync(state) {
    if (state.round === round) return
    round = state.round
    done = 0
  }

  // all：这一轮收场了，全记上。不然记到最后一句插话 / 留着的灰字为止（它前面那几段话都说完了），
  // 在把半句说完的那个气泡和它后面的先不记
  function flush(state, all = false) {
    sync(state)
    const list = state.flow.filter((one) => one.round === state.round && wanted(one))
    let end = all ? list.length : list.findLastIndex((one) => one.kind !== 'reply') + 1
    const open = list.findIndex(isOpen)
    if (!all && open >= 0) end = Math.min(end, open)
    for (const one of list.slice(done, end)) write(one)
    done = Math.max(done, end)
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
