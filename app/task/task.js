// 任务窗页面：拿到视图就照着画，用户的动作原样发回主进程；自己不算状态、不存东西。
// 顶上顶着文件夹，下面一条对话流：我说的话 · 模型说的每一段 · 产出卡。

import { breakableText, markdownEl } from './markdown-view.js'
import { getChartTarget, svgToPng } from './chart-export.js'
import { countdownText } from './wait.mjs'
import { keepAtBottom, scrollDecision } from './scroll.mjs'
import { createDrafts } from './draft.mjs'
import { createPanelAnim } from './panel-anim.mjs'
import { createTick } from './tick.mjs'
import { createInputAnim } from './input-anim.mjs'
import { SHADOW_BOTTOM, SHADOW_TOP } from './window.mjs'
import { createHistoryView } from './history-view.js'
import { avatarEl, createRail } from './rail-view.js'
import { createSidePanel } from './side-panel.js'
import { createAsks } from './asks.js'
import { createTagRow } from './tagrow.mjs'
import { createChipRow } from './chips-view.js'
import { createPasteInput } from './paste-input.mjs'
import { splitDropped } from './dropped.mjs'
import { escapeAction } from './escape.mjs'
import { createStopGuard, isBlank } from './send-guard.mjs'
import { createSender } from './send.mjs'
import { installEl as installCardEl } from './install-card.mjs'
import { permissionEl } from './permission-card.mjs'
import { flowSig, foldPreview, freshBlocks, isLong, latestMark, mailMarks, markedReplies } from './flow-marks.mjs'
import { installFoldCopy } from './fold-copy.js'
import { dayEl, starterEl } from './starter-view.js'
import { webCardEl } from './web-card.js'
import { askCardEl } from './ask-card.js'
import { nameEl, olderEl } from './name-view.js'
import { errorTail } from '../copy/line.mjs'
import { paint, t } from '../copy/copy.mjs'
import { previewShown } from '../preview/model.mjs'

// 页面里写死的字（html 上的 data-t）：窗口第一次显示前先换掉
paint(document)

const $ = (sel) => document.querySelector(sel)
const els = {
  top: $('#top'),
  wherebtn: $('#where-btn'), wherename: $('#where-name'), wheredot: $('#where-dot'), browserbtn: $('#browserbtn'), previewbtn: $('#previewbtn'), newtask: $('#newtask'), sidebtn: $('#sidebtn'),
  flow: $('#flow'), latest: $('#latest'), tagrow: $('#tagrow'), tags: $('#tags'), notes: $('#notes'), banner: $('#banner'),
  addfile: $('#addfile'), inputwrap: $('#inputwrap'), input: $('#input'),
  send: $('#send'), sendtext: $('#sendtext'), stop: $('#stop'), chiprow: $('#chiprow'), handlebar: $('#handlebar'),
  drop: $('#dropmask'), tagmenu: $('#tagmenu'), docicon: $('#docicon'),
}
const bridge = window.task || null
const panel = document.getElementById('panel')
const stillMedia = matchMedia('(prefers-reduced-motion: reduce)')
let view = null
let lastJson = ''
let stick = true
let forceBottom = false // 刚发完消息，一定滚到底
let lastBlocks = ''
let inputOpen = false // 输入胶囊展开着没
let dragOn = false // 正在拖底边把手
let dragFrom = 0 // 按下那一下的面板高
let dragY = 0 // 按下那一下的指针位置
let outDrag = null // 正从产出卡往外拖：{ left } 离开过这个窗口没有；拖完了归 null

const act = (action) => { if (bridge) bridge.act(action) }

// 主进程让页面把那张图导成 PNG：另存为图片（存文件）或复制图片（进剪贴板）
if (bridge && typeof bridge.onChartExport === 'function') {
  bridge.onChartExport(async (payload) => {
    const one = getChartTarget()
    if (!one) return
    try {
      const dataUrl = await svgToPng(one.source)
      bridge.chartImage({ action: payload?.action === 'copy' ? 'copy' : 'save', dataUrl })
    } catch (error) {
      // 导不出来就当没这回事，不打扰用户
    }
  })
}

// 顶栏胶囊上写的字：壳给什么写什么（一直是「任务列表」，文件夹路径在停上去的提示里）
const folderLabel = (info) => info.text

const atBottom = () => els.flow.scrollHeight - els.flow.scrollTop - els.flow.clientHeight < 4

