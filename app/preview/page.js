// 预览窗的页面：左边列出成品和材料，右边显示当前这一份（只读）。
// 显示成什么样由主进程说了算（图片直接看、分页文档一页一张图、Excel 渲成图片（大表一段一段要）、
// CSV 排成表、网页用 srcdoc 装起来、md 照任务窗回话的样子排、别的就说为什么看不了）。这里只管摆出来、缩放、
// 左栏自动刷新、键盘（上下键换文件、Ctrl+F 查找、Ctrl+A 只选画布）。几种摆法在 ./page-views.js，查找在 ./page-find.js。

import { paint, t } from '../copy/copy.mjs'
import {
  createPager,
  FIT_PADDING,
  FIT_PADDING_SHEET,
  fitPercent,
  groupMeta,
  headNote,
  isExecutable,
  kindOf,
  MAX_PAGES,
  MAX_SHEET_ROWS,
  needsHighDpi,
  pageBatches,
  scrollTopAfterZoom,
  sheetStartZoom,
  zoomStep,
  ZOOM_STEPS,
} from './model.mjs'
import { cannotBox, csvTable, markdownDoc, plainText, rowEl, webView } from './page-views.js'
import { createFind } from './page-find.js'

paint(document)
const $ = (id) => document.getElementById(id)
const els = {
  files: $('files'),
  done: $('done-list'),
  material: $('material-list'),
  doneCount: $('done-count'),
  materialCount: $('material-count'),
  divider: $('files-divider'),
  doneGroup: $('done-group'),
  materialGroup: $('material-group'),
  head: $('head'),
  name: $('head-name'),
  note: $('head-note'),
  loading: $('loading'),
  content: $('content'),
  canvas: $('canvas'),
  toast: $('toast'),
  foot: $('foot'),
  sheets: $('sheets'),
  pages: $('pages'),
  zoom: $('zoom'),
  zoomFit: $('zoom-fit'),
  zoomOut: $('zoom-out'),
  zoomIn: $('zoom-in'),
  zoomValue: $('zoom-value'),
  open: $('btn-open'),
  actions: ['btn-open', 'btn-reveal', 'btn-save'].map((id) => $(id)),
}

// 现在看的是哪一份、哪张表；mtime / size 用来看它是不是被改过（左栏刷新时比）
let current = { path: '', kind: 'file', missing: false, mtime: 0, size: 0 }
// 左栏现在的清单（刷新时跟新的比，没变就不重画，不打断滚动和焦点）
let listed = { done: [], material: [] }
let listedSig = ''
let sheet = ''
// 现在是哪种看法（决定缩放显不显示）
let view = ''
// 缩放：fit 是适应宽度，step 是落在某一档上
let zoom = { mode: 'fit', value: 100 }
// 分页文档：页号 → 那张图
let pageImages = new Map()
// 分页文档后面的页往后一批一批要；换一份看就 stop，上一份还没回来的批次作废，不占着新那份
const pager = createPager((path, pages) => window.preview.pages(path, pages, 200))
// Excel 大表：一段一段往后要（哪张表、哪几行），切表、换一份看就 stop
const sheetPager = createPager((path, part) => window.preview.sheet(path, part.sheet, part.range))
// Excel 大表每张表要到了哪几段：[{ name, rows, ranges, images, next }]，at 是现在看的那张
let sheetState = null
// 换一份看的时候，作废上一份还没回来的回包（show、300 dpi 重渲）
let token = 0
// md 里的链接和本地图片走主进程（markdownEl 认的那几样）：链接用系统浏览器开，
// 图片主进程核过任务文件夹才给地址，不给就摆说明文字；网上的图不去要（remoteImages: false），直接摆说明文字
const mdBridge = {
  openLink: (url) => window.preview.openLink(url),
  image: (url) => window.preview.image(current.path, url),
  remoteImages: false,
}
// 设置里的字号档位（主进程放的页面 zoom）：左栏、顶条、文字跟着放大；
// 分页的图、Excel 的图、图片不跟字号——宽度按它折回去，100% 还是真实大小
let pageScale = Number(new URLSearchParams(location.search).get('scale')) || 1
// 看得见的那几页要不要按 300 dpi 重渲（定时器）
let highDpiTimer = null
let toastTimer = null
// 两组折起来了没有
const folded = new Set()
// Ctrl+F：查的时候左栏、标题条不算（./page-find.js）；长 md 没画的段由 md 那一块自己往下画
const finder = createFind({
  bar: $('findbar'), input: $('find-input'), count: $('find-count'), prev: $('find-prev'), next: $('find-next'), close: $('find-close'),
  scope: [els.files, els.head],
  ahead: () => els.content.querySelector('.mddoc')?.ahead,
})

