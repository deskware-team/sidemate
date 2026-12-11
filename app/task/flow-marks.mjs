// 对话流里两处要算的：AI 生成的标识加在哪、我说的话长不长（长了折起来）。
// 纯函数，页面（task.js）用；不引 node:、不引 electron。

// AI 生成的标识：每一轮只加一次，加在这一轮最后一段回答那一组的下面，而且这一轮得做完了。
// 插话把一轮切成好几组（插话气泡把「它说的」那一组切断），原来被切出来的那组里有回答、没有干活那行，
// 上一段还在干活就挂上了标识。返回要加标识的回答在 blocks 里的下标
export function markedReplies(blocks, phase) {
  const list = Array.isArray(blocks) ? blocks : []
  const last = new Map() // 每一轮最后一段回答的下标
  list.forEach((one, index) => { if (one && one.kind === 'reply') last.set(one.round, index) })
  // 干活中：最下面那块（干活那行、等待行）就是正在干的这一轮
  const live = phase === 'working' && list.length ? list[list.length - 1].round : undefined
  const out = new Set()
  for (const [round, index] of last) if (round !== live) out.add(index)
  return out
}

// 「本回答由 AI 生成……」那句只挂在最近做完的那段回答下面（0.5：不用每轮都挂一遍）。
// 前几轮的那一行只留「记住了」「问了谁」的小图标（有才留）。marks 是 markedReplies 的结果，没有返回 -1
export function latestMark(marks) {
  let out = -1
  for (const index of marks || []) if (index > out) out = index
  return out
}

// 我说的话：超过这么多行、这么多字就折起来（打字、输入法上屏的长文字不会变成小签）
export const LONG_LINES = 12
export const LONG_CHARS = 600

export function isLong(text) {
  const s = typeof text === 'string' ? text : ''
  return s.split('\n').length > LONG_LINES || s.length > LONG_CHARS
}
