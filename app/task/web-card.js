// 对话流里那张网页卡（0.5）：这一轮用过内置浏览器、或者模型叫了 show_page 的时候挂一张。
// 整张卡能点：点了在内置浏览器里看那一页。页面模块：不引 node: 和 electron。

// 左边那个小方块里的地球（照 task.html 里顶栏那个浏览器的图标）
const GLOBE = '<svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.33" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6.67"/><path d="M8 1.33C6.29 3.13 5.33 5.52 5.33 8s.96 4.87 2.67 6.67C9.71 12.87 10.67 10.48 10.67 8S9.71 3.13 8 1.33z"/><path d="M1.33 8h13.34"/></g></svg>'

function node(tag, cls, text) {
  const one = document.createElement(tag)
  if (cls) one.className = cls
  if (text != null) one.textContent = text
  return one
}

// 这张网页卡：左边地球、右边标题和域名，最右边一行小字；整张点一下就去看那一页
export function webCardEl(block, act) {
  const card = block.web || {}
  const el = document.createElement('article')
  el.className = 'webcard'
  const badge = node('span', 'wcbadge')
  badge.innerHTML = GLOBE
  const words = node('div', 'wcwords')
  if (card.note) words.append(node('div', 'wcnote', card.note))
  words.append(node('div', 'wctitle', card.title || ''))
  words.append(node('div', 'wcdomain', card.domain || ''))
  if (card.moreText) words.append(node('div', 'wcmore', card.moreText))
  el.append(badge, words, node('div', 'wctip', card.tip || ''))
  el.addEventListener('click', () => act({ type: 'browser-open', url: card.url || '' }))
  return el
}