// 历史：顶栏「▾」弹出的「历史记录」下拉 + 「看全部…」换出的整页。
// 列表和打开都走主进程；没有桥（预览壳）就拿不到列表，界面照样开、不报错。
const historyView = createHistoryView({
  where: $('#where'),
  panel,
  list: (payload) => (bridge && typeof bridge.historyList === 'function'
    ? bridge.historyList(payload).catch(() => null)
    : Promise.resolve(null)),
  open: (id) => (bridge && typeof bridge.historyOpen === 'function'
    ? bridge.historyOpen(id).catch(() => null)
    : Promise.resolve(null)),
})
// 0.5 B 方案：左边一排伙伴的头像，点谁跟谁说（视图里带伙伴列表时）；没有伙伴还是顶栏胶囊点开历史下拉
const rail = createRail({ host: $('#rail'), panel, act })
const hasBots = () => Boolean(view && Array.isArray(view.top.bots))
// 右边那块侧栏（0.5 起，只有伙伴有）：齿轮（改名字和颜色）、动态（定时任务、工具）、资料；预览也在这个位置
const sidePanel = createSidePanel({ root: $('#side'), act })
// 伙伴这一轮做完给的：对话最后的「要登录」卡
const asks = createAsks({ act })

// 小签行：文件、贴的图、贴的长文字都变成小签（画法和菜单在 ./tagrow.mjs）。
// 「改回文字」取回的字放进输入框：已有字就另起一行，展开胶囊接着打。
const tagRow = createTagRow({
  row: els.tagrow,
  list: els.tags,
  menu: els.tagmenu,
  act,
  bridge,
  view: () => view,
  onRestore: (text) => {
    els.input.value = els.input.value ? `${els.input.value}\n${text}` : text
    drafts.save()
    setInputOpen(true, true)
  },
})
// 输入框里没发的字：一个伙伴一份，切走时记下、切回来放回去，重启以后还在（./draft.mjs）
const drafts = createDrafts({ input: els.input })
// 发出去的一句话：主进程收下了才清输入框（发不出去就留着，别把用户的话丢了，见 ./send.mjs）
const sender = createSender({ input: els.input, drafts, act, view: () => view })

// 输入框里贴东西的分流（图 / 长字 / 短字 / 文件）在 ./paste-input.mjs
if (bridge) createPasteInput({ input: els.input, bridge })

// 气泡里的小块：发出去的文件在工作区里的那份拷贝。图片带缩略图，其它带图标 + 文件名；
// 放不下收成「+N」。点一下让主进程在预览窗里打开那份拷贝（画法在 ./chips-view.js）
const chipRow = createChipRow({ doc: document, bridge, icon: els.docicon })
installFoldCopy(els.flow, (body) => folded.get(body))

// 垂下来和收回：页面第一帧是收起状态，壳说一声才垂下来。
// 帘子往下拉开：露出的高度从 1 到整窗，同时从上方 16px 落到位，前 120ms 淡入。
// 收回：帘子往上收，窗往上走 12px，最后 120ms 淡出。
// 中途改了方向：倒着走，从当前位置接着走，不重放也不叠两段。
// 动画放不完（窗被别的窗压着、页面被判成看不见）也有兜底：./panel-anim.mjs
const panelAnim = createPanelAnim({ panel, reduce: () => stillMedia.matches })

// 输入胶囊：不用时收成一行的胶囊，点一下或开始打字展开成三行；失焦且没内容时收回。
// 展开 / 收起的过渡在 input-anim.mjs：先量高再切类，height 从旧值走到新值，发送钮贴着框角不动
const inputAnim = createInputAnim({ wrap: els.inputwrap, input: els.input, reduce: () => stillMedia.matches })
function setInputOpen(open, focus) {
  const want = open === true
  if (inputOpen === want) {
    if (want && focus) els.input.focus()
    return
  }
  inputOpen = want
  inputAnim.to(want)
  if (want && focus) els.input.focus()
}

function buttonEl(label, action, kind) {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.textContent = label
  if (kind) btn.dataset.act = kind
  btn.addEventListener('click', () => act(action))
  return btn
}

// 横幅、对话流里的按钮（「换模型」也是去设置·模型页，任务窗里不选模型）
function buttonFor(one) {
  const btn = buttonEl(one.label, { type: one.action })
  if (one.action === 'continue') btn.classList.add('primary')
  return btn
}

// 等待行：模型那边忙，等一会儿自己再试。一段照常折行的字（秒数自己倒数），右边一个「停下」。
// 没有倒数的那种（超时那句本身就是「正在重新连接」，until 是 0）只摆整句，不再接倒数那截。
function waitEl(block) {
  const el = document.createElement('div')
  el.className = 'wait'
  const until = Number(block.until) || 0
  const text = document.createElement('span')
  text.className = 'wtext'
  const head = typeof block.head === 'string' ? block.head : ''
  const tail = typeof block.tail === 'string' ? block.tail : ''
  // 拆不出三段又没有倒数：整句照摆
  const whole = !head && !tail && until <= 0
  text.append(document.createTextNode(whole ? String(block.text || '') : head))
  if (until > 0) {
    const secs = document.createElement('span')
    secs.className = 'wsecs'
    secs.dataset.until = String(until)
    secs.textContent = countdownText(until)
    text.append(secs)
  }
  text.append(document.createTextNode(tail))
  el.append(text)
  if (block.buttons && block.buttons.length) {
    const btns = document.createElement('div')
    btns.className = 'btns'
    for (const one of block.buttons) btns.append(buttonFor(one))
    el.append(btns)
  }
  return el
}

