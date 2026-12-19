// 任务窗左边一排伙伴的头像（0.5 B 方案，替掉原来顶栏胶囊点开的切换下拉）：
// 一个伙伴一个小脑袋（跟小岛一个样子，它的颜色）。点谁就换成跟谁说；当前这个底下垫一块浅色。
// 头像自己表示状态：在干活眼睛来回扫，后台做完了没回来看眼睛往上看、挂个红点；后台出错了没回来看眼睛往下看、也挂红点（点进去就好）。
// 停上去、或者状态一变：旁边冒一个白气泡，只写一句（停上去没状态时是名字；有状态就只写「搜索中」「有新消息」「没做成」，不带名字），3–5 秒收掉。
// 伙伴多了一屏放不下：列表能滚，上下边淡出看得出那头还有；当前的（新建的、重启后、外面切过来的）自动滚进来；「＋」在列表外面，一直点得到。
// 眼睛跟着鼠标看（照官网小眼睛：最多左右 3、上下 1，离开 360ms 回中间）；系统开了「减少动态效果」不跟不眨不扫。
// 最下面一个虚线空位：点了弹出一块，起名字的框和一排颜色（取消 / 建好）。现成伙伴 12-10 去掉了。
// 只建节点、管显隐；切换、新建都走外面给的 act。页面模块：不引 node: 和 electron（仓库 AGENTS.md 第 14 条）。

import { t } from '../copy/copy.mjs'
import { COLORS, pickColor } from '../bots/colors.mjs'
import { NAME_MAX, nameIssue } from '../bots/name.mjs'

function el(tag, cls, text) {
  const one = document.createElement(tag)
  if (cls) one.className = cls
  if (text != null) one.textContent = text
  return one
}

// 名字最多 12 个字（跟 app/bots/name.mjs 的 NAME_MAX 一样；这里只作兜底，规矩在那儿）
const NAME_MAX_UI = NAME_MAX
// 红字（跟 app/bots/colors.mjs 的朱红一样）
const NOTE_COLOR = '#B4432D'
// 冒出来的那句停多久
const POP_MS = 4000
// 眼睛跟鼠标：最多挪多少（头像宽 30 的 7%，照官网小眼睛的比例）、多远到头、每帧走多少
const FOLLOW = { x: 2.5, y: 1, reach: 240, lerp: 0.18 }
// 列表上下边淡出多高（跟 rail.css 的 .rlist.up / .down 一样）：滚到当前伙伴时多留这一截，别停在淡出里
const FADE = 14
// 气泡离窗口上下边至少留多少
const POP_EDGE = 4
// 新建弹层里的颜色一行几个（跟 rail.css 的 .rswatches 一样）：上下键跳一行
const SWATCH_COLS = 8

// 一个小脑袋：底色是它的颜色，里面一双眼睛（外层跟鼠标、中间扫、里面眨）
export function avatarEl(color, cls = 'rava') {
  const ava = el('span', cls)
  ava.style.setProperty('--c', color || '')
  const look = el('span', 'look')
  const scan = el('span', 'scan')
  scan.append(el('i'), el('i'))
  look.append(scan)
  ava.append(look)
  // 每个眨眼的节奏错开一点，不一起眨
  ava.style.setProperty('--blink', `${(4.2 + Math.random() * 2.2).toFixed(2)}s`)
  ava.style.setProperty('--blink-at', `${(-Math.random() * 4).toFixed(2)}s`)
  return ava
}

