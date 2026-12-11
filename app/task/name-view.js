// 一行里摆文件名（小签、气泡里的小块、成品卡）：放不下按实际宽度省（CSS 的省略号，见 task.css 的 .fit），
// 扩展名一直留着；停上去看全名。原来按字数截成「关于召…知.docx」，两份同类的通知分不清（12-09 测试）。
// 页面代码：不引 node:、不引 electron。

// 太长的「扩展名」（多半是名字里本来就有的点）不单拎出来
const EXT_MAX = 8

export function nameEl(name, className = 'nm', doc = document) {
  const text = String(name ?? '')
  const dot = text.lastIndexOf('.')
  const ext = dot > 0 && text.length - dot <= EXT_MAX ? text.slice(dot) : ''
  const el = doc.createElement('span')
  el.className = `${className} fit`
  el.title = text
  const stem = doc.createElement('span')
  stem.className = 'stem'
  stem.textContent = ext ? text.slice(0, dot) : text
  el.append(stem)
  if (ext) {
    const tail = doc.createElement('span')
    tail.className = 'ext'
    tail.textContent = ext
    el.append(tail)
  }
  return el
}

// 成品卡第二行后面的小字「历史版本」：同一个文件后来又改过，这张卡开的是当时那一版（停上去说清）
export function olderEl(older, doc = document) {
  const el = doc.createElement('span')
  el.className = 'older'
  el.textContent = older.text
  el.title = older.tip
  return el
}