// 气泡里的字：太长（5000 字原来撑出 3620px 高）就折起来只露几行，下面一个「展开」；
// 对话流每次整个重画，展开着的记在 unfolded 里。
// 字走 breakableText：一长串中文标点（「。。。」「））））」）原来会把排版卡死好几秒
// 折着只画开头（foldPreview），点「展开」才画全文；折着复制也是全文（restOf 给 ./fold-copy.js）
const unfolded = new Set()
const folded = new WeakMap()
function bubbleText(tx, block) {
  // 模型写的（别的伙伴来的信 block.from、定时任务那一期 block.routine）跟回答一样排版、链接能点；用户说的话原样摆
  const textOf = (text) => (block.from || block.routine ? markdownEl(text, bridge) : breakableText(text))
  if (!isLong(block.text)) {
    tx.append(textOf(block.text))
    return
  }
  const id = `${block.kind}:${block.round}:${block.text.length}:${block.text.slice(0, 24)}`
  const body = document.createElement('div')
  body.className = 'body'
  const head = foldPreview(block.text)
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = 'unfold'
  const show = () => {
    const open = unfolded.has(id)
    body.textContent = ''
    body.append(textOf(open ? block.text : head))
    folded.set(body, open ? '' : block.text.slice(head.length))
    body.classList.toggle('fold', !open)
    btn.textContent = open ? view.labels.fold : view.labels.unfold
  }
  btn.addEventListener('click', () => {
    if (unfolded.has(id)) unfolded.delete(id)
    else unfolded.add(id)
    show()
  })
  show()
  tx.append(body, btn)
}

// 我说的：右边纸色气泡，带了的文件在气泡里摆成小块（图片带缩略图，点一下能打开）
function userEl(block) {
  const el = document.createElement('div')
  // 定时任务的来信（block.routine）：靠左、跟回答一样的白气泡，不画「来自「定时任务…」的信」那行（12-18 ）
  el.className = block.from ? 'user mail' : block.routine ? 'user mail routine' : 'user'
  // 别的 bot 来的信：气泡上面一行灰字「来自「新闻」的信」（不是用户说的）
  if (block.from) {
    const from = document.createElement('div')
    from.className = 'from'
    from.textContent = block.from
    el.append(from)
  }
  const tx = document.createElement('div')
  tx.className = 'tx'
  bubbleText(tx, block)
  const chips = chipRow.render(block)
  if (chips) tx.append(chips)
  el.append(tx)
  return el
}

// 干活中插进去的那句话：右边纸色气泡（跟「我说的」一样，干活中挂上的文件也摆成小块）。
// 还没回音（插进这一步了、排队等这轮干完）：气泡左边一个小转圈；有回音了就没了。
// 12-15 审：原来下面一行灰字「已发送，正在等待模型响应」，换成转圈
function steerEl(block) {
  const el = document.createElement('div')
  el.className = 'steer'
  const row = document.createElement('div')
  row.className = 'srow'
  if (block.status) {
    const spin = document.createElement('span')
    spin.className = 'sspin'
    spin.setAttribute('aria-hidden', 'true')
    row.append(spin)
  }
  const bubble = document.createElement('div')
  bubble.className = 'user'
  const tx = document.createElement('div')
  tx.className = 'tx'
  bubbleText(tx, block)
  const chips = chipRow.render(block)
  if (chips) tx.append(chips)
  bubble.append(tx)
  row.append(bubble)
  el.append(row)
  return el
}

// 干活中：对话流最下面一行浅字，前面一个会动的小脑袋（伙伴的颜色，眼睛来回扫；0.4 那种任务还是小转圈），
// 只说四类里的一类，不带计时（没具体在干的时候是「思考中」，一直有字）
function workingEl(block) {
  const el = document.createElement('div')
  el.className = 'working'
  const bot = view.top.bot
  const spin = bot ? avatarEl(bot.color, 'rava run') : document.createElement('i')
  if (!bot) spin.className = 'spin'
  spin.setAttribute('aria-hidden', 'true')
  el.append(spin)
  if (!block.text) return el
  const label = document.createElement('span')
  label.textContent = block.text
  el.append(label)
  return el
}

