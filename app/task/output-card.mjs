// 成品卡：产出事件（output）归约成一张卡。
// 这一版是哪一轮做出来的：产出事件带着那一轮的任务号（taskId），晚到的那一步
// （上一轮收尾晚于新一轮开工）照它挂回做出它的那一轮，不挂到「现在」这一轮后面。
// 纯函数，主进程用；不引 node:。

// 这张卡挂到哪一轮：查得到那一轮就用它，查不到才用「现在」这一轮
function roundOf(state, taskId) {
  const hit = taskId == null ? undefined : state.runs?.[taskId]
  return typeof hit === 'number' ? hit : state.round
}

// 这个任务号认得吗：认得的（这个对话里开过的轮）晚到的产出照样收；不认得的只收正在跑的那一轮
const known = (state, taskId) => taskId != null && Boolean(state.runs?.[taskId])

// 产出事件 → 一张卡；不该收的返回 null
export function outputCard(state, event) {
  if (!known(state, event.taskId) && (!state.runId || event.taskId !== state.runId)) return null
  if (typeof event.name !== 'string' || !event.name.trim()) return null
  const kind = event.kind === 'changed' || event.kind === 'partial' ? event.kind : 'made'
  // keep：这一版拷下的那份（同名的以后被覆盖了，这张卡指着它）
  const keep = typeof event.keep === 'string' ? event.keep : ''
  return { id: String(state.seq + 1), name: event.name, to: event.to, pages: event.pages == null ? null : event.pages, round: roundOf(state, event.taskId), old: false, kind, ...(keep ? { keep } : {}) }
}
