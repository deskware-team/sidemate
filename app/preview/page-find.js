// 预览窗的 Ctrl+F：交给 Chromium 自己的页内查找（webContents.findInPage，会高亮、会滚过去，网页那个 iframe 里的字也找得到）。
// 两个坑这样躲：查找框自己的字也会被算成一个结果、查的时候焦点会被抢走——
// 查的那一下把查找条、左栏、标题条设成 inert（Chromium 不在 inert 的地方找），回来以后再放开、把焦点还给查找框。
// 所以是按回车（或上一个 / 下一个）才找，不是边打边找：边打边找时设 inert 会打断输入法。
// 页面代码：不引 node:、不引 electron。

import { t } from '../copy/copy.mjs'

// ahead()：长 md 一段一段往下画，没画的段 findInPage 找不到；它给 { has, draw }（./page-views.js 的 markdownDoc），别的看法给 null
export function createFind({ bar, input, count, prev, next, close, scope = [], ahead = () => null }) {
  let last = ''
  let waiting = null
  // 上一次找到第几处、共几处：「下一个」是不是已经在画出来的最后一处
  let now = null
  window.preview.onFound((result) => {
    show(result)
    if (result?.final && waiting) waiting(result)
  })

  function show(result) {
    now = result
    if (!result) { count.textContent = ''; return }
    if (!(result.matches > 0)) { count.textContent = t('preview.findNone'); return }
    // 共几处只算画出来的：没画的段里还有就说一声，别让人以为后面没了
    const key = ahead()?.has(last) ? 'preview.findCountMore' : 'preview.findCount'
    count.textContent = t(key, { n: result.active, total: result.matches })
  }

  function ask(query, forward, findNext) {
    return new Promise((resolve) => {
      waiting = resolve
      window.preview.find(query, { forward, findNext })
      setTimeout(() => resolve(null), 1500)
    })
  }

  async function run(forward) {
    const query = input.value
    if (query === '') {
      window.preview.find('')
      last = ''
      count.textContent = ''
      return
    }
    const findNext = query === last
    last = query
    const lock = [bar, ...scope]
    for (const el of lock) el.inert = true
    const doc = ahead()
    // 「下一个」已经在画出来的最后一处、没画的段里还有：先画到含下一处的那一段，不然 findInPage 绕回第一处
    if (doc && findNext && forward && now?.matches > 0 && now.active === now.matches) doc.draw(query)
    let result = await ask(query, forward, findNext)
    // 画出来的部分一处都没有：往下画到含它的那一段再找（每轮至少多画一段，画完了就停）
    while (doc && result && result.matches === 0 && doc.draw(query)) result = await ask(query, forward, findNext)
    waiting = null
    for (const el of lock) el.inert = false
    if (result) show(result)
    input.focus()
  }

  function open() {
    bar.hidden = false
    input.focus()
    input.select()
  }

  function hide() {
    if (bar.hidden) return
    bar.hidden = true
    last = ''
    count.textContent = ''
    window.preview.find('')
  }

  input.addEventListener('keydown', (event) => {
    if (event.isComposing) return
    if (event.key === 'Enter') { event.preventDefault(); void run(!event.shiftKey) }
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); hide() }
  })
  prev.addEventListener('click', () => { void run(false) })
  next.addEventListener('click', () => { void run(true) })
  close.addEventListener('click', () => hide())

  return { open, hide, isOpen: () => !bar.hidden, reset: () => { last = '' } }
}