// 产出卡：文档图标 · 文件名 · 一行「点击预览」（这张卡能拖出去，右键有系统菜单）
function cardEl(block) {
  const card = block.card
  const el = document.createElement('article')
  el.className = 'card'
  el.dataset.path = card.path || ''
  // 0.5 成品卡（12-08 定稿）：跟内容一样宽；左边一页纸的样子（颜色照文件类型），右边文件名和「点击预览」；
  // 不带按钮，整张点一下就预览，另存为在右键里
  const badge = document.createElement('span')
  badge.className = 'cbadge'
  badge.dataset.kind = card.letter || ''
  badge.textContent = card.letter || ''
  const words = document.createElement('div')
  words.className = 'cwords'
  const sub = document.createElement('div')
  sub.className = 'sub'
  sub.textContent = card.sub
  if (card.older) sub.append(olderEl(card.older))
  words.append(nameEl(card.name), sub)
  // 右边的下载钮（12-10 照 Grok Bot）：点它另存一份出去（系统另存为框）；点卡片别处还是预览
  const down = document.createElement('button')
  down.type = 'button'
  down.className = 'cdown'
  down.title = view.labels.download
  down.setAttribute('aria-label', `${view.labels.download} ${card.name || ''}`.trim())
  const icon = document.createElement('img')
  icon.src = 'icons/download.svg'
  icon.alt = ''
  down.append(icon)
  // 按在钮上不算拖卡、不算点卡
  down.addEventListener('pointerdown', (event) => event.stopPropagation())
  down.addEventListener('click', (event) => { event.stopPropagation(); act({ type: 'save-as', path: card.path }) })
  el.append(badge, words, ...(card.gone ? [] : [down]))
  // 按下以后挪过（在拖文件）就不算点
  let downAt = null
  el.addEventListener('pointerdown', (event) => { downAt = event.button === 0 ? { x: event.clientX, y: event.clientY } : null })
  el.addEventListener('click', (event) => {
    const moved = downAt && Math.hypot(event.clientX - downAt.x, event.clientY - downAt.y) > 4
    downAt = null
    if (!moved) act({ type: 'preview', path: card.path })
  })
  // 右键这张卡：弹系统原生菜单（预览 / 打开 / 在文件夹里显示 / 另存为），主进程那边弹
  el.addEventListener('contextmenu', (event) => {
    event.preventDefault()
    if (bridge && typeof bridge.cardMenu === 'function') bridge.cardMenu(card.path)
  })
  // 按住这张卡拖，文件跟着鼠标走（主进程起系统拖拽）；按下那一下先让主进程问好这种文件的图标
  el.draggable = true
  el.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return // 只有左键按住才会拖
    if (bridge && typeof bridge.dragPrep === 'function') bridge.dragPrep(card.path)
  })
  el.addEventListener('dragstart', (event) => {
    event.preventDefault()
    // 刚从自己这儿拖出去：没离开过这个窗口之前，窗口不接这份（免得一拖就落回聊天里）
    outDrag = { left: false }
    if (bridge && typeof bridge.dragOut === 'function') bridge.dragOut(card.path)
  })
  return el
}

function blockEl(block) {
  if (block.kind === 'user') return userEl(block)
  if (block.kind === 'steer') return steerEl(block)
  if (block.kind === 'working') return workingEl(block)
  if (block.kind === 'wait') return waitEl(block)
  if (block.kind === 'card') return cardEl(block)
  if (block.kind === 'web') return webCardEl(block, act)
  if (block.kind === 'ask') return askCardEl(block, act)
  if (block.kind === 'install') return installCardEl(block, view.labels, act)
  if (block.kind === 'permission') return permissionEl(block, view.labels, act)
  const el = document.createElement('div')
  el.className = block.kind === 'reply' ? 'reply' : block.quiet ? 'note quiet' : 'note'
  if (block.kind === 'reply') {
    el.append(markdownEl(block.text, bridge))
    return el
  }
  el.textContent = block.text
  if (block.buttons && block.buttons.length) {
    const btns = document.createElement('div')
    btns.className = 'btns'
    for (const one of block.buttons) btns.append(buttonFor(one))
    el.append(btns)
  }
  return el
}

