// 折起来的长消息只画了开头（./flow-marks.mjs 的 foldPreview）：选中复制时把没画出来的那截接回去，复制出来的字是全的。
// 页面（task.js）用；不引 node:、不引 electron。

// 纯函数：selected 是选中的字；cuts 每块 { before: 选区开头到这块末尾那截的字, rest: 没画出来的那截 }。
// 接在这块末尾（selected 开头 before 那么长的位置）；对不上的那块不动。
// 按「开头到这块末尾」量位置，不按这块自己的字找：来信排了版（段落之间浏览器复制时补换行），按字找对不上
export function withRest(selected, cuts) {
  const text = String(selected ?? '')
  const spots = []
  for (const { before, rest } of cuts || []) {
    const head = String(before ?? '')
    if (rest && head && text.startsWith(head)) spots.push({ at: head.length, rest })
  }
  spots.sort((a, b) => b.at - a.at) // 从后往前接，前面的位置不跟着挪
  let out = text
  for (const { at, rest } of spots) out = out.slice(0, at) + rest + out.slice(at)
  return out
}

// flow 里折着的 .body（restOf(body) 给没画出来的那截）：选区一直选到这块末尾，就把那截接上；只选了看得见的几行不动
export function installFoldCopy(flow, restOf) {
  flow.addEventListener('copy', (event) => {
    const doc = flow.ownerDocument
    const sel = doc.getSelection()
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed || !event.clipboardData) return
    const range = sel.getRangeAt(0)
    const whole = sel.toString()
    const cuts = []
    for (const body of flow.querySelectorAll('.body.fold')) {
      const rest = restOf(body)
      if (!rest || !range.intersectsNode(body)) continue
      const upto = doc.createRange()
      upto.selectNodeContents(body)
      if (range.compareBoundaryPoints(Range.END_TO_END, upto) < 0) continue
      // 选区开头到这块末尾：临时换成选区取字，跟整段的取法一样（换行补得一样），取完换回去
      upto.setStart(range.startContainer, range.startOffset)
      sel.removeAllRanges()
      sel.addRange(upto)
      cuts.push({ before: sel.toString(), rest })
    }
    if (!cuts.length) return
    sel.removeAllRanges()
    sel.addRange(range)
    event.clipboardData.setData('text/plain', withRest(whole, cuts))
    event.preventDefault()
  })
}
