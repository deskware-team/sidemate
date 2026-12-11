// 预览窗页面上的几种摆法（不管状态，只管建节点）：原样的文字、CSV 表格、一段一段往下画的 md、
// 带说明条的网页、看不了的那一块、左栏的一行。page.js 决定什么时候用哪一种。
// 页面代码：不引 node:、不引 electron。

import { t } from '../copy/copy.mjs'
import { breakableText, markdownEl } from '../task/markdown-view.js'
import { cannotNote, cannotOpens, kindBadge, kindOf, nameParts, rowNote, rowTitle } from './model.mjs'
import { chunkWith, CSV_ROWS, markdownChunks, parseCsv } from './text.mjs'

// 原样摆的文字（.txt；md 太长、排不出来时也用它）。一长串中文标点里插 <wbr>，不然排版会卡住
export function plainText(text) {
  const pre = document.createElement('pre')
  pre.className = 'text'
  pre.append(breakableText(text))
  return pre
}

// CSV：在页面里排成表（不走 Office 套件）。第一行当表头；最多排 CSV_ROWS 行，
// 再多（或者文件太大只读了开头）在表下面写一句「只显示前 N 行」
export function csvTable(text, { partial = false } = {}) {
  const { rows, columns, truncated } = parseCsv(text, { maxRows: CSV_ROWS })
  const card = document.createElement('div')
  card.className = 'csv-card'
  const table = document.createElement('table')
  table.className = 'csv'
  // 格子里的字包一层：表格的格子不认 max-width，宽窄靠里面这一层（page.css 的 .cv），太长的折行
  const cell = (tag, value) => {
    const el = document.createElement(tag)
    const box = document.createElement('div')
    box.className = 'cv'
    box.append(breakableText(value))
    el.append(box)
    return el
  }
  if (rows.length > 0) {
    const head = document.createElement('thead')
    const tr = document.createElement('tr')
    for (let at = 0; at < columns; at += 1) tr.append(cell('th', rows[0][at] ?? ''))
    head.append(tr)
    table.append(head)
  }
  const body = document.createElement('tbody')
  for (const row of rows.slice(1)) {
    const tr = document.createElement('tr')
    for (let at = 0; at < columns; at += 1) tr.append(cell('td', row[at] ?? ''))
    body.append(tr)
  }
  table.append(body)
  card.append(table)
  const wrap = document.createElement('div')
  wrap.className = 'csv-wrap'
  wrap.append(card)
  if (truncated || partial) {
    const more = document.createElement('p')
    more.className = 'more'
    more.textContent = t('preview.csvMore', { n: Math.max(0, rows.length - 1) })
    wrap.append(more)
  }
  return wrap
}

// md：照任务窗回话的样子排（标题、表格、列表、代码、引用、粗体、链接，流程图和公式也是那一套）。
// 切成一段一段（../preview/text.mjs 的 markdownChunks），先画开头一段，滚到快看见下面时再画下一段：
// 一份 md 里几百个流程图、公式不会一下全画（原来 1.9 MB、每节都有流程图的 md 能把预览窗卡 7 分钟、吃 4 GB）。
// 某一段排的时候出错，那一段退回原样摆，不留白。root 是会滚的那个画布
export function markdownDoc(text, bridge, root) {
  const doc = document.createElement('div')
  doc.className = 'mddoc'
  const chunks = markdownChunks(text)
  const sentinel = document.createElement('div')
  sentinel.className = 'md-next'
  doc.append(sentinel)
  let next = 0
  let observer = null
  const add = () => {
    const chunk = chunks[next]
    next += 1
    let el
    try {
      el = markdownEl(chunk, bridge)
    } catch {
      el = plainText(chunk)
    }
    doc.insertBefore(el, sentinel)
    if (next >= chunks.length) {
      observer?.disconnect()
      sentinel.remove()
    }
  }
  add()
  if (next < chunks.length && typeof IntersectionObserver === 'function') {
    observer = new IntersectionObserver((entries) => {
      if (!entries.some((one) => one.isIntersecting) || next >= chunks.length) return
      add()
      // 画完一段还看得见下面（这一段很短）：重新盯一次，接着画
      if (next < chunks.length) {
        observer.unobserve(sentinel)
        observer.observe(sentinel)
      }
    }, { root, rootMargin: '0px 0px 1500px 0px' })
    observer.observe(sentinel)
  }
  // Ctrl+F（./page-find.js）只找得到画出来的：没画的段里有这个词，只往下画到含它的那一段（不为查找一下画完）
  doc.ahead = {
    has: (query) => chunkWith(chunks, next, query) >= 0,
    draw: (query) => {
      const at = chunkWith(chunks, next, query)
      while (next <= at) add()
      return at >= 0
    },
  }
  return doc
}