$('win-close').addEventListener('click', () => window.preview.close())
// 嵌在任务窗侧栏那个位置（0.5 伙伴的对话）：不画自己的标题栏和左边那列文件（文件在侧栏「资料」里），× 挪到右上角那一排
if (new URLSearchParams(location.search).get('embed') === '1') {
  document.body.classList.add('embed')
  $('head-actions').append($('win-close'))
}
// 双击顶上那一条：最大化 / 还原（窗口没有系统标题栏）
$('winbar').addEventListener('dblclick', () => window.preview.max())
document.addEventListener('keydown', onKey)
els.open.addEventListener('click', () => { if (current.path && !current.missing) void openWithSystem() })
$('btn-reveal').addEventListener('click', () => { if (current.path && !current.missing) void tellIfFailed(window.preview.reveal(current.path)) })
$('btn-save').addEventListener('click', () => { if (current.path && !current.missing) void tellIfFailed(window.preview.saveAs(current.path)) })
els.zoomFit.addEventListener('click', () => zoomFit())
els.zoomOut.addEventListener('click', () => zoomBy(-1))
els.zoomIn.addEventListener('click', () => zoomBy(1))
// Ctrl + 滚轮：在画布上缩放
els.canvas.addEventListener('wheel', (event) => {
  if (!event.ctrlKey) return
  event.preventDefault()
  zoomBy(event.deltaY < 0 ? 1 : -1)
}, { passive: false })
// 滚到新的一页：放大着的时候那一页也换成清楚的图
els.canvas.addEventListener('scroll', () => refreshHighDpi())
// 窗口变宽变窄：适应宽度跟着重算
window.addEventListener('resize', () => { if (zoomable()) applyZoom() })
// 字号档位变了：页面 zoom 主进程已经放好，这里把图的宽度重算一遍（图不跟字号）
window.preview.onScale((next) => {
  pageScale = Number(next) || 1
  if (zoomable()) applyZoom()
})
// 预览窗已经开着，主进程又点名要看另一份（左栏也跟着换）
window.preview.onPick(async (path) => {
  await refreshList({ force: true })
  await select(path)
})
// 两组的标题点一下：折起来 / 打开（成品多的时候，材料那一组不用滚过几十行才看得到）
for (const [group, id] of [[els.doneGroup, 'done'], [els.materialGroup, 'material']]) {
  group.querySelector('.group-toggle').addEventListener('click', () => {
    if (folded.has(id)) folded.delete(id)
    else folded.add(id)
    group.classList.toggle('folded', folded.has(id))
  })
}
// 左栏自动刷新：窗口拿到焦点时刷一次，开着时每 4 秒异步刷一次（主进程那边全是异步的文件系统调用）
window.addEventListener('focus', () => { void refreshList() })
setInterval(() => { if (!document.hidden) void refreshList() }, 4000)

// ───────── 键盘

