// 预览窗：桌伴里看成品和用户拖进来的材料，只读。
// 760×580（字号标准档；别的档按档位放大缩小）、frame: false、能最大化、preload、contextIsolation、sandbox；只开一个，已开就 show + focus。
// 主进程只认任务文件夹根上的文件、received 里的文件（真实路径也得在任务文件夹里，见 ./real.mjs），
// 加上对话记录里记的用户原文件（副本被清掉的哪几份），别的路径一律拒绝；也只认预览窗自己发来的消息。
// Word / PPT / Excel 的转换交给常驻 dsh 里的 Office 套件（app/dsh/index.mjs 的 previewFile），
// 错误码见 app/dsh/preview.mjs，原文只进日志。CSV、txt、md、网页自己读（./read.mjs：认编码，异步读）。
// md 照 Markdown 排（页面用任务窗那份 markdownEl）：里面的链接交这里用系统浏览器开（只认 http(s)），
// 本地图片核过任务文件夹才给地址；网页里的本地图片照同一套规矩核过，读出来内联（./read.mjs 的 inlineWebImages）。
// 页面自己不跳转、不开新窗。能运行的程序和脚本不给打开。
// 字号跟着设置里的档位走（同任务窗、设置窗：页面 zoom，存取在 app/main/display.mjs）。
// 主进程这边不做同步的文件系统调用（左栏开着时隔几秒就刷一次）。
// 0.5（12-08 定稿 ⑪）：伙伴的对话里点成品卡、点侧栏资料里的文件，不另开窗，而是在任务窗侧栏那个位置看：
// 同一张页面、同一套消息，装在一块 WebContentsView 上（embedPreview），任务窗那头摆位置（app/task/side-preview.mjs）。

