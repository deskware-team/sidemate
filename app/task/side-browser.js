// bot 的浏览器窗口那一页（./browser-window.mjs 开的）：页签、地址栏、实时画面。
// 看着的时候只出画面；在画面上按下鼠标、滚滚轮、按键、打字，或者在地址栏回车，就算「你在操作」：
// 模型的浏览器工具先等着（主进程挂标记），画面上方一条「你在操作，它先等着」，点「好了」交还。
// 画面是主进程转过来的一帧帧 JPEG；接管时鼠标、键盘、打的字（输入法也行）原样转给那个浏览器。
// 页面模块：不引 node: 和 electron。

import { resolveAddress } from '../browser/address.mjs'

function el(tag, cls, text) {
  const one = document.createElement(tag)
  if (cls) one.className = cls
  if (text != null) one.textContent = text
  return one
}

function icon(src, size) {
  const img = document.createElement('img')
  img.src = src
  img.width = size
  img.height = size
  img.alt = ''
  return img
}

// 键盘上这些键按的是「键」不是字：照 Electron 的名字转过去
const KEYS = {
  Enter: 'Enter', Backspace: 'Backspace', Tab: 'Tab', Escape: 'Escape', Delete: 'Delete',
  ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
}

// 到 5 页上限「＋」就灰着（宿主那边的 MAX_PAGES，app/browser/host-args.mjs）
const MAX_TABS = 5
// 缩放的几档（跟 Chrome 差不多）
export const ZOOMS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2]
// 从现在这档往大（dir 1）或往小（dir -1）走一档；到头就停在头上
export function zoomStep(now, dir) {
  const i = ZOOMS.findIndex((one) => Math.abs(one - now) < 0.001)
  // 不在档上：先落到它下面那一档（往大走）或上面那一档（往小走），再走一步
  const above = ZOOMS.findIndex((one) => one > now)
  const at = i >= 0 ? i : (above < 0 ? ZOOMS.length : above) - (dir > 0 ? 1 : 0)
  return ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, at + (dir > 0 ? 1 : -1)))]
}
// 网页按多宽排：画面区的宽 ÷ 缩放（宿主那头再夹在 400–2560）
export const pageWidthFor = (shotWidth, zoom) => Math.round((Number(shotWidth) || 560) / (Number(zoom) || 1))