function onKey(event) {
  const typing = event.target instanceof HTMLInputElement
  if (event.key === 'Escape') {
    if (finder.isOpen()) { finder.hide(); return }
    window.preview.close()
    return
  }
  if (event.ctrlKey && !event.altKey && (event.key === 'f' || event.key === 'F')) {
    event.preventDefault()
    finder.open()
    return
  }
  // Ctrl+A：只选画布里的内容（原来连左栏一起选中，复制出来带着一串文件名）
  if (event.ctrlKey && !typing && (event.key === 'a' || event.key === 'A')) {
    event.preventDefault()
    window.getSelection()?.selectAllChildren(els.content)
    return
  }
  // 左栏拿着焦点时，上下键换文件
  if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && els.files.contains(document.activeElement)) {
    event.preventDefault()
    const rows = [...els.files.querySelectorAll('.group:not(.folded) li')]
    const at = rows.findIndex((row) => row.dataset.path === current.path)
    const next = rows[Math.max(0, Math.min(rows.length - 1, at + (event.key === 'ArrowDown' ? 1 : -1)))]
    if (next && next.dataset.path !== current.path) {
      void select(next.dataset.path)
      next.focus()
    }
    return
  }
  if (!event.ctrlKey || typing) return
  if (event.key === '=' || event.key === '+') { event.preventDefault(); zoomBy(1); return }
  if (event.key === '-') { event.preventDefault(); zoomBy(-1); return }
  if (event.key === '0') { event.preventDefault(); zoomFit() }
}

// ───────── 左栏

// 左栏的两组（没变就不重画）
function renderList(groups) {
  listed = { done: groups?.done || [], material: groups?.material || [] }
  const meta = groupMeta(listed)
  els.doneCount.textContent = String(meta.done)
  els.materialCount.textContent = String(meta.material)
  els.divider.hidden = !meta.divider
  // 一组没有文件就整组藏起来（标题、个数、列表都不显示），不留「材料 0」那一行
  els.doneGroup.hidden = !meta.showDone
  els.materialGroup.hidden = !meta.showMaterial
  const put = (list, entries, material) => {
    list.textContent = ''
    for (const one of entries) list.append(rowEl(one, material, (path) => { void select(path) }))
  }
  put(els.done, listed.done, false)
  put(els.material, listed.material, true)
  markActive(current.path, false)
}

// 清单里的这一份（不在就是 null）
function entryOf(path) {
  return [...listed.done, ...listed.material].find((one) => one.path === path) || null
}

// 刷新左栏：清单变了才重画；当前这一份被改过就重新显示，被删了就说「文件已移动或删除」
let refreshing = false
async function refreshList({ force = false } = {}) {
  if (refreshing && !force) return
  refreshing = true
  try {
    const groups = await window.preview.list()
    const sig = JSON.stringify(groups)
    if (!force && sig === listedSig) return
    const before = entryOf(current.path)
    listedSig = sig
    renderList(groups)
    if (force || !current.path) return
    const after = entryOf(current.path)
    if (before && !after && !current.missing) {
      current.missing = true
      syncActions()
      resetView()
      els.loading.hidden = true
      showCannot({ code: 'missing' })
    } else if (after && (after.missing === true) !== current.missing) {
      void select(current.path)
    } else if (after && !current.missing && (after.mtime !== current.mtime || after.size !== current.size)) {
      void select(current.path, { keepScroll: true })
    }
  } finally {
    refreshing = false
  }
}

// 选中的那一行：标出来、滚到看得见、能拿焦点（上下键从这儿开始走）
function markActive(path, scroll = true) {
  for (const row of els.files.querySelectorAll('li')) {
    const on = row.dataset.path === path
    row.classList.toggle('active', on)
    row.tabIndex = on ? 0 : -1
    if (on && scroll) row.scrollIntoView({ block: 'nearest' })
  }
}

// 路径里的文件名（两种斜杠都认）
function nameOf(path) {
  const text = String(path ?? '')
  const at = Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\'))
  return at >= 0 ? text.slice(at + 1) : text
}

// 上条的文件名：太长就换行显示全名；鼠标停上去也给全的
function setName(text) {
  els.name.textContent = text
  els.name.title = text
}