// 重画对话流：滚到哪，看离底多远。
// 用户自己在往上翻着看（离底超过 80px）就别硬拽，右下角露一个「回到最新」。
// 它说的话（回答、说明、产出卡、干活中那行）前面带一个小岛头像，连续几段共用一个。
function renderFlow() {
  const el = els.flow
  // 对话流要看的都没变（只是横幅、输入框那些变了）：不重画，长消息那块不跟着重建
  const sig = flowSig(view, hasBots())
  if (sig === lastBlocks && !forceBottom) return updateLatest()
  const distance = el.scrollHeight - el.scrollTop - el.clientHeight
  // 原本贴着底的（stick）接着到底：横幅、小签行先撑开、对话区一下矮了 96px 也不算用户往上翻（12-10 回归）
  const decision = scrollDecision({ distance, force: forceBottom || stick })
  const back = el.scrollTop
  el.textContent = ''
  let group = null
  let marked = false
  const fresh = freshBlocks(view.blocks) // 新起一段的块（桌伴替伙伴开的那一轮：招呼）：见 ./flow-marks.mjs
  // AI 生成的标识：一轮做完了，只加在这一轮最后一段回答那一组的最后（插话切出来的前几组不加）；那句话只挂在最近做完的那段下面，前几轮只留「记住了」「问了谁」的小图标
  const marks = markedReplies(view.blocks, view.phase)
  // 定时任务、别的伙伴的来信也是 AI 写的：最新一条是信，那句话挂到信（和它带的成品卡）下面，上一段回答不再挂
  const mails = mailMarks(view.blocks, view.phase)
  const latest = latestMark(marks, mails)
  let markedRound = null
  let markedIndex = -1
  const aiText = () => {
    const text = document.createElement('span')
    text.textContent = view.labels.aiLabel
    return text
  }
  const close = () => {
    const notes = (view.roundNotes || {})[markedRound]
    const icons = [['remembered', 'icons/remembered.svg']].filter(([key]) => notes && notes[key])
    if (group && marked && (markedIndex === latest || icons.length)) {
      const mark = document.createElement('div')
      mark.className = 'ailabel'
      if (markedIndex === latest) mark.append(aiText())
      // bot 这一轮问了谁、记下了什么：灰字右边两个小图标，停上去看（只有用到了才挂）
      for (const [key, src] of icons) {
        const icon = document.createElement('img')
        icon.className = 'anote'
        icon.src = src
        icon.width = 14
        icon.height = 14
        icon.alt = notes[key]
        icon.title = notes[key]
        mark.append(icon)
      }
      group.lastChild.append(mark)
    }
    group = null
    marked = false
  }
  for (const [index, block] of view.blocks.entries()) {
    if (block.kind === 'user' || block.kind === 'steer') {
      close()
      if (block.day) el.append(dayEl(block.day)) // 每天第一句上面一条细线写哪天
      const node = blockEl(block)
      // 最新一条是一封信（或定时任务那一期）、后面什么都没挂：AI 生成的标识挂在它下面
      if (index === latest && (block.from || block.routine)) {
        const mark = document.createElement('div')
        mark.className = 'ailabel'
        mark.append(aiText())
        node.append(mark)
      }
      el.append(node)
      continue
    }
    if (fresh.has(index)) close() // 新起一段：上一段收掉，招呼不接在上一条回答后头
    if (!group) {
      group = document.createElement('div')
      group.className = fresh.has(index) ? 'them fresh' : 'them'
      const body = document.createElement('div')
      body.className = 'tbody'
      // 0.4 那种任务：它说的话前面一个小岛头像；伙伴的头像在左边那一排，对话里不再挂
      if (!hasBots()) {
        const ava = document.createElement('span')
        ava.className = 'ava'
        group.append(ava)
      }
      group.append(body)
      el.append(group)
    }
    if (marks.has(index) || mails.has(index)) { marked = true; markedRound = block.round; markedIndex = index }
    group.lastChild.append(blockEl(block))
  }
  close()
  const login = asks.loginCard(view.asks)
  if (login) el.append(login)
  if (view.starter) el.append(starterEl(view.starter, pickStarter, avatarEl))
  if (decision === 'bottom') {
    el.scrollTop = el.scrollHeight
    stick = true
  } else {
    el.scrollTop = back
    stick = false
  }
  lastBlocks = sig
  forceBottom = false
  updateLatest()
}

// 新用户第一次打开、对话还空着：「试试这样说」几个例子，点了把那句话填进输入框（光标放最后，不替用户发）
// 点了空对话里的例子：那句话填进输入框（光标放最后，不替用户发）。画在 ./starter-view.js
function pickStarter(text) {
  els.input.value = text
  setInputOpen(true, true)
  els.input.setSelectionRange(text.length, text.length)
  els.input.dispatchEvent(new Event('input'))
}

// 右下角那个小按钮「回到最新」：往上翻着看的时候露出来
function updateLatest() {
  if (!view) return
  els.latest.hidden = stick
  els.latest.textContent = view.labels.latest
}

// 输入框上方那一条：报错是红色横幅（停工那句，下面一排按钮）；提示是灰色一行，右边一个 ×（点了收起，发下一句也收起）
function renderBanner() {
  const one = view.banner
  els.banner.textContent = ''
  els.banner.hidden = !one
  els.banner.className = one ? one.level : ''
  if (!one) return
  const text = document.createElement('div')
  text.className = 'btext'
  text.textContent = one.text
  // 后面一截灰色小字：服务商回的人话原话（带汉字那句）才挂，没有就不挂。码不进界面（查日志时对得上）
  const tail = errorTail(one.raw)
  if (tail) {
    const tag = document.createElement('span')
    tag.className = 'code'
    tag.textContent = tail
    text.append(tag)
  }
  els.banner.append(text)
  if (one.buttons.length) {
    const btns = document.createElement('div')
    btns.className = 'btns'
    for (const b of one.buttons) btns.append(buttonFor(b))
    els.banner.append(btns)
  }
  if (one.level === 'notice') {
    const close = document.createElement('button')
    close.type = 'button'
    close.className = 'x'
    close.textContent = '×'
    close.title = view.labels.dismiss
    close.addEventListener('click', () => act({ type: 'dismiss' }))
    els.banner.append(close)
  }
}

