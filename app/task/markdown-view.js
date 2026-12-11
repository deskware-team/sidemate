// 回话里的 Markdown 画成 DOM：标题、段落、列表、表格、引用、代码块、分隔线照排，链接可点，不露星号。
// 统计图（chart 代码块）交给 ./chart-svg.js 画，流程图（mermaid 代码块）交给 ./mermaid-view.js 画，
// 公式交给 ./math-view.js 画，图片交给 ./image-view.js 摆。
// 纯页面代码：不引 node:、不引 electron。

import { httpUrl, markdownBlocks } from './markdown.mjs'
import { chartEl } from './chart-svg.js'
import { mermaidEl } from './mermaid-view.js'
import { mathEl } from './math-view.js'
import { imageEl } from './image-view.js'
import { setChartTarget, svgSource } from './chart-export.js'

// ───────── 一长串中文标点不卡住排版
//
// 一行里连着几千个中文标点（「。。。」「））））」「”」这种），Chromium 换行时找不到能断的地方，
// 又因为要自动折行，一个字一个字地试，越长越慢：实测 2000 个「）」0.15 秒、4000 个 1.2 秒、8000 个 11.6 秒，
// 窗口就卡在那儿（任务窗回话、预览窗的 md 和纯文本都一样）。
// 卡的是这几类：中文的句号、顿号、逗号、冒号、分号，全角括号、书名号、引号（“” ‘’ 也算）；
// 英文标点、汉字、省略号、破折号、感叹号、问号都不卡。
// 办法：这种标点连着 32 个以上时，每 16 个插一个 <wbr>——只是告诉浏览器这里能断，
// 页面上看不出来，复制出来的字一个不多一个不少。
const SLOW_PUNCT = /[\u2018\u2019\u201c\u201d\u3001\u3002\u3008-\u3011\u3014-\u301b\uff08\uff09\uff0c\uff0e\uff1a\uff1b\uff3b\uff3d\uff5b\uff5d\uff5f\uff60\uff62\uff63]{32,}/g
const SLOW_STEP = 16

// 拆成几截：字符串照原样摆，null 的地方插一个 <wbr>（纯函数，测试用；拼回去就是原文）
export function breakableParts(text) {
  const src = String(text ?? '')
  const out = []
  let last = 0
  for (const hit of src.matchAll(SLOW_PUNCT)) {
    if (hit.index > last) out.push(src.slice(last, hit.index))
    for (let at = 0; at < hit[0].length; at += SLOW_STEP) {
      if (at > 0) out.push(null)
      out.push(hit[0].slice(at, at + SLOW_STEP))
    }
    last = hit.index + hit[0].length
  }
  if (last < src.length || out.length === 0) out.push(src.slice(last))
  return out
}

// 一段字放进页面：平常就是一个文字节点；有一长串中文标点时是一段带 <wbr> 的片段。
// 用法：原来 el.textContent = text 的地方写 el.append(breakableText(text))（任务窗「我说的」气泡也该这么放）
export function breakableText(text) {
  const parts = breakableParts(text)
  if (parts.length === 1) return document.createTextNode(parts[0])
  const frag = document.createDocumentFragment()
  for (const one of parts) frag.append(one === null ? document.createElement('wbr') : document.createTextNode(one))
  return frag
}

// 链接：点了交主进程用系统浏览器开，页面不自己跳；裸网址太长中间省一点，地址仍是原网址
function linkEl(one, bridge) {
  const a = document.createElement('a')
  a.href = one.link
  a.title = one.link
  const show = one.text === one.link && one.text.length > 42
    ? `${one.text.slice(0, 24)}…${one.text.slice(-12)}` : one.text
  if (one.bold) {
    const strong = document.createElement('strong')
    strong.append(breakableText(show))
    a.append(strong)
  } else {
    a.append(breakableText(show))
  }
  a.addEventListener('click', (event) => {
    event.preventDefault()
    if (bridge) bridge.openLink(one.link)
  })
  return a
}