// 右上角三个钮（用电脑上的程序打开 / 在文件夹里显示 / 另存为）：没选中、或者文件已移动或删除，就灰掉；
// 能运行的程序和脚本不给「打开」（钮都不显示）
function syncActions() {
  const off = !current.path || current.missing
  for (const button of els.actions) button.disabled = off
  els.open.hidden = isExecutable(current.path)
}

// 画布底下冒一句，几秒后自己收
function toast(text) {
  els.toast.textContent = text
  els.toast.hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { els.toast.hidden = true }, 3500)
}

// 打开、在文件夹里显示、另存为没成：文件没了说一声，系统打不开也说一声（原来点了什么都不发生）
async function tellIfFailed(promise) {
  const back = await promise
  if (back?.code === 'missing') toast(t('preview.openGone'))
  else if (back?.code === 'failed' || back?.code === 'unsupported') toast(t('preview.openFailed'))
  return back
}

async function openWithSystem() {
  await tellIfFailed(window.preview.open(current.path))
}

// 看不了的那一块（标题条留着文件名）
function showCannot({ code, info = {} }) {
  setName(nameOf(current.path))
  els.note.textContent = ''
  els.content.append(cannotBox({ name: nameOf(current.path), kind: current.kind, code, info, onOpen: () => { void openWithSystem() } }))
}

// ───────── 缩放

// 哪些看法能缩放：分页文档、Excel、图片（文本和网页不缩放）
function zoomable() {
  return view === 'pages' || view === 'images' || view === 'image'
}

// 一张图 100%（真实大小）时占多宽：dataset.w 是字号标准档时的 CSS 像素，
// 页面 zoom 放大了 pageScale 倍，这里除回去，图在屏幕上的大小不跟字号
function trueWidth(img) {
  return (Number(img.dataset.w) || 0) / pageScale
}

// 这一份最宽的一张图有多宽（CSS 像素，100% = 真实大小）：适应宽度拿它算
function naturalWidth() {
  let width = 0
  for (const img of els.content.querySelectorAll('.zoomable')) {
    const one = trueWidth(img)
    if (one > width) width = one
  }
  return width
}

// 这一种看法的适应宽度：上限和要减掉的内边距
// （图片和 Excel 适应宽度最多 100%；Excel 的图外面还有 12 的白边）
function fitLimit() {
  if (view === 'pages') return { max: 400, padding: FIT_PADDING }
  if (view === 'images') return { max: 100, padding: FIT_PADDING_SHEET }
  return { max: 100, padding: FIT_PADDING }
}

// 现在放大到百分之几
function percentNow() {
  if (!zoomable()) return 100
  if (zoom.mode === 'fit') return fitPercent(naturalWidth(), els.canvas.clientWidth, fitLimit())
  return zoom.value
}

// 把缩放落到每一张图上，并更新底条上的字
function applyZoom() {
  const percent = percentNow()
  const scale = percent / 100
  for (const img of els.content.querySelectorAll('.zoomable')) {
    const width = trueWidth(img) * scale
    img.style.width = width > 0 ? `${Math.round(width)}px` : ''
    // 还没渲好的那一页（占位的空白卡，不是图）：高也得跟着缩放，跟真页一样大，页面不会一跳一跳
    if (img.tagName !== 'IMG') {
      const height = ((Number(img.dataset.h) || 0) / pageScale) * scale
      img.style.height = height > 0 ? `${Math.round(height)}px` : ''
    }
  }
  els.zoomValue.textContent = t('preview.zoomValue', { n: Math.round(percent) })
  // 适应宽度：这一颗按钮在适应宽度时是选中的样子（跟底条的工作表标签一样）
  els.zoomFit.classList.toggle('active', zoom.mode === 'fit')
  // 到头了按钮就灰掉
  els.zoomOut.disabled = zoomStep(percent, -1, ZOOM_STEPS) === null
  els.zoomIn.disabled = zoomStep(percent, 1, ZOOM_STEPS) === null
}