// 小签：文件变成输入区上沿的小签，签多了收成 +n；画法在 ./tagrow.mjs

function renderTags() {
  tagRow.render()
}

// 窗高定一条：拖底边把手改（算法在主进程的 height.mjs），这里只量指针。
// 面板高 = 窗高减上下给阴影留的余量
const panelHeight = () => innerHeight - SHADOW_TOP - SHADOW_BOTTOM

// 静下来以后那两句的轮换、等待行的倒数：自己走（表在 ./tick.mjs：
// 只在真有东西要倒数的时候才开，页面藏起来也停）
const tick = createTick({ flow: els.flow, hidden: () => document.visibilityState === 'hidden' })

const stopGuard = createStopGuard()
function render(next) {
  const first = !view
  // 同一个视图不重画：重画会把按钮换掉，鼠标点下去就落空
  const json = JSON.stringify(next)
  if (json === lastJson) return
  lastJson = json
  const wasFocus = view ? view.input.focus : false
  view = next
  document.title = view.title
  els.wherename.textContent = folderLabel(view.top.path)
  // 名字长了是省略号：停上去看全名（别的伙伴有新消息，左边它的头像自己挂红点）
  els.wherebtn.title = els.wherename.textContent
  // 「预览」的小图标：这次对话有成品或材料才露出来
  const preview = view.top.preview
  els.previewbtn.hidden = !previewShown(preview)
  if (!els.previewbtn.hidden) els.previewbtn.title = t('output.preview')
  // 干活中也能点：这一条留在后台接着跑，另开一条新的（只有 0.4 那种任务有；伙伴的对话不清空）
  els.newtask.textContent = view.top.newTask
  // bot：胶囊上名字前是它的小脑袋（跟小岛一个样子，它的颜色），对话里它说的话旁边也是；切换下拉照列表画
  const bot = view.top.bot
  els.wheredot.hidden = !bot
  document.body.classList.toggle('with-bot', Boolean(bot))
  if (bot) document.body.style.setProperty('--bot-ink', bot.color)
  else document.body.style.removeProperty('--bot-ink')
  // 换了伙伴：输入框换上它那份草稿（有字就展开胶囊；没字的下面照旧收回）
  if (drafts.show(bot ? bot.id : '') && els.input.value) setInputOpen(true, false)
  $('#rail').hidden = !hasBots()
  if (hasBots()) rail.setBots(view.top.bots)
  // bot：顶栏右边是面板图标（资料、例行、浏览器都在面板里），不再单开预览
  els.sidebtn.hidden = !bot
  els.sidebtn.title = view.top.sideTip || ''
  // 它的浏览器：起着才露，它在干活时点亮；点了单开浏览器窗口
  els.browserbtn.hidden = !view.top.browser
  els.browserbtn.classList.toggle('busy', view.top.browser?.busy === true)
  els.browserbtn.title = view.top.browser?.tip || ''
  if (bot) els.previewbtn.hidden = true
  sidePanel.setView(view.side, view.top)
  els.newtask.hidden = Boolean(bot)
  // 历史下拉跟着视图走：当前那条换了重描一遍
  historyView.setView({ currentId: view.top.historyId, statusSig: view.statusSig })
  renderTags()
  // 输入框上方那句提醒：图、扫描件现在的模型看不了（只提醒，带一个「去配」）
  els.notes.textContent = ''
  if (view.remind) {
    const line = document.createElement('div')
    line.className = 'remind'
    // 「去配」开设置·模型；「去选」打开换模型的菜单（跟横幅上「换模型」同一个口子）
    line.append(document.createTextNode(view.remind.text), buttonFor({ action: view.remind.action, label: view.remind.label }))
    els.notes.append(line)
  }
  els.notes.hidden = !view.remind
  renderBanner()
  els.input.placeholder = view.input.hint
  // 干活中：发送钮一直是发，停下另有一个钮；停在这儿（模型一直忙）时发送钮变成「接着干」
  els.sendtext.textContent = view.input.button === 'stop' ? view.labels.stop : view.input.button === 'continue' ? view.labels.continue : view.labels.send
  els.send.classList.toggle('stop', view.input.button === 'stop')
  syncSendStop()
  // 要回话的、带了文件的画面自动展开；没内容也不在打字的收回去
  if (view.input.focus && (!wasFocus || first)) setInputOpen(true, true)
  else if (isBlank(els.input.value) && document.activeElement !== els.input) setInputOpen(false)
  renderFlow()
  // 刚发出去的那句：主进程收下了（对话里多了一句）才清输入框、收起胶囊
  if (sender.confirm()) { setInputOpen(false); syncSendStop() }
  // 有没有东西要倒数：有就开秒表，没有就停（空闲时页面上一个表都不留）
  tick.sync()
}