// 行内的粗体、代码、链接、公式、图片：只建节点，文字一律走 textContent
function segs(node, list, bridge) {
  for (const one of list) {
    if (one.math) {
      node.append(mathEl(one.text, false))
    } else if (one.image) {
      node.append(imageEl(one.text, one.image, bridge))
    } else if (one.code) {
      const code = document.createElement('code')
      code.append(breakableText(one.text))
      node.append(code)
    } else if (one.link && httpUrl(one.link)) {
      node.append(linkEl(one, bridge))
    } else if (one.bold) {
      const strong = document.createElement('strong')
      strong.append(breakableText(one.text))
      node.append(strong)
    } else {
      node.append(breakableText(one.text))
    }
  }
}

// 图上点右键：弹系统菜单（另存为图片 / 复制图片），主进程那边弹。
// 图还没画出来的时候不弹这个菜单（普通代码块右键就是普通的）。
function chartMenuOn(el, kind, title, bridge) {
  el.addEventListener('contextmenu', (event) => {
    const svg = el.querySelector('svg')
    if (!svg) return
    event.preventDefault()
    setChartTarget({ kind, title, source: svgSource(svg) })
    if (bridge && typeof bridge.chartMenu === 'function') bridge.chartMenu({ kind, title })
  })
}

// 回话里的 Markdown：标题、列表、表格、分隔线照排，链接可点，不露星号
export function markdownEl(text, bridge) {
  const wrap = document.createElement('div')
  wrap.className = 'md'
  for (const block of markdownBlocks(text)) {
    if (block.type === 'h') {
      const h = document.createElement(`h${Math.min(6, block.level + 2)}`)
      segs(h, block.segs, bridge)
      wrap.append(h)
    } else if (block.type === 'p') {
      const p = document.createElement('p')
      // 「来源：…」的段落：小号灰字，里面的链接照旧可点
      if (block.src) p.className = 'src'
      segs(p, block.segs, bridge)
      wrap.append(p)
    } else if (block.type === 'ul' || block.type === 'ol') {
      const list = document.createElement(block.type)
      if (block.type === 'ol' && Number.isInteger(block.start) && block.start !== 1) list.start = block.start
      for (const item of block.items) {
        const li = document.createElement('li')
        segs(li, item, bridge)
        list.append(li)
      }
      wrap.append(list)
    } else if (block.type === 'table') {
      const table = document.createElement('table')
      const head = document.createElement('thead')
      const hrow = document.createElement('tr')
      for (const cell of block.head) {
        const th = document.createElement('th')
        segs(th, cell, bridge)
        hrow.append(th)
      }
      head.append(hrow)
      table.append(head)
      const body = document.createElement('tbody')
      for (const row of block.rows) {
        const tr = document.createElement('tr')
        for (const cell of row) {
          const td = document.createElement('td')
          segs(td, cell, bridge)
          tr.append(td)
        }
        body.append(tr)
      }
      table.append(body)
      wrap.append(table)
    } else if (block.type === 'quote') {
      const quote = document.createElement('blockquote')
      segs(quote, block.segs, bridge)
      wrap.append(quote)
    } else if (block.type === 'code') {
      const pre = document.createElement('pre')
      pre.textContent = block.text
      wrap.append(pre)
    } else if (block.type === 'chart') {
      const el = chartEl(block.spec)
      chartMenuOn(el, 'chart', block.spec.title || '', bridge)
      wrap.append(el)
    } else if (block.type === 'mermaid') {
      const el = mermaidEl(block.text)
      chartMenuOn(el, 'flow', '', bridge)
      wrap.append(el)
    } else if (block.type === 'math') {
      wrap.append(mathEl(block.text, true))
    } else if (block.type === 'hr') {
      wrap.append(document.createElement('hr'))
    }
  }
  return wrap
}