// 换一档缩放：画布中间那一点不动（缩放前后按比例挪滚动位置）
function changeZoom(next) {
  if (!zoomable()) return
  const oldTop = els.canvas.scrollTop
  const oldHeight = els.canvas.scrollHeight
  const viewport = els.canvas.clientHeight
  const oldLeft = els.canvas.scrollLeft
  const oldWidth = els.canvas.scrollWidth
  const viewWidth = els.canvas.clientWidth
  zoom = next
  applyZoom()
  const newHeight = els.canvas.scrollHeight
  els.canvas.scrollTop = scrollTopAfterZoom(oldTop, oldHeight, newHeight, viewport)
  // 横向也是中间那一点不动（横向没有「顶」这一说，所以不贴边）
  const newWidth = els.canvas.scrollWidth
  els.canvas.scrollLeft = scrollTopAfterZoom(oldLeft, oldWidth, newWidth, viewWidth, { keepEdge: false })
  refreshHighDpi()
}

// 放大一档 / 缩小一档
function zoomBy(dir) {
  const step = zoomStep(percentNow(), dir, ZOOM_STEPS)
  if (step === null) return
  changeZoom({ mode: 'step', value: step })
}

// 回到适应宽度
function zoomFit() {
  changeZoom({ mode: 'fit', value: 100 })
}

// Excel 的表一进来：适应宽度缩到看不清（宽表）就按 100% 看、横着滚
function sheetZoom() {
  zoom = sheetStartZoom(fitPercent(naturalWidth(), els.canvas.clientWidth, fitLimit()))
}

// ───────── 分页文档（一页一张图）

// 一张图（分页文档的一页、Excel 的一段）：白底卡片，图片在里面
function imageCard(one, className) {
  const card = document.createElement('div')
  card.className = className
  if (one.page) card.dataset.page = String(one.page)
  const img = document.createElement('img')
  img.className = 'zoomable'
  img.dataset.w = String(one.cssWidth || 0)
  img.dataset.h = String(one.cssHeight || 0)
  img.alt = ''
  img.src = one.url
  card.append(img)
  return card
}

// 看得见的是哪几页
function visiblePages() {
  const box = els.canvas.getBoundingClientRect()
  const out = []
  for (const card of els.content.querySelectorAll('.page-card')) {
    const rect = card.getBoundingClientRect()
    if (rect.bottom > box.top && rect.top < box.bottom) out.push(Number(card.dataset.page))
  }
  return out.sort((a, b) => a - b)
}

// 屏幕上真正需要的 dpi 超过 200：看得见的那几页按 300 dpi 重渲（套件有缓存）
function refreshHighDpi() {
  if (view !== 'pages') return
  // devicePixelRatio 里含着页面 zoom（字号档位）；图不跟字号，按屏幕本身的倍率算
  if (!needsHighDpi(percentNow(), window.devicePixelRatio / pageScale)) return
  clearTimeout(highDpiTimer)
  highDpiTimer = setTimeout(async () => {
    // 只重渲已经有图的页：还在加载、没加载出来的那几页交给往后接的那一路
    const want = visiblePages().filter((one) => pageImages.has(one) && (pageImages.get(one).dpi || 0) < 300)
    if (want.length === 0) return
    const mine = token
    const back = await window.preview.pages(current.path, want, 300)
    if (mine !== token || !back || back.ok !== true) return
    for (const one of back.images || []) {
      // 换一张更清楚的图，但显示的大小不变（宽高还是 200 dpi 那一份的）
      const old = pageImages.get(one.page)
      pageImages.set(one.page, { url: one.url, dpi: 300, w: old?.w || one.cssWidth, h: old?.h || one.cssHeight })
      const card = els.content.querySelector(`.page-card[data-page="${one.page}"]`)
      if (!card) continue
      card.querySelector('img').src = one.url
    }
    applyZoom()
  }, 250)
}

// 一句小字（「这里只显示前 N 页 / 行」）
function moreNote(text, hidden = false) {
  const more = document.createElement('p')
  more.className = 'more'
  more.textContent = text
  more.hidden = hidden
  return more
}

