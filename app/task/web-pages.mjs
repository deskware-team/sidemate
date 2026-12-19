// 这一轮用过内置浏览器没有、那张网页卡上写什么：
// 页面列表从宿主那边来（app/browser/hosts.mjs 的 onPages，报 [{ id, url, title, active }]），
// 一轮里列表变过（开了新页、或者当前页的网址变了）就是这一轮用过浏览器。
// 模型叫 show_page 的那一页优先（自动的那张就不挂了）。只给主进程用，不引 electron。
// 浏览器刚起、还没打开任何页时是 about:blank：那种页不算用过浏览器，也不挂卡。

// 卡上写的东西都裁长度：网页标题是网页自己定的，不当 HTML
const TITLE_MAX = 120
const NOTE_MAX = 40
const DOMAIN_MAX = 80
const URL_MAX = 2000

// 一页只留要用的几个字段
function one(raw) {
  return {
    id: String(raw?.id ?? ''),
    url: String(raw?.url ?? ''),
    title: String(raw?.title ?? ''),
    active: raw?.active === true,
  }
}

// 能挂卡的一页：网址不为空、也不是 about:blank（浏览器刚起还没打开任何页时就是它）
function usable(url) {
  const one = String(url ?? '').trim()
  return one !== '' && !/^about:/i.test(one)
}

// 两个网址算同一个：只比协议、域名、路径
export function sameUrl(a, b) {
  try {
    const left = new URL(a)
    const right = new URL(b)
    return left.protocol === right.protocol && left.host === right.host && left.pathname === right.pathname
  } catch {
    return a === b
  }
}

// 域名：卡上第二行写这个（example.com）
export function domainOf(url) {
  try {
    return new URL(url).hostname.slice(0, DOMAIN_MAX)
  } catch {
    return ''
  }
}

// 两份页面列表是不是同一份（页数、每页的网址、当前页都一样）
function sameList(a, b) {
  if (a.length !== b.length) return false
  return a.every((page, index) => {
    const other = b[index]
    return Boolean(other) && other.id === page.id && other.url === page.url && other.active === page.active
  })
}

export function createWebPages() {
  let last = [] // 最近一次页面列表：下一轮拿它当底（这一轮没动过就不挂卡）
  let now = { round: -1, pages: [], changed: false }

  // 页面列表来了：只在干活的时候记这一轮变没变
  function note(pages, round, working) {
    const list = (Array.isArray(pages) ? pages : []).map(one).filter((page) => usable(page.url))
    if (working) {
      if (now.round !== round) now = { round, pages: last, changed: false }
      if (!sameList(now.pages, list)) now.changed = true
      now.pages = list
    }
    last = list
  }

  // 这一轮的网页卡：模型叫 show_page 的那一页优先；没有、但这一轮用过浏览器，就挂最后停在的那一页。
  // asked 是模型给的那一页 { url, note }；没有就是 null
  function card(round, asked) {
    if (asked && usable(asked.url)) {
      const hit = now.pages.find((page) => sameUrl(page.url, asked.url))
      return {
        url: String(asked.url || '').slice(0, URL_MAX),
        title: String(hit?.title || asked.url || '').slice(0, TITLE_MAX),
        domain: domainOf(asked.url),
        note: String(asked.note || '').slice(0, NOTE_MAX),
        more: now.pages.filter((page) => !sameUrl(page.url, asked.url)).length,
      }
    }
    if (now.round !== round || !now.changed || !now.pages.length) return null
    const cur = now.pages.find((page) => page.active) || now.pages[now.pages.length - 1]
    return {
      url: cur.url.slice(0, URL_MAX),
      title: cur.title.slice(0, TITLE_MAX),
      domain: domainOf(cur.url),
      note: '',
      more: now.pages.length - 1,
    }
  }

  return { note, card }
}
