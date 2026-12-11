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
  shot.append(frame, idle, ime)
  // 接管时画面上方那一条：你在操作，它先等着 +「好了」
  const note = el('div', 'bnote')
  const noteText = el('span')
  const done = el('button', 'bbtn')
  done.type = 'button'
  note.append(noteText, done)
  root.append(tabs, addr, note, shot)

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
    root.classList.toggle('taking', taking)
    // 接管时焦点一直在看不见的输入格上（人在地址栏里打字时不抢）
    if (taking && document.activeElement !== url) ime.focus()
    else if (!taking) park()
    if (!editing) url.value = on ? (list.find((one) => one.active)?.url || '') : ''
    renderTabs()
  }

  // 页签：整张列表重画（列表最多每 250 毫秒来一次，不频繁）
  function renderTabs() {
    const row = []
    for (const one of list) {
      const tab = el('button', 'btab')
      tab.type = 'button'
      tab.textContent = one.title || one.url
      if (one.active) tab.classList.add('on')
      tab.addEventListener('click', () => bridge?.browserActivate?.(one.id))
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

  function wantFrames(yes) {
    if (!bridge?.browserView) return
    const width = Math.round((shot.clientWidth || 560) * (window.devicePixelRatio || 1))
    bridge.browserView(yes, width)
  }

  bridge?.onBrowserState?.((state) => {
    if (!state || state.bot !== bot) return
    running = state.running === true
    taking = state.takeover === true
    list = Array.isArray(state.pages) ? state.pages : []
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
  const point = (event) => {
    const rect = frame.getBoundingClientRect()
    const x = Math.round(((event.clientX - rect.left) / (rect.width || 1)) * size.width)
    const y = Math.round(((event.clientY - rect.top) / (rect.height || 1)) * size.height)
    return { x: Math.max(0, Math.min(size.width, x)), y: Math.max(0, Math.min(size.height, y)) }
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
    send({ type: 'mouseWheel', ...point(event), deltaX: -event.deltaX, deltaY: -event.deltaY })
  }, { passive: false })
  frame.addEventListener('contextmenu', (event) => { if (taking) event.preventDefault() })

  // 键盘：功能键按「键」转，Ctrl 组合键带上修饰键；打的字（含输入法组好的词）整段交给页面
  // 没接管时也照转：主进程收到第一下就挂上标记，那一键不吞掉
  ime.addEventListener('keydown', (event) => {
    if (event.isComposing || event.keyCode === 229) return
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