// 还没渲好的那一页：先摆一张跟第 1 页一样大的白卡，中间一个转圈和「第 N 页正在加载」；
// 渲好了换成图（putPage），渲不出来写一句、给「重试」（pageFailed）
function placeholderCard(page, size) {
  const card = document.createElement('div')
  card.className = 'page-card waiting'
  card.dataset.page = String(page)
  const box = document.createElement('div')
  box.className = 'zoomable page-wait'
  box.dataset.w = String(size.w || 0)
  box.dataset.h = String(size.h || 0)
  const spin = document.createElement('span')
  spin.className = 'spinner'
  const words = document.createElement('span')
  words.className = 'wait-text'
  words.textContent = t('preview.pageLoading', { n: page })
  box.append(spin, words)
  card.append(box)
  return card
}

// 一页渲好了：换掉它的占位卡（没有占位卡就不管：换了一份、或者已经有图了）
function putPage(one) {
  if (pageImages.has(one.page)) return
  const slot = els.content.querySelector(`.page-card.waiting[data-page="${one.page}"]`)
  if (!slot) return
  pageImages.set(one.page, { url: one.url, w: one.cssWidth, h: one.cssHeight, dpi: one.dpi || 200 })
  slot.replaceWith(imageCard(one, 'page-card'))
}

// 一页没渲出来：占位卡里写「第 N 页没加载出来」，给个「重试」只再要这一页
function pageFailed(page) {
  const slot = els.content.querySelector(`.page-card.waiting[data-page="${page}"] .page-wait`)
  if (!slot) return
  slot.classList.add('failed')
  const words = document.createElement('span')
  words.className = 'wait-text'
  words.textContent = t('preview.pageFailed', { n: page })
  const retry = document.createElement('button')
  retry.type = 'button'
  retry.className = 'wait-retry'
  retry.textContent = t('preview.pageRetry')
  const mine = token
  retry.addEventListener('click', async () => {
    slot.classList.remove('failed')
    const spin = document.createElement('span')
    spin.className = 'spinner'
    const again = document.createElement('span')
    again.className = 'wait-text'
    again.textContent = t('preview.pageLoading', { n: page })
    slot.replaceChildren(spin, again)
    const back = await window.preview.pages(current.path, [page], 200)
    if (mine !== token) return
    if (back?.ok === true && back.images?.length) { for (const one of back.images) putPage(one); applyZoom() } else pageFailed(page)
  })
  slot.replaceChildren(words, retry)
}

// 分页文档：第 1 页马上显示；后面的页先摆好占位卡（带加载动画），一页一页往后要，渲好一页换一页
function renderPages(back) {
  view = 'pages'
  const total = Number(back.pages) || 0
  els.note.textContent = headNote(back.kind, { pages: total })
  els.pages.textContent = t('preview.pages', { n: total })
  els.foot.hidden = false
  els.zoom.hidden = false
  for (const one of back.images || []) {
    pageImages.set(one.page, { url: one.url, w: one.cssWidth, h: one.cssHeight, dpi: one.dpi || 200 })
    els.content.append(imageCard(one, 'page-card'))
  }
  // 后面的页：先照第 1 页的大小摆好占位卡（页数一眼看得出来，加载出来也不跳）
  const first = (back.images || [])[0] || {}
  const size = { w: first.cssWidth || 0, h: first.cssHeight || 0 }
  const batches = pageBatches(total).slice(1)
  for (const page of batches.flat()) els.content.append(placeholderCard(page, size))
  // 超过 30 页：最后一页下面写一句（后面的页看不了）
  els.content.append(moreNote(t('preview.morePages', { n: MAX_PAGES }), total <= MAX_PAGES))
  applyZoom()
  // 第 1 页已经要过了，剩下的一页一页往后要：渲好一页换一页，渲不出来的那一页给个重试，后面的照常
  void pager.start(current.path, batches, (images) => {
    for (const one of images) putPage(one)
    applyZoom()
  }, (batch) => { for (const page of batch) pageFailed(page) })
}

