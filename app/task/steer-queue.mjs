// 插话排队：这一轮插不进去的那几句，等这一轮干完合成一轮发出去。
// 只要有一句排着队，后面的几句就跟着排（不超车）：排队的只能等这一轮干完才发得出去，
// 后面的插进去就跑到它前头了，说的顺序就乱了。

// 记一句排队的（连着排了几句就都带上，按说的顺序）
export function enqueueSteer(round, body, tail, noted) {
  round.queued = round.queued ? `${round.queued}\n${body}` : body
  if (tail) round.queuedTail = round.queuedTail ? `${round.queuedTail}\n${tail}` : tail
  if (!noted) round.queuedUnnoted = true
}

// 这一轮排队的：取出来发（发完清掉）。noted：这些句已经记进对话记录了
export function takeQueued(round) {
  const out = { text: round.queued, tail: round.queuedTail, noted: !round.queuedUnnoted }
  round.queued = ''
  round.queuedTail = ''
  round.queuedUnnoted = false
  return out
}

// 这一轮收场了（干完了，或者停下了）：排着队的那几句合成新的一轮发出去（接着同一个会话说），只发一次。
// 停下也发：点了停下、旧轮还没退完时发的那句会被当插话排队，气泡画了、输入框清了，不发就静悄悄没了。
// 桌伴正在退出（abandoned）不发。ended 记着收过场了：收场以后才排上的（插话那头回得晚）由 lateQueued 接着发
export function flushQueued(round, feed, newRunId) {
  round.ended = true
  if (!round.queued || round.abandoned) return
  const { text, tail, noted } = takeQueued(round)
  feed({ type: 'send', text, tail, runId: newRunId(), noted, steered: true })
}

// 插话那头回「排队」时这一轮已经收过场了：后面又开了一轮就排到那一轮里（不超车），没开就自己开一轮发出去
export function lateQueued(round, current, feed, newRunId) {
  if (!round.ended || !round.queued) return
  const next = current && current !== round ? current : round
  if (next !== round) {
    const { text, tail, noted } = takeQueued(round)
    enqueueSteer(next, text, tail, noted)
  }
  if (next.ended) flushQueued(next, feed, newRunId)
}