// 网页：顶上一行说明（网上内容不加载）加「用浏览器打开」；
// 网页里点了链接跳走了（这里显示不了，原来整块变白、只能重新点一下这个文件）：说明换成「跳到别处了」，给一个「回到原来的网页」
export function webView(srcdoc, { onOpen } = {}) {
  const wrap = document.createElement('div')
  wrap.className = 'webwrap'
  const bar = document.createElement('div')
  bar.className = 'webbar'
  const note = document.createElement('span')
  note.className = 'webnote'
  note.textContent = t('preview.webNote')
  const back = document.createElement('button')
  back.className = 'btn'
  back.type = 'button'
  back.textContent = t('preview.webBack')
  back.hidden = true
  const open = document.createElement('button')
  open.className = 'btn'
  open.type = 'button'
  open.textContent = t('preview.webOpen')
  open.addEventListener('click', () => { if (onOpen) onOpen() })
  bar.append(note, back, open)
  const frame = () => {
    const el = document.createElement('iframe')
    el.className = 'web'
    el.setAttribute('sandbox', 'allow-scripts')
    el.srcdoc = srcdoc
    let loads = 0
    el.addEventListener('load', () => {
      loads += 1
      // 第一次是自己的 srcdoc；再有 load 就是跳到别处了
      if (loads < 2) return
      note.textContent = t('preview.webAway')
      back.hidden = false
    })
    return el
  }
  let current = frame()
  back.addEventListener('click', () => {
    const fresh = frame()
    current.replaceWith(fresh)
    current = fresh
    note.textContent = t('preview.webNote')
    back.hidden = true
  })
  wrap.append(bar, current)
  return wrap
}

// 看不了的那一块：类型块、「这个文件在这里看不了」、为什么看不了（太大、格式、空文件、程序……），
// 能打开的才给「用电脑上的程序打开」那个钮（文件没了、能运行的程序都不给）
export function cannotBox({ name, kind, code, info = {}, onOpen }) {
  const box = document.createElement('div')
  box.className = 'cannot'
  const badge = document.createElement('div')
  badge.className = 'badge'
  badge.dataset.kind = kind
  badge.textContent = kindBadge(kind, name)
  const title = document.createElement('h3')
  // 文件已经不在了：大字跟成品卡上一样说「不在了」，不说「看不了」（12-10 r7：卡上、大字、小字三种说法）
  title.textContent = t(code === 'missing' ? 'output.gone' : 'preview.cannotTitle')
  const note = document.createElement('p')
  note.textContent = cannotNote(code, { ...info, kind })
  box.append(badge, title, note)
  if (cannotOpens(code)) {
    const button = document.createElement('button')
    button.className = 'btn'
    button.type = 'button'
    button.textContent = t('preview.open')
    button.addEventListener('click', () => { if (onOpen) onOpen() })
    box.append(button)
  }
  return box
}

// 左栏的一行：类型块、名字（太长截中间，结尾那几个字和扩展名一直留着）、说明；悬停给全名和全的说明。
// tabindex：选中的那行能拿到焦点，上下键换文件（page.js）
export function rowEl(one, material, onSelect) {
  const kind = kindOf(one.name)
  const row = document.createElement('li')
  row.dataset.path = one.path
  row.dataset.kind = kind
  row.tabIndex = -1
  const badge = document.createElement('span')
  badge.className = 'badge'
  badge.dataset.kind = kind
  badge.textContent = kindBadge(kind, one.name)
  const text = document.createElement('div')
  text.className = 'row-text'
  const name = document.createElement('div')
  name.className = 'row-name'
  const parts = nameParts(one.name)
  const head = document.createElement('span')
  head.className = 'head'
  head.textContent = parts.head
  name.append(head)
  if (parts.tail !== '') {
    const tail = document.createElement('span')
    tail.className = 'tail'
    tail.textContent = parts.tail
    name.append(tail)
  }
  const note = document.createElement('div')
  note.className = 'row-note'
  note.textContent = rowNote(kind, material, one.missing === true)
  text.append(name, note)
  row.append(badge, text)
  // 名字、说明太长会截成「…」：鼠标停在行上，系统提示里给全的
  row.title = rowTitle(one.name, note.textContent)
  row.addEventListener('click', () => onSelect(one.path))
  return row
}