// ───────── Excel

// 底条左边的工作表标签
function sheetTabs(names, active, onPick) {
  els.sheets.textContent = ''
  for (const name of names) {
    const tab = document.createElement('button')
    tab.className = name === active ? 'tab active' : 'tab'
    tab.type = 'button'
    tab.textContent = name
    tab.addEventListener('click', () => onPick(name))
    els.sheets.append(tab)
  }
}

// 小表（整本一次渲）：一张表一张表看，底条左边列工作表名。
// 点标签会重画：先把上一次的标签和图清掉，不然标签会越点越多；一进来默认选第一张表
function renderImages(back, first = true) {
  view = 'images'
  const images = back.images || []
  const names = []
  for (const one of images) {
    if (one.sheet && !names.includes(one.sheet)) names.push(one.sheet)
  }
  els.sheets.textContent = ''
  els.content.textContent = ''
  if (sheet === '' && names.length > 0) sheet = names[0]
  els.note.textContent = headNote(back.kind, { sheets: names.length })
  if (names.length > 0) sheetTabs(names, sheet, (name) => { sheet = name; renderImages(back, false) })
  els.foot.hidden = false
  els.zoom.hidden = false
  const shown = sheet === '' ? images : images.filter((one) => one.sheet === sheet)
  for (const one of shown) els.content.append(imageCard(one, 'sheet-card'))
  if (first) sheetZoom()
  applyZoom()
}

// 大表（一段一段渲）：主进程先渲了第一张表的第一段，剩下的段、别的表点到了再要
function renderSheets(back) {
  view = 'images'
  sheetState = {
    list: (back.sheets || []).map((one, at) => ({ ...one, images: at === 0 ? [...(back.images || [])] : [], next: at === 0 ? 1 : 0 })),
    at: 0,
  }
  els.note.textContent = headNote(back.kind, { sheets: sheetState.list.length })
  els.foot.hidden = false
  els.zoom.hidden = false
  showSheet(0, true)
}

function showSheet(at, first = false) {
  sheetPager.stop()
  sheetState.at = at
  const one = sheetState.list[at]
  sheetTabs(sheetState.list.map((item) => item.name), one.name, (name) => {
    const index = sheetState.list.findIndex((item) => item.name === name)
    if (index >= 0 && index !== sheetState.at) showSheet(index)
  })
  els.content.textContent = ''
  for (const image of one.images) els.content.append(imageCard(image, 'sheet-card'))
  // 只渲到第 2000 行：最后一张图下面写一句
  const more = moreNote(t('preview.sheetMore', { n: MAX_SHEET_ROWS }), one.rows <= MAX_SHEET_ROWS)
  els.content.append(more)
  if (first) sheetZoom()
  applyZoom()
  const path = current.path
  const rest = one.ranges.slice(one.next).map((range) => ({ sheet: one.name, range }))
  // 这张表一段都还没有：画布上先写「正在打开…」
  els.loading.hidden = one.images.length > 0 || rest.length === 0
  void sheetPager.start(path, rest, (images) => {
    one.images.push(...images)
    one.next += 1
    if (sheetState?.list[sheetState.at] !== one) return
    els.loading.hidden = true
    const empty = one.next === 1
    for (const image of images) els.content.insertBefore(imageCard(image, 'sheet-card'), more)
    if (empty) sheetZoom()
    applyZoom()
  })
}

// ───────── 换一份看

// 换一份看之前把上一份的摆设收掉（底条、缩放、表标签、还挂着的批次）
function resetView() {
  els.content.textContent = ''
  els.sheets.textContent = ''
  els.pages.textContent = ''
  els.foot.hidden = true
  els.zoom.hidden = true
  view = ''
  zoom = { mode: 'fit', value: 100 }
  pageImages = new Map()
  pager.stop()
  sheetPager.stop()
  sheetState = null
  clearTimeout(highDpiTimer)
}