export function createSideBrowser(bridge = window.task || null) {
  const root = el('div', 'sbrowser')
  root.hidden = true
  // 页签那一排：每页一个（写标题，没标题写网址），最右「＋」新开一页
  const tabs = el('div', 'btabs')
  // 地址栏：能编辑的输入框，回车在当前页打开（不像网址的当搜索词）
  const addr = el('div', 'baddr')
  const url = document.createElement('input')
  url.className = 'burl'
  url.type = 'text'
  url.setAttribute('spellcheck', 'false')
  addr.append(icon('icons/web.svg', 14), url)
  const shot = el('div', 'bshot')
  const frame = document.createElement('img')
  frame.className = 'bframe'
  frame.alt = ''
  frame.draggable = false
  const idle = el('div', 'sempty')
  // 接管时接键盘和输入法的那一格：看不见，焦点一直在它身上
  const ime = document.createElement('textarea')
  ime.className = 'bime'
  ime.setAttribute('aria-hidden', 'true')
  // 网页打不开时画面上那一句（宿主报的：找不到这个网站 / 没联网 / 超时……；12-16 「回车没反应、还是 about:blank」）
  const fail = el('div', 'bfail')
  fail.hidden = true
  shot.append(frame, idle, fail, ime)
  // 接管时那一条：你在操作，它先等着 +「好了」。放在地址栏这一行的右端，不再单独占一行（12-16 P0：顶上太宽）
  const note = el('div', 'bnote')
  const noteText = el('span')
  const done = el('button', 'bbtn')
  done.type = 'button'
  note.append(noteText, done)
  // 缩放（12-16 用户：网页尺寸应该能缩放）：地址栏最右「− 100% ＋」，点百分比回到 100%。
  // 100% 是实际大小（网页按画面区的宽排，字跟普通浏览器里一样大）；放大就让网页按窄一些排、看着变大——
  // 不用浏览器自己的缩放：模型用 Playwright 点网页时会点歪
  const zoomBox = el('div', 'bzoom')
  const zoomOut = el('button', 'bzbtn', '−')
  const zoomNow = el('button', 'bznow', '100%')
  const zoomIn = el('button', 'bzbtn', '＋')
  for (const one of [zoomOut, zoomNow, zoomIn]) one.type = 'button'
  zoomBox.append(zoomOut, zoomNow, zoomIn)
  addr.append(note, zoomBox)
  // 页签那一排由窗口页挪进标题栏（./browser-page.js），这里只放地址栏和画面
  root.append(tabs, addr, shot)

  let on = false
  let bot = ''
  let labels = {}
  let running = false
  let taking = false
  let list = [] // 页签：[{ id, url, title, active }]
  let editing = false // 地址栏有没有焦点（没焦点时才跟着当前页的网址变）
  let size = { width: 0, height: 0 }
  let objectUrl = ''
  let red = 0 // 地址栏标红那个计时器
  let navPendingUntil = 0 // 刚在地址栏回车：到这个时刻之前先当它在加载（宿主报「开始加载」就交给它）
  let navPendingTimer = 0

  // 焦点停在看不见的输入格上：没接管时按键也算「你在操作」（那一键照转给宿主）
  function park() {
    if (!on || !running) return
    const active = document.activeElement
    if (active === url || active === ime) return
    ime.focus({ preventScroll: true })
  }

  function paint() {
    frame.hidden = !running || !objectUrl
    idle.hidden = running && Boolean(objectUrl)
    idle.textContent = labels.browserIdle || ''
    tabs.hidden = !running
    note.hidden = !taking
    noteText.textContent = labels.takingOver || ''
    done.textContent = labels.done || ''
    url.placeholder = labels.addressHint || ''
    // 正在加载：当前页在加载，或者刚在地址栏回车、宿主还没报过来（最多先顶 10 秒）——地址栏底下一条细线在走
    const current = list.find((one) => one.active)
    addr.classList.toggle('loading', running && (current?.loading === true || navPendingUntil > Date.now()))
    fail.textContent = running && current?.error ? current.error : ''
    fail.hidden = !fail.textContent
    if (current?.error) navPendingUntil = 0
    zoomBox.hidden = !running
    zoomOut.title = labels.zoomOut || ''
    zoomIn.title = labels.zoomIn || ''
    zoomNow.title = labels.zoomReset || ''
    root.classList.toggle('taking', taking)
    // 接管时焦点一直在看不见的输入格上（人在地址栏里打字时不抢）
    if (taking && document.activeElement !== url) ime.focus()
    else if (!taking) park()
    if (!editing) url.value = on ? (list.find((one) => one.active)?.url || '') : ''
    renderTabs()
  }

  // 关一页；关的是最后一页就把这个窗口也关掉（12-16 用户：跟 Chrome 一样）。
  // 宿主那头照样补一页空白页留给模型用；关窗走的是交还（在操作的话替人说一句）
  function closeTab(id) {
    const last = list.length <= 1
    bridge?.browserCloseTab?.(id)
    if (last) window.close()
  }

  // 页签：整张列表重画（列表最多每 250 毫秒来一次，不频繁）。
  // 每个页签右边一个「×」关掉这一页（12-16 P0：页签关不掉），中键点页签也关；点别处切过去
  function renderTabs() {
    const row = []
    for (const one of list) {
      const tab = el('div', 'btab')
      tab.setAttribute('role', 'tab')
      tab.tabIndex = 0
      tab.title = one.title || one.url
      if (one.active) tab.classList.add('on')
      if (one.loading) tab.classList.add('loading')
      tab.setAttribute('aria-selected', one.active ? 'true' : 'false')
      const name = el('span', 'btitle', one.title || one.url)
      const close = el('button', 'bx', '×')
      close.type = 'button'
      close.title = labels.closeTab || ''
      close.setAttribute('aria-label', labels.closeTab || '')
      close.addEventListener('click', (event) => {
        event.stopPropagation()
        closeTab(one.id)
      })
      tab.append(name, close)
      tab.addEventListener('click', () => bridge?.browserActivate?.(one.id))
      tab.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); bridge?.browserActivate?.(one.id) }
      })
      // 中键：按下时别出自动滚动那个圈，抬起时关
      tab.addEventListener('mousedown', (event) => { if (event.button === 1) event.preventDefault() })
      tab.addEventListener('auxclick', (event) => {
        if (event.button !== 1) return
        event.preventDefault()
        closeTab(one.id)
      })
      row.push(tab)
    }
    const plus = el('button', 'bplus')
    plus.type = 'button'
    plus.textContent = '＋'
    plus.title = labels.newTab || ''
    plus.disabled = list.length >= MAX_TABS
    plus.addEventListener('click', () => {
      bridge?.browserNewTab?.()
      url.focus() // 光标放进地址栏，接着打的就是新网址
      url.select()
    })
    row.push(plus)
    tabs.replaceChildren(...row)
  }

  // 要画面：画面要多宽（按屏幕像素），再带上看画面这一块的高宽比——宿主照它改网页的高，画面正好填满、不留白边
  //（12-16 P0：网页原来固定 1280×800，窗口比例不一样左右各空一大块）
  // 也带上网页按多宽排（画面区宽 ÷ 缩放）
  function wantFrames(yes) {
    if (!bridge?.browserView) return
    // 最小化时画面区量出来是 0：不拿 0 去改网页大小（原来按 560×350 改，还原再改回来，整页重排两遍）
    if (yes && (!shot.clientWidth || !shot.clientHeight)) return
    const w = shot.clientWidth || 560
    const h = shot.clientHeight || 350
    bridge.browserView(yes, Math.round(w * (window.devicePixelRatio || 1)), h / w, pageWidthFor(w, zoom))
  }

  // 缩放：换一档就按新的宽重新要画面
  let zoom = 1
  function setZoom(next) {
    zoom = next
    zoomNow.textContent = `${Math.round(zoom * 100)}%`
    zoomOut.disabled = zoom <= ZOOMS[0]
    zoomIn.disabled = zoom >= ZOOMS[ZOOMS.length - 1]
    if (on) wantFrames(true)
  }
  zoomOut.addEventListener('click', () => setZoom(zoomStep(zoom, -1)))
  zoomIn.addEventListener('click', () => setZoom(zoomStep(zoom, 1)))
  zoomNow.addEventListener('click', () => setZoom(1))

  bridge?.onBrowserState?.((state) => {
    if (!state || state.bot !== bot) return
    running = state.running === true
    taking = state.takeover === true
    list = Array.isArray(state.pages) ? state.pages : []
    // 宿主报了当前页在加载：不用再自己顶着
    if (list.some((one) => one.active && one.loading)) navPendingUntil = 0
    url.title = state.title || state.url || ''
    if (!running && objectUrl) { URL.revokeObjectURL(objectUrl); objectUrl = '' }
    paint()
  })
  bridge?.onBrowserFrame?.((one) => {
    if (!on || !one || one.bot !== bot) return
    const next = URL.createObjectURL(new Blob([one.jpeg], { type: 'image/jpeg' }))
    frame.src = next
    if (objectUrl) URL.revokeObjectURL(objectUrl)
    objectUrl = next
    size = { width: Number(one.width) || 0, height: Number(one.height) || 0 }
    if (frame.hidden) paint()
  })

  // ———— 地址栏：回车在当前页打开 ————
  url.addEventListener('focus', () => { editing = true })
  url.addEventListener('blur', () => { editing = false })
  url.addEventListener('input', () => { clearTimeout(red); url.classList.remove('bad') })
  url.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing) return
    // 吞掉这一下回车的默认动作（12-16 x17 P0，报的「回车没反应、还是 about:blank」）：下面焦点挪到画面上那个输入格，
    // 不吞的话回车带出的换行落进输入格、当成打字发给页面（insertText），把正在打开的网址打断（-3，又不算打不开、一声不吭）
    event.preventDefault()
    const got = resolveAddress(url.value)
    if (!got.ok) {
      // 不开的（file:、javascript: 这些）：输入框标红一下
      url.classList.add('bad')
      clearTimeout(red)
      red = setTimeout(() => url.classList.remove('bad'), 800)
      return
    }
    ime.focus() // 焦点挪到画面上：接着打字、按键都直接进页面
    // 发原文过去：主进程还会自己判一遍，不信页面
    bridge?.browserNavigate?.(url.value.trim())
    // 回车这一下就先出加载的细线（宿主报「开始加载」要等页面列表下一次发，最多 250 毫秒）；10 秒没动静自己收掉
    navPendingUntil = Date.now() + 10000
    clearTimeout(navPendingTimer)
    navPendingTimer = setTimeout(paint, 10050)
    paint()
  })

  // 「好了」：交还（跟关窗一样，替人跟 bot 说一句「登好了」是主进程那边的事）
  done.addEventListener('click', () => bridge?.browserTakeover?.(false))

  // 窗口拉大拉小：按新的宽度重新要画面（停手 200ms 再要，拖着的时候不一直要）
  let refit = 0
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(() => {
      if (!on) return
      clearTimeout(refit)
      refit = setTimeout(() => wantFrames(true), 200)
    }).observe(shot)
  }

  // ———— 画面上的输入：坐标换成画面上的像素（宿主再换回页面坐标） ————
  // 画面按比例撑满（object-fit: contain）：图实际画在框里居中的那一块，按那一块换算（比例一时没对上也不点歪）
  const point = (event) => {
    const rect = frame.getBoundingClientRect()
    const w = size.width || rect.width || 1
    const h = size.height || rect.height || 1
    const scale = Math.min((rect.width || 1) / w, (rect.height || 1) / h)
    const left = rect.left + ((rect.width || 0) - w * scale) / 2
    const top = rect.top + ((rect.height || 0) - h * scale) / 2
    const x = Math.round((event.clientX - left) / scale)
    const y = Math.round((event.clientY - top) / scale)
    return { x: Math.max(0, Math.min(w, x)), y: Math.max(0, Math.min(h, y)) }
  }
  const BUTTONS = ['left', 'middle', 'right']
  const send = (event) => { bridge?.browserInput?.(event) }
  let moveQueued = null
  // 按下、滚轮没接管也转（主进程挂上标记再转给宿主，那一下不吞）；移动、抬起只在接管时转
  frame.addEventListener('mousedown', (event) => {
    event.preventDefault()
    send({ type: 'mouseDown', ...point(event), button: BUTTONS[event.button] || 'left', clickCount: event.detail || 1 })
    ime.focus()
  })
  frame.addEventListener('mouseup', (event) => {
    if (!taking) return
    send({ type: 'mouseUp', ...point(event), button: BUTTONS[event.button] || 'left', clickCount: event.detail || 1 })
  })
  frame.addEventListener('mousemove', (event) => {
    if (!taking) return
    // 一帧只发一次移动：鼠标一路拖过去不至于发几百条
    const first = !moveQueued
    moveQueued = point(event)
    if (first) requestAnimationFrame(() => { send({ type: 'mouseMove', ...moveQueued }); moveQueued = null })
  })
  frame.addEventListener('wheel', (event) => {
    event.preventDefault()
    // 按住 Ctrl 滚：缩放（不转给网页，也不算「你在操作」）
    if (event.ctrlKey) { setZoom(zoomStep(zoom, event.deltaY < 0 ? 1 : -1)); return }
    send({ type: 'mouseWheel', ...point(event), deltaX: -event.deltaX, deltaY: -event.deltaY })
  }, { passive: false })
  frame.addEventListener('contextmenu', (event) => { if (taking) event.preventDefault() })

  // 键盘：功能键按「键」转，Ctrl 组合键带上修饰键；打的字（含输入法组好的词）整段交给页面
  // 没接管时也照转：主进程收到第一下就挂上标记，那一键不吞掉
  ime.addEventListener('keydown', (event) => {
    if (event.isComposing || event.keyCode === 229) return
    // Ctrl + 加号 / 减号 / 0：缩放（跟 Chrome 一样），不转给网页
    if ((event.ctrlKey || event.metaKey) && ['=', '+', '-', '0'].includes(event.key)) {
      event.preventDefault()
      event.stopPropagation()
      setZoom(event.key === '0' ? 1 : zoomStep(zoom, event.key === '-' ? -1 : 1))
      return
    }
    const name = KEYS[event.key]
    const combo = (event.ctrlKey || event.metaKey) && event.key.length === 1 && event.key.toLowerCase() !== 'v'
    if (!name && !combo) return
    event.preventDefault()
    event.stopPropagation()
    const modifiers = [event.shiftKey && 'shift', event.ctrlKey && 'control', event.altKey && 'alt', event.metaKey && 'meta'].filter(Boolean)
    const keyCode = name || event.key.toUpperCase()
    send({ type: 'keyDown', keyCode, modifiers })
    if (name === 'Enter') send({ type: 'char', keyCode: '\r', modifiers })
    send({ type: 'keyUp', keyCode, modifiers })
  })
  ime.addEventListener('compositionend', (event) => {
    if (event.data) bridge?.browserText?.(event.data)
    ime.value = ''
  })
  ime.addEventListener('input', (event) => {
    if (event.isComposing) return
    if (ime.value) bridge?.browserText?.(ime.value)
    ime.value = ''
  })

  return {
    el: root,
    // 页签那一排：窗口页把它挪进标题栏（跟 Chrome 一样，顶上少一行）
    tabs,
    // yes：这一页在不在眼前；side：面板的视图（文案、现在是哪个 bot）
    show(yes, side) {
      const nextBot = yes && side ? side.bot : ''
      if (side) labels = side.labels
      // 不看了、或者换了 bot：先停画面、交还（别让模型一直等着）
      if (on && (!yes || nextBot !== bot)) {
        if (taking) bridge?.browserTakeover?.(false, true)
        wantFrames(false)
        running = false
        taking = false
        list = []
        if (objectUrl) { URL.revokeObjectURL(objectUrl); objectUrl = '' }
      }
      const fresh = yes && (!on || nextBot !== bot)
      on = yes
      bot = nextBot
      root.hidden = !yes
      if (fresh) requestAnimationFrame(() => wantFrames(true))
      paint()
    },
  }
}