// 停止和发送合成一个钮：干活中输入框空着是「停止」，打了字是「发送」（插话）；不干活只有「发送」。
// 打了字又想停：先把字删掉，钮就变回停止（Esc 留给收起任务窗）
// 发送钮灰着：现在的模型看不了图、这几份还没发出去（回车也发不出去，trySend 认 input.canSend）；
// 或者没打字、也没挂文件（原来点了没反应，钮也不灰）
function syncSendStop() {
  // 刚交出去还没被收下的那句不算用户新打的字（不然「停下」键不露出来）
  const mine = sender.pending()
  const stopping = Boolean(view) && view.phase === 'working' && (isBlank(els.input.value) || els.input.value.trim() === mine)
  els.stop.hidden = !stopping
  els.send.hidden = stopping
  // 停止钮刚露出来那半秒不认点击（双击「发送」的第二下就落在这儿）
  stopping ? stopGuard.shown() : stopGuard.hidden()
  if (!view) return
  els.send.disabled = view.input.button === 'send' && (view.input.canSend === false || (isBlank(els.input.value) && !view.tags.length))
}

function trySend() {
  if (!view || !view.input.canSend) return
  // 只挂了文件、没打字：替用户说一句「看看这些文件」发出去
  const text = isBlank(els.input.value) ? view.phase === 'working' ? '' : view.tags.length ? view.labels.filesOnly : '' : els.input.value
  if (!text) return
  // 干活中发出去的是插进去的那一句，不干活时是新的一轮
  forceBottom = true // 发完滚到底，别跳顶
  // 交出去了：输入框先不清，等主进程收下了这句再清（收不下就留着，./send.mjs）
  if (!sender.send(text, view.phase === 'working' ? 'steer' : 'send')) return
  syncSendStop()
}

function hideDrop() {
  els.drop.hidden = true
  for (const one of els.drop.querySelectorAll('.zone')) one.classList.remove('on')
}