function render(back) {
  resetView()
  if (!back || back.ok !== true) {
    // 列出来以后原文件才不在的：跟左栏标了「文件已移动或删除」的一样说，三个钮也灰掉
    if (back?.code === 'missing') {
      current.missing = true
      syncActions()
    }
    showCannot({ code: back?.code || 'failed', info: back || {} })
    return
  }
  setName(back.name || nameOf(current.path))
  els.note.textContent = headNote(back.kind, {})
  const shown = back.view
  if (shown === 'image') {
    const img = document.createElement('img')
    img.className = 'pic zoomable'
    img.alt = ''
    img.src = back.url
    // 图多大要等它自己加载完才知道（SVG 没写大小的按画布宽）
    img.addEventListener('load', () => {
      img.dataset.w = String(img.naturalWidth || Math.max(0, els.canvas.clientWidth - FIT_PADDING) * pageScale)
      img.dataset.h = String(img.naturalHeight || 0)
      applyZoom()
    })
    els.content.append(img)
    view = 'image'
    els.zoom.hidden = false
    els.foot.hidden = false
  } else if (shown === 'pdf') {
    const frame = document.createElement('iframe')
    frame.className = 'pdf'
    frame.src = `${back.url}#toolbar=0&navpanes=0&view=FitH`
    els.content.append(frame)
    els.note.textContent = headNote(back.kind, { pages: back.pages })
    if (Number(back.pages) > 0) {
      els.pages.textContent = t('preview.pages', { n: back.pages })
      els.foot.hidden = false
    }
  } else if (shown === 'text') {
    els.content.append(plainText(back.text || ''))
  } else if (shown === 'markdown') {
    els.content.append(markdownDoc(back.text || '', mdBridge, els.canvas))
  } else if (shown === 'csv') {
    els.content.append(csvTable(back.text || '', { partial: back.partial === true }))
  } else if (shown === 'web') {
    els.content.append(webView(back.srcdoc || '', { onOpen: () => { void openWithSystem() } }))
  } else if (shown === 'pages') {
    renderPages(back)
  } else if (shown === 'images') {
    renderImages(back)
  } else if (shown === 'sheets') {
    renderSheets(back)
  }
  if (zoomable()) applyZoom()
}

// 换一份看：一点下去标题条就换成新文件名、写「正在打开…」（Excel 要渲一会，多说一句），
// 不等主进程回来（原来标题条还是上一份，按钮却已经指着新的这份）
async function select(path, { keepScroll = false } = {}) {
  const entry = entryOf(path)
  current = { path, kind: kindOf(path), missing: entry?.missing === true, mtime: entry?.mtime || 0, size: entry?.size || 0 }
  sheet = ''
  token += 1
  finder.reset()
  // 上一份还在要的后几页不要了（不然新那份要等它回来、或者被它的页插进来）
  pager.stop()
  sheetPager.stop()
  markActive(path)
  syncActions()
  setName(nameOf(path))
  // 文件已移动或删除：不去读，直接说看不了
  if (current.missing) {
    els.loading.hidden = true
    resetView()
    showCannot({ code: 'missing' })
    return
  }
  const scrollTop = keepScroll ? els.canvas.scrollTop : 0
  els.note.textContent = current.kind === 'excel' ? t('preview.loadingSlow') : t('preview.loading')
  els.loading.hidden = false
  if (!keepScroll) els.content.textContent = ''
  const mine = token
  const back = await window.preview.show(path)
  // 回来的路上又点了一份：这份不要了（慢的那份不能盖掉快的那份）
  if (mine !== token) return
  els.loading.hidden = true
  render(back)
  if (keepScroll) els.canvas.scrollTop = scrollTop
}

async function init() {
  syncActions()
  await refreshList({ force: true })
  const wanted = new URLSearchParams(location.search).get('path')
  if (wanted) await select(wanted)
}

init()