// host：放这一排的地方（#rail）；panel：气泡、弹层挂的地方（#panel）；act(action)：交给主进程
export function createRail({ host, panel, act }) {
  const list = el('div', 'rlist')
  const gap = el('div', 'rgap')
  const add = el('button', 'rcell radd')
  add.type = 'button'
  add.setAttribute('aria-label', t('top.newBot'))
  add.append(el('span', 'rslot'))
  host.append(list, gap, add)

  const pop = el('div', 'rpop')
  pop.setAttribute('role', 'status')
  pop.hidden = true
  const menu = el('div', 'raddmenu')
  menu.hidden = true
  panel.append(pop, menu)

  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
  const fine = window.matchMedia('(hover: hover) and (pointer: fine)')
  let drawn = ''
  let cells = []
  let last = new Map() // id → 上一次的 [status, say]：变了才冒
  let popTimer = null
  let popFor = null

  // ── 冒出来的那句：挂在那个头像右边，3–5 秒收掉；鼠标停在上面不收。
  // 位置照头像在屏上的位置算（列表滚过也对，12-09 u4 P1-3），再夹在看得见的那段里：
  // 列表里的夹在列表可见的那一段（滚出去的就贴着边冒，名字在前面，知道是谁），「＋」夹在面板里；都不出窗口上下边
  function placePop(cell) {
    const box = panel.getBoundingClientRect()
    const at = cell.getBoundingClientRect()
    const room = list.contains(cell) ? list.getBoundingClientRect() : box
    const half = pop.offsetHeight / 2
    const lo = Math.max(room.top, box.top, 0) + half + POP_EDGE
    const hi = Math.min(room.bottom, box.bottom, window.innerHeight) - half - POP_EDGE
    const y = Math.max(lo, Math.min(at.top + at.height / 2, hi))
    pop.style.top = `${Math.round(y - box.top)}px`
  }
  function showPop(cell, text, ms = POP_MS) {
    if (!text) return
    clearTimeout(popTimer)
    pop.textContent = text
    pop.hidden = false
    placePop(cell)
    popFor = cell
    requestAnimationFrame(() => pop.classList.add('on'))
    if (ms) popTimer = setTimeout(hidePop, ms)
  }
  function hidePop() {
    clearTimeout(popTimer)
    pop.classList.remove('on')
    popFor = null
    popTimer = setTimeout(() => { if (!popFor) pop.hidden = true }, 180)
  }

  function cellEl(bot) {
    const cell = el('button', 'rcell')
    cell.type = 'button'
    cell.dataset.id = bot.id
    cell.setAttribute('aria-label', bot.name)
    cell.append(avatarEl(bot.color))
    cell.addEventListener('click', () => {
      hidePop()
      closeMenu()
      if (!bot.current) act({ type: 'bot', id: bot.id })
    })
    cell.addEventListener('mouseenter', () => showPop(cell, cell.dataset.say || bot.name, 0))
    cell.addEventListener('mouseleave', () => { if (popFor === cell) hidePop() })
    cell.addEventListener('focus', () => showPop(cell, cell.dataset.say || bot.name, 0))
    cell.addEventListener('blur', () => { if (popFor === cell) hidePop() })
    return cell
  }

  // 列表变了才重画（点下去的那一下按钮别被换掉）；状态、那句话只改类名和 data，不重画
  function setBots(rows) {
    const bots = Array.isArray(rows) ? rows : []
    used = bots.map((one) => one.color)
    names = bots.map((one) => one.name).filter(Boolean)
    const sig = JSON.stringify(bots.map((one) => [one.id, one.name, one.color, one.current]))
    if (sig !== drawn) {
      drawn = sig
      cells = bots.map(cellEl)
      list.replaceChildren(...cells)
    }
    const first = last.size === 0
    const next = new Map()
    bots.forEach((bot, i) => {
      const cell = cells[i]
      if (!cell) return
      const status = bot.status || ''
      const say = status ? bot.say || '' : ''
      cell.classList.toggle('on', bot.current === true)
      cell.classList.toggle('run', status === 'running')
      cell.classList.toggle('unread', status === 'unread')
      cell.classList.toggle('error', status === 'error')
      // 气泡只说一句「搜索中」这类，不带名字、不用「名字 · 状态」（12-08 定稿 ⑤；12-10 又说了一次）。
      // 是谁看头像的颜色和位置；读屏念的是名字（aria-label），鼠标停上去没状态时出名字
      cell.dataset.say = say
      next.set(bot.id, [status, say])
      // 状态一变（开始干活、换了一类事、后台做完了、出错了）：旁边冒一句，3–5 秒收掉。刚打开窗口那一下不冒
      const was = last.get(bot.id)
      if (!first && say && (!was || was[0] !== status || was[1] !== say)) showPop(cell, cell.dataset.say)
    })
    last = next
    // 当前的换了（新建的、重启后、外面切过来的）：滚进看得见的地方（12-09 u4 P1-2）
    const now = bots.findIndex((one) => one.current === true)
    if (now >= 0 && bots[now].id !== revealed && reveal(cells[now])) revealed = bots[now].id
    paintFade()
  }

  // ── 伙伴多了一屏放不下：当前的滚进来，上下边淡出
  let revealed = '' // 上次滚进来的是哪个（当前没换就不动用户自己滚到的位置）
  function reveal(cell) {
    if (!cell || !list.clientHeight) return false // 还没排版（窗口没出来）：下次再滚
    const box = list.getBoundingClientRect()
    const at = cell.getBoundingClientRect()
    if (at.top < box.top + FADE) list.scrollTop -= box.top + FADE - at.top
    else if (at.bottom > box.bottom - FADE) list.scrollTop += at.bottom - (box.bottom - FADE)
    return true
  }
  // 上面还有就上边淡出，下面还有就下边淡出；滚到头的那边不淡
  function paintFade() {
    const more = list.scrollHeight - list.clientHeight - list.scrollTop
    list.classList.toggle('up', list.scrollTop > 1)
    list.classList.toggle('down', more > 1)
  }
  list.addEventListener('scroll', () => {
    paintFade()
    // 滚的时候气泡对不上头像了：收掉（停在新的那个上面会再冒）
    if (popFor && popFor !== add) hidePop()
  }, { passive: true })
  // 窗口高矮变了、刚排上版：淡出重算；当前的还没滚进来过就再滚一次
  new ResizeObserver(() => {
    const cell = cells.find((one) => one.classList.contains('on'))
    if (cell && cell.dataset.id !== revealed && reveal(cell)) revealed = cell.dataset.id
    paintFade()
  }).observe(list)

  // ── 「＋」弹出来的那块（样子照侧栏齿轮那个小框）：标题、起名字的框、一排颜色圆点、取消 / 建好。
  // 颜色默认选中用得最少的那个（跟不给颜色时 app/bots 挑的同一个），点别的就换；
  // 键盘：Tab 进到这一排落在选中的那个上，左右键挪一个、上下键跳一行，挪到哪个选哪个；读屏念颜色名（12-10）。
  // 回车、点「建好」建（名字和颜色一起给）；空名字不建；取消、Esc、点外面收起
  const title = el('div', 'rtitle', t('top.addTitle'))
  const form = el('form', 'rform')
  const input = document.createElement('input')
  input.type = 'text'
  // 不设 maxLength：那是按 UTF-16 码元算的，12 个表情只放得进 6 个；超长了下面写红字告诉用户
  input.placeholder = t('top.newBotName')
  input.setAttribute('aria-label', t('top.newBotName'))
  // 名字有问题时冒出来的那句红字（空名、超长、重名）
  const note = el('div', 'rnote')
  note.hidden = true
  note.style.color = NOTE_COLOR
  note.setAttribute('role', 'alert')
  const swatches = el('div', 'rswatches')
  swatches.setAttribute('role', 'radiogroup')
  swatches.setAttribute('aria-label', t('top.newBotColor'))
  const dots = Object.entries(COLORS).map(([key, hex]) => {
    const dot = el('button', 'rswatch')
    dot.type = 'button'
    dot.dataset.color = hex
    dot.style.background = hex
    dot.setAttribute('role', 'radio')
    dot.title = t(`top.colors.${key}`)
    dot.setAttribute('aria-label', dot.title)
    dot.addEventListener('click', () => pickDot(hex))
    return dot
  })
  swatches.append(...dots)
  const ok = el('button', 'rok', t('top.newBotCreate'))
  ok.type = 'submit'
  const cancel = el('button', 'rcancel', t('top.newBotCancel'))
  cancel.type = 'button'
  const actions = el('div', 'ractions')
  actions.append(cancel, ok)
  // 选的颜色已经有人用了：提一句（不拦）
  const colorNote = el('div', 'rnote')
  colorNote.hidden = true
  colorNote.style.color = NOTE_COLOR
  form.append(input, note, swatches, colorNote, actions)
  menu.append(title, form)
  let used = [] // 现在各个伙伴的颜色（setBots 记下）：默认选中哪个照它挑
  let names = [] // 现在各个伙伴的名字：重名照它说
  let color = ''

  // 名字有没有问题：空名、超长、重名（重名连桌伴、新闻也算：它们是已有的伙伴）
  function nameProblem(text) {
    return nameIssue(text, { taken: names })
  }
  // 说清是哪儿出的问题（空名点「建好」才说）
  function sayProblem(issue) {
    note.hidden = !issue
    note.textContent = issue === 'empty' ? t('top.newBotNameEmpty') : issue === 'long' ? t('top.newBotNameLong', { count: NAME_MAX_UI }) : issue === 'taken' ? t('top.newBotNameTaken') : ''
  }
  // 打字的时候就说超长、重名（空名等点「建好」再说）
  function onInput() {
    const issue = nameProblem(input.value)
    sayProblem(issue === 'empty' ? '' : issue)
    const hex = color
    const taken = used.map((one) => String(one).toUpperCase()).includes(String(hex).toUpperCase())
    colorNote.hidden = !taken
    colorNote.textContent = taken ? t('top.newBotColorTaken') : ''
  }
  input.addEventListener('input', onInput)

  // 选中这个颜色：圆点描一圈、读屏念「已选中」；只有选中的那个在 Tab 顺序里
  function pickDot(hex, focus = false) {
    color = hex
    for (const dot of dots) {
      const on = dot.dataset.color === hex
      dot.classList.toggle('on', on)
      dot.setAttribute('aria-checked', String(on))
      dot.tabIndex = on ? 0 : -1
      if (on && focus) dot.focus()
    }
    // 这个颜色已经有人用了：提一句（不拦）
    const taken = used.map((one) => String(one).toUpperCase()).includes(String(hex).toUpperCase())
    colorNote.hidden = !taken
    colorNote.textContent = taken ? t('top.newBotColorTaken') : ''
  }
  swatches.addEventListener('keydown', (event) => {
    const at = dots.findIndex((dot) => dot.dataset.color === color)
    const n = dots.length
    const to = {
      ArrowLeft: (at - 1 + n) % n, ArrowRight: (at + 1) % n,
      ArrowUp: at - SWATCH_COLS >= 0 ? at - SWATCH_COLS : at, ArrowDown: at + SWATCH_COLS < n ? at + SWATCH_COLS : at,
      Home: 0, End: n - 1,
    }[event.key]
    if (to === undefined) return
    event.preventDefault()
    pickDot(dots[to].dataset.color, true)
  })

  function openMenu() { hidePop(); pickDot(pickColor(used)); menu.hidden = false; input.value = ''; sayProblem(''); colorNote.hidden = true; input.focus(); add.classList.add('on') }
  function closeMenu() { menu.hidden = true; add.classList.remove('on') }
  add.addEventListener('click', () => (menu.hidden ? openMenu() : closeMenu()))
  add.addEventListener('mouseenter', () => { if (menu.hidden) showPop(add, t('top.newBot'), 0) })
  add.addEventListener('mouseleave', () => { if (popFor === add) hidePop() })
  cancel.addEventListener('click', closeMenu)
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    const name = input.value.trim()
    // 空名、超长、重名：红字说清，不建
    const issue = nameProblem(name)
    if (issue) { sayProblem(issue); input.focus(); return }
    closeMenu()
    act({ type: 'new-bot', name, color })
  })

  // ── 眼睛跟鼠标：每个头像（左边那一排、空对话正中那个、状态行那个）朝指针那边挪一点；指针不动了就不再算（不白跑每一帧）
  let pointer = null
  let frame = 0
  const offsets = new WeakMap()
  function step() {
    frame = 0
    let moving = false
    for (const ava of document.querySelectorAll('#rail .rava, #flow .rava')) {
      const box = ava.getBoundingClientRect()
      let tx = 0
      let ty = 0
      if (pointer) {
        const dx = pointer.x - (box.left + box.width / 2)
        const dy = pointer.y - (box.top + box.height / 2)
        const dist = Math.hypot(dx, dy) || 1
        const k = Math.min(1, dist / FOLLOW.reach)
        tx = (dx / dist) * k * FOLLOW.x
        ty = (dy / dist) * k * FOLLOW.y
      }
      const now = offsets.get(ava) || { x: 0, y: 0 }
      const lerp = pointer ? FOLLOW.lerp : 0.12
      now.x += (tx - now.x) * lerp
      now.y += (ty - now.y) * lerp
      if (Math.abs(tx - now.x) > 0.02 || Math.abs(ty - now.y) > 0.02) moving = true
      offsets.set(ava, now)
      ava.style.setProperty('--ex', `${now.x.toFixed(2)}px`)
      ava.style.setProperty('--ey', `${now.y.toFixed(2)}px`)
    }
    if (moving) frame = requestAnimationFrame(step)
  }
  const kick = () => { if (!frame) frame = requestAnimationFrame(step) }
  addEventListener('pointermove', (event) => {
    if (reduced.matches || !fine.matches) return
    pointer = { x: event.clientX, y: event.clientY }
    kick()
  }, { passive: true })
  document.documentElement.addEventListener('pointerleave', () => { pointer = null; kick() })

  return {
    setBots,
    isOpen: () => !menu.hidden,
    // Esc 收弹层（./task.js）
    close: closeMenu,
    // 点了弹层外面：收起来（点「＋」自己由它的点击管）。这一下只收弹层，不穿透到下面
    // （12-10 r5：点在空对话的例句上，例句跟着填进了输入框）；没等来点击（拖走了）半秒后作罢
    outside(target) {
      if (menu.hidden || menu.contains(target) || add.contains(target)) return
      closeMenu()
      const swallow = (event) => { event.stopPropagation(); event.preventDefault() }
      addEventListener('click', swallow, { capture: true, once: true })
      setTimeout(() => removeEventListener('click', swallow, { capture: true }), 500)
    },
  }
}