function bind() {
  // 胶囊整块一个按钮：点哪都是开关「历史记录」下拉（有伙伴时顶上只是名字，换伙伴在左边一排）
  // 伙伴的对话：点名字开关右边侧栏（大头像、名字、动态和资料，跟 Grok Bot 点名字看资料一样）；原来点了没反应，鼠标停上去却有底色（12-11 r10）
  els.wherebtn.addEventListener('click', () => { if (!hasBots()) historyView.toggle(); else els.sidebtn.click() })
  els.sidebtn.addEventListener('click', () => act({ type: 'side', open: !(view && view.side) }))
  els.browserbtn.addEventListener('click', () => act({ type: 'browser-open' }))
  // 「预览」的小图标：打开预览窗看这次对话（选中最新的一份成品）
  els.previewbtn.addEventListener('click', () => {
    const preview = view && view.top.preview
    if (preview && preview.path) act({ type: 'preview-folder', path: preview.path })
  })
  els.newtask.addEventListener('click', () => act({ type: 'new' }))
  els.addfile.addEventListener('click', () => act({ type: 'add' }))
  // 输入胶囊：点一下展开；开始打字也展开；失焦且没内容时收回
  els.inputwrap.addEventListener('pointerdown', () => {
    if (!inputOpen) setInputOpen(true, true)
  })
  els.input.addEventListener('input', () => {
    if (!inputOpen && els.input.value) setInputOpen(true, false)
    drafts.save()
    syncSendStop()
  })
  // 胶囊里文字框以外的地方（放小签那一排、边上的空白）：按下鼠标别把焦点从文字框拿走，
  // 不然文字框一失焦，空着的胶囊就收回去了（在输入区右键想粘贴时最常见）。
  // 右键哪里都这样（小签自己的右键菜单照常弹）；左键只管点不了的空白处，按钮照常拿焦点
  els.inputwrap.addEventListener('mousedown', (event) => {
    if (!inputOpen || event.target === els.input) return
    if (event.button === 2 || !event.target.closest('button, a, input, textarea, select')) event.preventDefault()
  })
  // 失焦且没内容才收回；切到别的程序（整个窗口失焦）不算「点了外面」
  els.input.addEventListener('blur', () => {
    if (!document.hasFocus()) return
    if (inputOpen && isBlank(els.input.value)) setInputOpen(false)
  })
  addEventListener('pointerdown', (event) => {
    // 点胶囊自己不算「点外面」：下拉的开关交给胶囊的点击处理
    if (!els.wherebtn.contains(event.target)) historyView.outside(event.target)
    rail.outside(event.target)
    sidePanel.outside(event.target)
    if (!els.tagmenu.hidden && !els.tagmenu.contains(event.target)) els.tagmenu.hidden = true
  }, true)
  addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return
    // 「＋」弹出来的新建伙伴开着：先收它
    if (rail.isOpen()) { rail.close(); return }
    // 弹层、下拉、菜单开着先关它们；再是侧栏；都没开就把任务窗收起来（输入框里有字也收，字留着）
    const what = escapeAction({
      history: historyView.isOpen() || historyView.isPageOpen(),
      tag: !els.tagmenu.hidden,
      inputOpen,
      inputEmpty: isBlank(els.input.value),
    })
    if (what === 'history') { historyView.onEscape(); return }
    if (what === 'tag') { els.tagmenu.hidden = true; return }
    // 侧栏开着：依次收删除问句、齿轮框、预览、侧栏本身（side-panel.js 的 onEscape）
    if (sidePanel.isOpen() && sidePanel.onEscape()) return
    if (what === 'input') { setInputOpen(false); return }
    if (bridge && typeof bridge.hide === 'function') bridge.hide()
  })
  els.input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return
    event.preventDefault()
    trySend()
  })
  els.send.addEventListener('click', () => {
    if (!view) return
    if (view.input.button === 'continue') { act({ type: 'continue' }); return }
    trySend()
  })
  els.stop.addEventListener('click', () => {
    if (!view) return
    if (!stopGuard.canStop()) return // 停止钮刚露出来那半秒不认（双击发送的第二下会落到这儿）
    act({ type: 'stop' })
  })
  // 到底了就贴底；只有真往上滚了（用户翻看）才松开。对话区自己变矮时，程序滚到底的那次 scroll 晚一帧到，
  // 那时又矮了一截、不在底，不能当成用户往上翻（12-10 回归：刚启动点输入框，最后一条被切 53px）
  let lastTop = 0
  els.flow.addEventListener('scroll', () => {
    const top = els.flow.scrollTop
    if (atBottom()) stick = true
    else if (top < lastTop - 1) stick = false
    lastTop = top
    updateLatest()
  })
  // 对话区变矮（横幅、输入框长高）时原本贴底的接着贴底，往上翻着的不动（./scroll.mjs）
  keepAtBottom(els.flow, () => stick)
  // 任务窗收起来（页面藏起来）的时候秒表停；露出来再接着走
  document.addEventListener('visibilitychange', () => tick.sync())
  els.latest.addEventListener('click', () => {
    stick = true
    els.flow.scrollTop = els.flow.scrollHeight
    updateLatest()
  })
  // 底边把手：拖着改窗高，算法在主进程；抬手那一下记下来
  els.handlebar.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return
    dragOn = true
    dragFrom = panelHeight()
    dragY = event.clientY
    try { els.handlebar.setPointerCapture(event.pointerId) } catch { /* 没抓住也能拖 */ }
    event.preventDefault()
  })
  els.handlebar.addEventListener('pointermove', (event) => {
    if (!dragOn || !bridge) return
    bridge.height({ from: dragFrom, startY: dragY, nowY: event.clientY })
  })
  const endDrag = (event, commit) => {
    if (!dragOn) return
    dragOn = false
    if (bridge) bridge.height({ from: dragFrom, startY: dragY, nowY: event.clientY, commit })
  }
  els.handlebar.addEventListener('pointerup', (event) => endDrag(event, true))
  els.handlebar.addEventListener('pointercancel', (event) => endDrag(event, false))
  // 拖着文件进窗：整窗一块，压上去变实线（干活中拖进来的也收：挂在输入框上，跟下一句一起发）。
  // 从自己的产出卡拖出去的：还没离开过这个窗口就不接（不显示那一层、松手也不落）；出去再回来才接
  const inOwnWindow = () => Boolean(outDrag && !outDrag.left)
  addEventListener('dragover', (event) => {
    if (!event.dataTransfer.types.includes('Files') || inOwnWindow()) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    els.drop.hidden = false
  })
  addEventListener('dragleave', (event) => {
    if (event.relatedTarget) return
    if (outDrag) outDrag.left = true
    hideDrop()
  })
  addEventListener('drop', () => {
    outDrag = null
    hideDrop()
  })
  if (bridge && typeof bridge.onDragEnd === 'function') bridge.onDragEnd(() => { outDrag = null; hideDrop() })
  els.drop.addEventListener('dragover', (event) => {
    if (!event.dataTransfer.types.includes('Files') || inOwnWindow()) return
    event.preventDefault()
    const zone = event.target.closest('.zone')
    for (const one of els.drop.querySelectorAll('.zone')) one.classList.toggle('on', one === zone)
  })
  els.drop.addEventListener('drop', (event) => {
    if (!event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    hideDrop()
    if (!bridge) return
    void splitDropped([...event.dataTransfer.files], bridge.pathOf).then(({ paths, images }) => {
      if (paths.length) bridge.drop(paths)
      if (images.length) bridge.pasteImages(images)
    })
  })
}

bind()
if (bridge) {
  // 有壳才有收起状态：壳说一声才垂下来
  panel.classList.add('closed')
  bridge.onView((next) => render(next))
  bridge.onAnim((kind) => panelAnim.play(kind))
  bridge.ready().then((first) => { if (first) render(first) }).catch(() => {})
}