import { BrowserWindow, WebContentsView, dialog, ipcMain, screen, shell } from 'electron'
import { appendFileSync } from 'node:fs'
import { access, copyFile, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { previewFile } from '../dsh/index.mjs'
import { iconPath } from '../assets/icon.mjs'
import { stack } from '../main/stack.mjs'
import { taskbarIcon } from '../main/app-id.mjs'
import { applyZoomFactor, currentDisplay, onDisplay } from '../main/display.mjs'
import { zoomWindowSize } from '../main/zoom.mjs'
import { dataPaths, ensureDataDir } from '../paths.mjs'
import { t } from '../copy/copy.mjs'
import { httpUrl, imageKind } from '../task/markdown.mjs'
import { originalsOfAsync, reachable } from './list.mjs'
import {
  allowedPath, cssSize, extOf, isExecutable, kindOf, MAX_PAGES, mdImagePath, pickViewable, SHEET_FIRST_ROWS,
  sheetRanges, srcdocFor, taskFolderOf, textView,
} from './model.mjs'
import { createTempDirs, inlineWebImages, pdfPageCount, readTextFile } from './read.mjs'
import { allowedReal, listViewable, mdImageReal } from './real.mjs'
import { xlsxSheets } from './xlsx.mjs'

const dir = dirname(fileURLToPath(import.meta.url))
// 分页文档：先要第 1 页（马上能看），往后一批 19 页；最多 30 页
const PAGE_DPI = 200
const PAGE_DPI_HI = 300
// 窗口尺寸（字号标准档时的内容区）：别的档按档位放大缩小，不超过所在屏的工作区
const BASE_SIZE = { width: 760, height: 580 }
const MIN_SIZE = { width: 560, height: 420 }
// Excel 大表按行渲时，页面传来的那一段：A1:F195 这种
const RANGE = /^[A-Z]{1,3}[1-9]\d{0,6}:[A-Z]{1,3}[1-9]\d{0,6}$/

let win = null
// 嵌在任务窗侧栏里的那一份（没有是 null）、它点 × 时叫谁
let view = null
let viewClose = null
let bound = false
// 现在看的是哪个任务文件夹、哪个文件
let current = { taskFolder: '', path: '' }
// 设置里的字号档位（页面 zoom 跟着它）
let fontScale = 1
// 这个窗口渲出来的临时图：换一份看、关窗时删
const temps = createTempDirs()

// 预览窗的日志：界面上不写错的原文，只写进这里
function log(event, data = {}) {
  ensureDataDir()
  try { appendFileSync(dataPaths().taskLog, `${JSON.stringify({ t: Date.now(), event, ...data })}\n`) } catch { /* 日志坏了不能误事 */ }
}

function windowOptions(scale) {
  const area = screen.getPrimaryDisplay().workArea
  const size = zoomWindowSize({ ...BASE_SIZE, scale, workArea: area })
  const min = zoomWindowSize({ ...MIN_SIZE, scale, workArea: area })
  return {
    width: size.width,
    height: size.height,
    minWidth: min.width,
    minHeight: min.height,
    useContentSize: true,
    center: true,
    // 不要系统标题栏：页面顶上那一条自己画（照设置窗的做法）；双击那一条最大化 / 还原
    frame: false,
    show: false,
    resizable: true,
    maximizable: true,
    autoHideMenuBar: true,
    backgroundColor: '#f5f1e8',
    title: t('preview.title'),
    icon: iconPath,
    webPreferences: {
      preload: join(dir, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // 渲图失败时还有一条退路：PDF 用 Electron 自带的查看器（所以插件得开着）
      plugins: true,
    },
  }
}

// 本机文件的地址：页面只认这一种
function fileUrl(path) {
  return pathToFileURL(path).href
}

// 左栏的两组：成品（任务文件夹根上，按时间倒序）和材料（received 里的，副本清掉了的指回用户原文件，原文件在不在异步查）。
// 真实路径落在任务文件夹外面的（received 是指到别处的链接）不列：列了也看不了、打不开（./real.mjs 的 listViewable）
function listFiles() {
  return listViewable(current.taskFolder)
}

// 指回的原文件（在任务文件夹外面）读之前先异步看一眼在不在：在掉线的网络盘上时同步读会把整个程序卡 40 多秒
async function gone(path) {
  return !allowedPath(current.taskFolder, path) && !(await reachable(path))
}

// 路径放不放行：任务文件夹根上的、received 里的（真实路径也得在任务文件夹里），加上材料指回的用户原文件。
// 名单由主进程从对话记录里算（originalsOfAsync），页面传来的路径照样得一条一条对上
async function allowed(path) {
  return allowedReal(current.taskFolder, path, await originalsOfAsync(current.taskFolder))
}

// 在不在（任务文件夹里的文件被删了、原文件被挪走了）
async function exists(path) {
  return access(path).then(() => true, () => false)
}

// 渲出来的那些图（改成页面能用的样子）：
// cssWidth / cssHeight 是 100%（真实大小）时占的 CSS 像素
function imagesOf(images, dpi) {
  temps.track(images)
  return (images || []).map((one) => {
    const size = cssSize(one.width, one.height, dpi)
    return {
      url: fileUrl(one.file),
      width: Number(one.width) || 0,
      height: Number(one.height) || 0,
      cssWidth: size.width,
      cssHeight: size.height,
      page: Number(one.page) || 0,
      dpi: Number(dpi) || 0,
      sheet: typeof one.sheet === 'string' ? one.sheet : '',
    }
  })
}

// 套件那边没成：日志里留原文，回一个码
function failed(event, path, back) {
  log(event, { path, code: back?.code || 'failed', detail: back?.detail || '' })
  return { ok: false, code: back?.code || 'failed' }
}

// Word / PPT：转成 PDF 再看
async function toPdf(path, kind) {
  const back = await previewFile({ path, kind: 'pdf' })
  if (back?.ok !== true) return failed('preview-failed', path, back)
  return { ok: true, kind, view: 'pdf', url: fileUrl(back.path), pages: Number(back.pages) || 0 }
}

// Excel：渲成图片（跟分页文档一样按 200 dpi，倍率高的屏幕上不虚）。
// 读得出表名和数据区（.xlsx，./xlsx.mjs）、又有超过一屏的大表：按行一段一段渲，先渲第一张表的第一段（第一眼快），
// 后面的段、别的表由页面往后要（preview:sheet）。原来整本一次渲：3000 行等 15 秒，5000 行超上限直接失败。
// 都是小表、或者读不出来（.xls、坏的）：整本一次渲，几张表的标签一次都有；太大回 too-large（界面说「表太大」）
async function toSheets(path) {
  const sheets = (await xlsxSheets(path))?.filter((one) => !one.hidden) || []
  if (sheets.some((one) => one.rows > SHEET_FIRST_ROWS)) {
    const list = sheets.map((one) => ({ name: one.name, rows: one.rows, ranges: sheetRanges(one.cols, one.rows) }))
    const first = await sheetImages(path, list[0].name, list[0].ranges[0])
    if (!first.ok) return first
    return { ok: true, kind: 'excel', view: 'sheets', sheets: list, images: first.images }
  }
  const back = await previewFile({ path, kind: 'images', dpi: PAGE_DPI })
  if (back?.ok !== true) return failed('preview-failed', path, back)
  return { ok: true, kind: 'excel', view: 'images', images: imagesOf(back.images, back.dpi || PAGE_DPI) }
}

// Excel 大表的一段：哪张表、哪几行（A1:F195）
async function sheetImages(path, sheet, range) {
  const back = await previewFile({ path, kind: 'images', sheet, range, dpi: PAGE_DPI })
  if (back?.ok !== true) return failed('preview-sheet-failed', path, back)
  return { ok: true, images: imagesOf(back.images, back.dpi || PAGE_DPI) }
}

// 页面往后要大表的下一段
async function moreSheet(path, sheet, range) {
  if (!(await allowed(path)) || kindOf(path) !== 'excel' || typeof sheet !== 'string' || sheet === '' || !RANGE.test(range)) {
    return { ok: false, code: 'unsupported' }
  }
  return sheetImages(path, sheet, range)
}

// 分页文档（Word / PPT / PDF）：一页一张图，页数从回包里拿
// 只先要第 1 页（第一眼要快），剩下的页由页面往后要；套件对某种格式渲不出来时返回 null，
// 调用方退回 PDF 查看器（太大的回 too-large，不再退）
async function toPages(path, kind) {
  const first = await previewFile({ path, kind: 'images', pages: [1], dpi: PAGE_DPI })
  if (first?.ok !== true) {
    const out = failed('preview-pages-failed', path, first)
    return out.code === 'too-large' ? out : null
  }
  const total = Number(first.pages) || 0
  return { ok: true, kind, view: 'pages', pages: total, images: imagesOf(first.images, first.dpi || PAGE_DPI) }
}

// 再要几页（页面往后接的时候，或者放大到 150% 以上重渲看得见的那几页）
async function morePages(path, pages, dpi) {
  if (!(await allowed(path))) {
    log('preview-denied', { path })
    return { ok: false, code: 'unsupported' }
  }
  const list = (Array.isArray(pages) ? pages : [])
    .map((one) => Number(one))
    .filter((one) => Number.isInteger(one) && one > 0 && one <= MAX_PAGES)
  if (list.length === 0) return { ok: false, code: 'unsupported' }
  const want = Number(dpi) >= PAGE_DPI_HI ? PAGE_DPI_HI : PAGE_DPI
  const back = await previewFile({ path, kind: 'images', pages: list, dpi: want })
  if (back?.ok !== true) return failed('preview-pages-failed', path, back)
  return { ok: true, images: imagesOf(back.images, back.dpi || want) }
}

// 这份文件在这里怎么显示。看不了的也回文件名和看不了的原因（太大带大小和上限、格式带扩展名、空文件、程序……）。
// 任务文件夹里的、已经不在了的（删掉了）先说「不在了」、钮灰掉：原来先过 allowed，真实路径对不上就当「看不了」（12-10 r5、r6）
async function showFile(path) {
  const name = basename(path)
  if (allowedPath(current.taskFolder, path) && !(await exists(path))) return { ok: false, code: 'missing', name }
  if (!(await allowed(path))) {
    log('preview-denied', { path })
    return { ok: false, code: 'unsupported', name }
  }
  if (await gone(path)) return { ok: false, code: 'missing', name }
  // 上一份渲出来的图用不上了
  void temps.clear()
  current.path = path
  const kind = kindOf(path)
  let info
  try { info = await stat(path) } catch { return { ok: false, code: 'missing', name } }
  if (info.size === 0) return { ok: false, code: 'empty', kind, name }
  if (kind === 'program') return { ok: false, code: 'program', kind, name }
  if (kind === 'heic') return { ok: false, code: 'heic', kind, name }
  const back = await viewOf(path, kind, name)
  return { kind, name, ...back }
}

async function viewOf(path, kind, name) {
  if (kind === 'image') return { ok: true, view: 'image', url: fileUrl(path) }
  if (kind === 'pdf') {
    // 一页一张图；渲不出来就退回 PDF 查看器
    const paged = await toPages(path, kind)
    if (paged) return paged
    return { ok: true, view: 'pdf', url: fileUrl(path), pages: await pdfPageCount(path) }
  }
  if (kind === 'web' || kind === 'text' || kind === 'csv') {
    const read = await readTextFile(path, kind)
    if (!read.ok) return read
    if (kind === 'web') return { ok: true, view: 'web', srcdoc: srcdocFor(await inlineWebImages(current.taskFolder, path, read.text)) }
    if (kind === 'csv') return { ok: true, view: 'csv', text: read.text, partial: read.partial }
    // .md 照 Markdown 排，.txt 原样摆；md 太长也原样摆（model.mjs 的 textView）
    return { ok: true, view: textView(name, read.text), text: read.text }
  }
  if (kind === 'word' || kind === 'ppt') {
    // 一页一张图；渲不出来就退回转 PDF 再看
    const paged = await toPages(path, kind)
    if (paged) return paged
    return toPdf(path, kind)
  }
  if (kind === 'excel') return toSheets(path)
  return { ok: false, code: 'format', ext: extOf(name) }
}

// md 里的本地图片：这份 md 得放行，图片路径照 mdImagePath 算（任务文件夹里任意深度的图片，
// . 开头的文件夹不算），真实路径也得在任务文件夹里（子文件夹换成指到别处的链接也不行），才给页面一个 file: 地址；
// 别的一律不给（页面摆说明文字）。网上的图页面那边不加载（bridge.remoteImages: false）
async function mdImage(doc, url) {
  if (imageKind(url) !== 'local' || !(await allowed(doc))) return { ok: false }
  const target = mdImagePath(current.taskFolder, doc, url)
  if (target === '') return { ok: false }
  const real = await mdImageReal(current.taskFolder, target)
  if (real === '') return { ok: false }
  return { ok: true, src: fileUrl(real), path: real }
}

// md 里的链接：页面已挑过一遍，这里再核一遍（new URL 解析得动、协议是 http(s)、不带空白和控制字符），
// 用系统浏览器开规范化后的地址（跟任务窗 task:link 一样，用同一个 httpUrl）
function openLink(url) {
  const href = httpUrl(url)
  if (!href) return
  void shell.openExternal(href)
}

// 消息是不是预览窗自己发的
const fromWin = (event) => Boolean(win) && !win.isDestroyed() && event?.sender === win.webContents
const fromView = (event) => Boolean(view) && !view.webContents.isDestroyed() && event?.sender === view.webContents
function mine(event) {
  return fromWin(event) || fromView(event)
}

// 消息是从哪一份来的：查找要在那一份里找（单开的窗，或者嵌在侧栏里的那一份）
const contentsOf = (event) => event?.sender || win?.webContents

// 用电脑上的程序打开这份文件。能运行的程序和脚本一律不开（模型能往任务文件夹里写任何文件，
// 被人在材料里埋了话时就可能写出一个 .cmd 再让用户去点）；文件没了、系统没打开都回个码，页面说一声
async function openWithSystem(path) {
  if (isExecutable(path)) {
    log('preview-open-denied', { path })
    return { ok: false, code: 'program' }
  }
  if (!(await allowed(path))) return { ok: false, code: 'unsupported' }
  if ((await gone(path)) || !(await exists(path))) return { ok: false, code: 'missing' }
  const error = await shell.openPath(path)
  if (error) {
    log('preview-open-failed', { path, error })
    return { ok: false, code: 'failed' }
  }
  return { ok: true }
}

// 在文件夹里显示：选中当前这一份（路径照样要过 allowed；能运行的程序也可以，只是选中它）
async function revealWithSystem(path) {
  if (!(await allowed(path))) return { ok: false, code: 'unsupported' }
  if ((await gone(path)) || !(await exists(path))) return { ok: false, code: 'missing' }
  shell.showItemInFolder(path)
  return { ok: true }
}

// 另存为：系统另存为对话框，拷一份到用户选的地方（照 app/task/shell.mjs 的 saveAs）
async function saveAs(path) {
  if (!(await allowed(path))) return { ok: false, code: 'unsupported' }
  if ((await gone(path)) || !(await exists(path))) return { ok: false, code: 'missing' }
  try {
    const parent = win && !win.isDestroyed() ? win : undefined
    const done = await dialog.showSaveDialog(parent, { title: t('output.saveAs'), defaultPath: basename(path) })
    if (done?.canceled || !done?.filePath) return { ok: false }
    await copyFile(path, done.filePath)
    log('preview-save-as', { path })
    return { ok: true, path: done.filePath }
  } catch (error) {
    log('preview-save-as-failed', { error: error?.message || '' })
    return { ok: false, code: 'failed' }
  }
}

// Ctrl+F：交给 Chromium 自己的页内查找（会高亮、会滚过去）；找到几个由 found-in-page 回给页面
function find(contents, text, options) {
  if (!contents || contents.isDestroyed()) return
  const query = String(text ?? '')
  if (query === '') {
    contents.stopFindInPage('clearSelection')
    return
  }
  contents.findInPage(query, { forward: options?.forward !== false, findNext: options?.findNext === true })
}

// 字号档位变了：页面 zoom 跟着变，页面那边知道现在是几（分页的图、图片按它折回去，不跟字号）；
// 开着的窗按新旧档位的比例放大缩小（用户拖过的大小按比例留着），不超过所在屏的工作区，最小尺寸也跟着走
function applyFontScale(next) {
  const prev = fontScale
  fontScale = next
  if (view && !view.webContents.isDestroyed() && next !== prev) {
    applyZoomFactor(view.webContents, next)
    view.webContents.send('preview:scale', next)
  }
  if (!win || win.isDestroyed() || next === prev) return
  applyZoomFactor(win.webContents, next)
  win.webContents.send('preview:scale', next)
  if (win.isMaximized()) return
  const area = screen.getDisplayMatching(win.getBounds()).workArea
  const min = zoomWindowSize({ ...MIN_SIZE, scale: next, workArea: area })
  const box = win.getContentBounds()
  const size = zoomWindowSize({ width: box.width, height: box.height, scale: next / prev, workArea: area })
  const width = Math.max(size.width, min.width)
  const height = Math.max(size.height, min.height)
  // 先把最小尺寸放到不挡这一步，摆好再定新的（变小的时候旧的最小尺寸会把窗卡住）
  win.setMinimumSize(Math.min(min.width, box.width), Math.min(min.height, box.height))
  win.setContentBounds({
    x: Math.round(Math.min(Math.max(box.x, area.x), area.x + Math.max(0, area.width - width))),
    y: Math.round(Math.min(Math.max(box.y, area.y), area.y + Math.max(0, area.height - height))),
    width,
    height,
  })
  win.setMinimumSize(min.width, min.height)
}

// 页面传来的消息只认预览窗自己发的（别的窗、别的页面发来的一律当没收到）
function bind() {
  if (bound) return
  bound = true
  const denied = { ok: false, code: 'unsupported' }
  ipcMain.handle('preview:list', (event) => (mine(event) ? listFiles() : { done: [], material: [] }))
  ipcMain.handle('preview:show', (event, path) => (mine(event) ? showFile(String(path ?? '')) : denied))
  ipcMain.handle('preview:pages', (event, path, pages, dpi) => (mine(event) ? morePages(String(path ?? ''), pages, dpi) : denied))
  ipcMain.handle('preview:sheet', (event, path, sheet, range) => (mine(event) ? moreSheet(String(path ?? ''), sheet, String(range ?? '')) : denied))
  ipcMain.handle('preview:open', (event, path) => (mine(event) ? openWithSystem(String(path ?? '')) : { ok: false }))
  ipcMain.handle('preview:reveal', (event, path) => (mine(event) ? revealWithSystem(String(path ?? '')) : { ok: false }))
  ipcMain.handle('preview:save-as', (event, path) => (mine(event) ? saveAs(String(path ?? '')) : { ok: false }))
  ipcMain.handle('preview:image', (event, doc, url) => (mine(event) ? mdImage(String(doc ?? ''), String(url ?? '')) : { ok: false }))
  ipcMain.on('preview:link', (event, url) => { if (mine(event)) openLink(String(url ?? '')) })
  ipcMain.on('preview:find', (event, text, options) => { if (mine(event)) find(contentsOf(event), text, options) })
  ipcMain.on('preview:max', (event) => { if (fromWin(event)) { if (win.isMaximized()) win.unmaximize(); else win.maximize() } })
  // 关：单开的窗关窗；嵌在侧栏里的叫任务窗那头收掉（回到侧栏）
  ipcMain.on('preview:close', (event) => { if (fromWin(event)) win.close(); else if (fromView(event)) viewClose?.() })
  // 字号档位：设置里存的那份，改了（设置页、任务窗 Ctrl 加减）开着的预览窗立刻跟着变
  fontScale = currentDisplay().fontScale
  onDisplay(({ fontScale: next }) => applyFontScale(next))
}

// 打开预览窗看这份文件。任务文件夹：父目录叫 received 的，任务文件夹是它的上一层；否则就是父目录。
// folder 给了就用它（材料指回的原文件在任务文件夹外面，拿它的父目录去推会推错）
export function openPreview(path, folder = '') {
  const file = String(path ?? '')
  const task = folder !== '' ? String(folder) : taskFolderOf(file)
  if (task === '') {
    log('preview-denied', { path: file })
    return
  }
  bind()
  current = { taskFolder: task, path: file }
  if (win && !win.isDestroyed()) {
    // 窗已经开着：换一份看
    win.show()
    win.focus()
    win.webContents.send('preview:pick', file)
    return
  }
  win = new BrowserWindow(windowOptions(fontScale))
  // 字号跟着设置走（页面 zoom）；Ctrl 滚轮那路浏览器缩放关掉（页面自己的 Ctrl 滚轮是缩放图，不受影响）
  applyZoomFactor(win.webContents, fontScale)
  // 页面自己不跳转、不开新窗：md 里的链接点了走 preview:link，中键 / Shift 点、拖进来的文件也不会把预览页换掉
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  // 页内查找的结果：第几个、一共几个
  win.webContents.on('found-in-page', (_event, result) => {
    if (win && !win.isDestroyed()) win.webContents.send('preview:found', { active: result.activeMatchOrdinal, matches: result.matches, final: result.finalUpdate === true })
  })
  // 预览窗跟任务窗平级（app/main/stack.mjs，12-16 P0）：谁被点到谁在前，置顶跟着任务窗
  stack.addPeer(win)
  taskbarIcon(win)
  win.once('ready-to-show', () => win.show())
  // 关窗：这个窗口渲出来的临时图都删掉
  win.on('closed', () => { win = null; void temps.clear() })
  // scale：页面一起来就知道现在是几档（往后变了走 preview:scale）
  win.loadFile(join(dir, 'page.html'), { query: { path: file, scale: String(fontScale) } })
}

// 在任务窗侧栏那个位置看这份文件（0.5 伙伴的对话）：返回那块视图（任务窗那头贴上去、摆位置），不另开窗。
// 已经有一块了就换一份看。onClose：页面里点了 ×、按了 Esc（回到侧栏）
export function embedPreview(path, folder = '', onClose = () => {}) {
  const file = String(path ?? '')
  const task = folder !== '' ? String(folder) : taskFolderOf(file)
  if (task === '') {
    log('preview-denied', { path: file })
    return null
  }
  bind()
  current = { taskFolder: task, path: file }
  viewClose = onClose
  if (view && !view.webContents.isDestroyed()) {
    view.webContents.send('preview:pick', file)
    return view
  }
  view = new WebContentsView({ webPreferences: windowOptions(fontScale).webPreferences })
  // 透明底、视图本身不切圆角：左边贴着对话那一块，只有右边两个角是窗口的外角，圆角由页面自己画（page.css 的 body.embed）。
  // 原来视图四个角都切圆角、白底，左上左下两个角露出底下侧栏的白（12-10 截图）
  view.setBackgroundColor('#00000000')
  const page = view.webContents
  applyZoomFactor(page, fontScale)
  page.on('will-navigate', (event) => event.preventDefault())
  page.setWindowOpenHandler(() => ({ action: 'deny' }))
  page.on('found-in-page', (_event, result) => {
    if (!page.isDestroyed()) page.send('preview:found', { active: result.activeMatchOrdinal, matches: result.matches, final: result.finalUpdate === true })
  })
  // embed=1：页面不画自己的标题栏和左边那列文件（文件在侧栏「资料」里），× 挪到右上角
  page.loadFile(join(dir, 'page.html'), { query: { path: file, scale: String(fontScale), embed: '1' } })
  return view
}

// 侧栏里那一份收掉（任务窗那头先把视图摘下来再叫这个）。单开的窗没开着就顺手删渲出来的临时图
export function dropEmbeddedPreview() {
  const one = view
  view = null
  viewClose = null
  if (!one) return
  try { if (!one.webContents.isDestroyed()) one.webContents.close() } catch { /* 关不掉就算了 */ }
  if (!win || win.isDestroyed()) void temps.clear()
}

// 按文件夹打开预览窗：选中最新的一份成品；没有成品就选第一份材料。
// 从左栏那份清单里挑（listViewable：异步，指回的原文件在不在异步查，真实路径在外面的不算），
// 标了「文件已移动或删除」的不挑；一份都挑不到就跟文件夹里没东西一样：记一笔，不开窗。
// 原来用同步的 listFolder 挑：原文件在掉线的网络盘上时要卡主进程，还可能挑中 received 链接到别处的那份
export async function openPreviewFolder(folder) {
  const target = String(folder ?? '')
  if (target === '') return
  let pick = null
  try {
    pick = pickViewable(await listViewable(target))
  } catch (error) {
    log('preview-list-failed', { folder: target, error: error?.message || '' })
  }
  if (!pick) {
    log('preview-empty', { folder: target })
    return
  }
  // 挑中的可能是材料指回的原文件（在任务文件夹外面）：任务文件夹照传进来的这个
  openPreview(pick.path, target)
}
