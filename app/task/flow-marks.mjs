// 对话流里几处要算的：AI 生成的标识加在哪、我说的话长不长（长了折起来）、哪一块是新起的一段。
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

// 别的伙伴、定时任务的来信（user 带 from）也是 AI 写的：信和它后面挂的成品卡、网页卡算一条，
// 返回每封信那一条最后一块的下标（信后面什么都没挂就是信自己）。还在干的那一轮不算（跟 markedReplies 一样）
const ATTACHED = new Set(['card', 'web'])
export function mailMarks(blocks, phase) {
  const list = Array.isArray(blocks) ? blocks : []
  const live = phase === 'working' && list.length ? list[list.length - 1].round : undefined
  const out = new Set()
  list.forEach((one, index) => {
    if (!one || one.kind !== 'user' || (!one.from && !one.routine) || one.round === live) return
    let end = index
    while (end + 1 < list.length && list[end + 1]?.round === one.round && ATTACHED.has(list[end + 1].kind)) end += 1
    out.add(end)
  })
  return out
}

// 「本回答由 AI 生成……」那句只挂在最新一条 AI 写的东西下面（0.5：不用每轮都挂一遍；12-15：定时任务、别的伙伴的来信也算，
// 来信比上一段回答新，就挂到信下面，上一段那句收掉）。前几轮的那一行只留「记住了」「问了谁」的小图标（有才留）。
// marks 是 markedReplies（和 mailMarks）的结果，没有返回 -1
export function latestMark(...sets) {
  let out = -1
  for (const marks of sets) for (const index of marks || []) if (index > out) out = index
  return out
}

// 新起一段的块：换了一轮、前面没有「我说的」（桌伴替伙伴开的那一轮：招呼）。
// 它前面那一段要收掉，招呼自己另起一段，不接在上一条回答后头。返回这些块在 blocks 里的下标
export function freshBlocks(blocks) {
  const list = Array.isArray(blocks) ? blocks : []
  const out = new Set()
  let prev = null // 上一块的轮次
  for (const [index, one] of list.entries()) {
    if (!one) continue
    if (one.kind === 'user' || one.kind === 'steer') { prev = one.round; continue }
    if (prev !== null && one.round !== prev) out.add(index)
    prev = one.round
  }
  return out
}

// 我说的话：超过这么多行、这么多字就折起来（打字、输入法上屏的长文字不会变成小签）
export const LONG_LINES = 12
export const LONG_CHARS = 600

export function isLong(text) {
  const s = typeof text === 'string' ? text : ''
  return s.split('\n').length > LONG_LINES || s.length > LONG_CHARS
}

// 折起来的长消息只画开头这么多字（：10 万字原来每次重画对话流都整段建一遍、排一遍版，任务窗卡、心跳超时）。
// 点「展开」才画全文；复制走全文（./fold-copy.js）。字照常交给模型、照常存进历史，这里只管画多少
export const FOLD_PREVIEW = 2000

export function foldPreview(text, limit = FOLD_PREVIEW) {
  const s = typeof text === 'string' ? text : ''
  if (s.length <= limit) return s
  let end = limit
  const code = s.charCodeAt(end - 1)
  if (code >= 0xd800 && code <= 0xdbff) end -= 1 // 别把一个 emoji 切成两半
  return s.slice(0, end)
}

// 对话流画出来要看的那几样：都没变就不重画（横幅、输入框、侧栏、历史这些变了不碰对话流，10 万字那块不再跟着重建）
export function flowSig(view, bots) {
  const v = view || {}
  return JSON.stringify([v.blocks, v.phase, v.roundNotes, v.labels, v.asks, v.starter, v.top?.bot, Boolean(bots)])
}
