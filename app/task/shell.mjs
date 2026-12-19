// 任务窗的 Electron 这头：无边框的透明窗，挂在小岛正下方（缝 0，贴着小条底边垂下来），点外面就收回；
// 几个通道：ready / view / act / drop / height / link / history-list / history-open；选文件对话框、打开产出、前台判断、
// 最近的文件夹（recent.json）、task.log、换模型的数据、对话记录。对话表在 ./run.mjs，一条对话的状态和流水线在 ./session.mjs，这里只做桥。
// 对话里的图另有两个：image 核路径给页面一个能用的地址，image-menu 弹图上的右键菜单。

import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, powerMonitor, screen, shell, systemPreferences } from 'electron'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { toolsRunTask } from '../abilities/deepseek-tools.mjs'
import { deviceIdentity, passHeaders } from '../models/sidepass-account.mjs'
import { internalNow } from '../main/internal.mjs'
import { openSettings } from '../settings/shell.mjs'
import { openPreview as openPreviewWindow, openPreviewFolder as openPreviewFolderWindow } from '../preview/shell.mjs'
import { listFolder, reachable } from '../preview/list.mjs'
import { hasFiles } from '../preview/model.mjs'
import { runTask } from '../dsh/index.mjs'
import { loadCatalog, usable } from '../models/catalog.mjs'
import { modelFiles } from '../models/files.mjs'
import { hasKeyOf } from '../models/resolve.mjs'
import { openKeyring } from '../models/system-crypto.mjs'
import { iconPath } from '../assets/icon.mjs'
import { clearWorkspace, copyMaterials, prepareBot, prepareTask } from '../workspace/index.mjs'
import { botsDir, ensureBotsHome, seedBootstrapAgain } from '../bots/index.mjs'
import { wireBots } from './bots-wire.mjs'
import { wireBrowserWindow } from './browser-window.mjs'
import { takeoverBotFlag } from '../dsh/browser-guard-plugin.mjs'
import { takeoverDir } from '../dsh/own-plugins.mjs'
import { appPaths, appRoot, dataPaths, ensureDataDir } from '../paths.mjs'
import { defaultScopes, loadFindScopes } from '../files/scopes.mjs'
import { createRunner } from './run.mjs'
import { pickModel as pickModelFor } from './pick-model.mjs'
import { probeDeepseek } from '../models/probe.mjs'
import { cardMenuTemplate } from './card-menu.mjs'
import { chartFileName, chartMenuTemplate } from './chart-menu.mjs'
import { keyQueue } from './queue.mjs'
import { createHistory } from './history.mjs'
import { groupByDay } from './history-view.mjs'
import { openablePath } from './chips.mjs'
import { imagePath, imageTarget } from './image-path.mjs'
import { imageAction } from './image-menu.mjs'
import { createDragIcons } from './drag-icon.mjs'
import { afterMenu, menuOpen, trackMenu } from '../main/menu-state.mjs'
import { applyOnTop } from '../pet/on-top.mjs'
import { stack } from '../main/stack.mjs'
import { RECALL_TOP_MS } from '../pet/recall.mjs'
import { createReloadGuard } from './reload-guard.mjs'
import { guardQuit } from './quit-guard.mjs'
import { inAppDialog } from '../confirm/shell.mjs'
import { createAnimSender } from './anim-send.mjs'
import { count } from '../usage/counts.mjs'
import { justWoke } from '../main/stall.mjs'
import { createCloseCycle } from './close.mjs'
import { createReadyGate } from './ready-gate.mjs'
import { createPicker } from './pick.mjs'
import { createToggler } from './toggle.mjs'
import { httpUrl, imageKind } from './markdown.mjs'
import { t } from '../copy/copy.mjs'
import { placeTaskWindow, taskMetrics, taskWindowOptions, winHeight } from './window.mjs'
import { createSidePreview } from './side-preview.mjs'
import { ROLL_MS } from './motion.mjs'
import { DEFAULT_H, MIN_H, clampHeight, dragHeight, maxHeightFor, readHeight, writeHeight } from './height.mjs'
import { applyZoomFactor, currentDisplay, fontStep, onDisplay, setFontScale } from '../main/display.mjs'

const dir = dirname(fileURLToPath(import.meta.url))

// 窗：面板宽 460，挂在小岛下面 8px，高定一条（默认 520，拖底边把手改）
// 拿不到小岛就当它在主屏顶边正中
const FALLBACK = { width: 112, height: 30 }
// 设置里的字号档位：页面 zoom、窗宽和面板最低高都跟着它走（存取在 app/main/display.mjs）
let fontScale = 1
let stopDisplay = () => {}

let runner = null
let history = null // 对话记录：每个任务一条，存在它自己的任务文件夹里
// 产出卡拖出去时的小图：这种文件的系统图标，问不到用桌伴的图标
const dragIcons = createDragIcons({
  getFileIcon: (path) => app.getFileIcon(path, { size: 'large' }),
  fallback: () => nativeImage.createFromPath(iconPath),
})
let win = null
let bound = false
let wasFore = false
let logFile = ''
let heightFile = ''
// 面板的高：所有状态一样高，内容多了中间滚；拖动和记住的高度都在 ./height.mjs
let panelHeight = DEFAULT_H
let sideOpen = false // 右边侧栏：false / true / 'preview'（在侧栏那个位置预览，./window.mjs 的 SIDE_W、PREVIEW_W）
// 侧栏那个位置的预览（./side-preview.mjs）：页面里点 × 回到侧栏
const sidePreview = createSidePreview({ win: () => win, scale: () => fontScale, onClose: () => runner?.act({ type: 'side', preview: '' }) })
let pendingOpen = false
let onOpen = () => {}
let onTop = true
// 小岛叫回最前时，任务窗跟着到前面：临时置顶到头了再照勾的来
let raiseTimer = null
let raiseTop = false
let anchorOf = null
// 帘子动画往页面发；页面说没说过 ready 也记在它那儿（./anim-send.mjs）
const anim = createAnimSender(() => (win && !win.isDestroyed() ? win.webContents : null))
// 用户右键的是哪张图：统计图（chart）还是流程图（flow），图的标题拿来当默认文件名
let chartKind = 'chart'
let chartTitle = ''
// 任务窗收起来了：小岛该再说一遍层级
let onHidden = () => {}
const guard = createReloadGuard()

// 选文件的对话框：开着的时候任务窗会失焦，收窗前先问它一句
const picker = createPicker({
  showOpenDialog: (target, options) => dialog.showOpenDialog(target, options),
  focus: (target) => { if (target && !target.isDestroyed()) target.focus() },
})

// 失焦和小岛那一下都从这里收：180ms 往上收再藏起来；对话框开着就等一等。
// 收只有一段动画：两下挨着来也只放一段，不叠两段。
const cycle = createCloseCycle({
  getWin: () => win,
  bounds: () => boundsFor(panelHeight),
  // 收回动画放的这 180ms 里不重排：高度不跳
  send: (kind) => { if (kind === 'in' || !stillMotion()) sendAnim(kind) },
  gate: picker,
  delay: () => (stillMotion() ? 0 : ROLL_MS),
  onHidden: (why) => {
    log('hide', { why })
    // 任务窗收起来了：小岛再说一遍层级，别被别的置顶窗压住
    onHidden()
  },
  // 因失焦收起来的记一笔：紧跟着的那一下点击别再把窗弹出来
  onBlurred: () => toggler.blurred(),
})

// 页面说 ready 才露脸，但最多等 1.5 秒：页面迟迟不说（还在加载、加载卡住、页面脚本出错）
// 也照旧露脸，别让用户点小岛这一下白等；页面好了以后自己会补一声（bind 里 task:ready 那段）
const readyGate = createReadyGate({ onTimeout: () => { if (!pendingOpen) return; pendingOpen = false; log('open-timeout'); showNow() } })

// 收回：照收回动画往上收，收完活接着干
function hideWindow() {
  // 收起来了就别再等着露脸：迟到的「in」会把刚收的窗又撑开
  pendingOpen = false
  return cycle.close('toggle')
}

// 点小岛：开着就收，收起不到半秒的别再弹出来；关着照旧打开
const toggler = createToggler({
  isOpen: () => cycle.visible(),
  // 正在收的时候：同一下点接着收，再点一下从收起一半的地方接着展开
  closing: () => cycle.closing(),
  reason: () => cycle.reason(),
  open: (detail) => open(detail),
  hide: () => hideWindow(),
})

function log(event, data = {}) {
  if (!logFile) return
  ensureDataDir()
  try { appendFileSync(logFile, `${JSON.stringify({ t: Date.now(), event, ...data })}\n`) } catch { /* 日志坏了不能误事 */ }
}

function readRecent(file) {
  try {
    const list = JSON.parse(readFileSync(file, 'utf8'))
    return Array.isArray(list) ? list.filter((item) => typeof item === 'string') : []
  } catch {
    return []
  }
}

// 窗在、看得见、没最小化、有焦点才算前台
function visible() {
  return !!win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() && win.isFocused()
}

function foreground() {
  const now = visible()
  if (now === wasFore) return
  wasFore = now
  runner?.feed({ type: 'window', foreground: now })
  // 任务窗到前台了：小岛那三种状态收回去，回待命
  if (now) onOpen()
}

function push(view) {
  if (win && !win.isDestroyed()) win.webContents.send('task:view', view)
}

// Windows 里关了动画就不动
function stillMotion() {
  try { return systemPreferences.getAnimationSettings().prefersReducedMotion === true } catch { return false }
}

// 小岛在哪儿：{x, y, width, height}；拿不到就退回主屏顶边正中
function anchorBox() {
  const box = typeof anchorOf === 'function' ? anchorOf() : null
  if (box && Number.isFinite(Number(box.x)) && Number.isFinite(Number(box.y))) {
    return { x: Number(box.x), y: Number(box.y), width: Number(box.width) || FALLBACK.width, height: Number(box.height) || FALLBACK.height }
  }
  const area = screen.getPrimaryDisplay().workArea
  return { x: Math.round(area.x + (area.width - FALLBACK.width) / 2), y: area.y, width: FALLBACK.width, height: FALLBACK.height }
}

// 挂在小岛正下方：看得见的面板顶边紧贴看得见的小条底边（缝 0，窗顶那圈透明余量
// 在算法里扣掉），跟小岛水平居中；面板最低 360（字号档位大时跟着放大）、
// 最高工作区减 120，还得贴得住屏幕底。算法在 ./window.mjs
function boundsFor(next) {
  const box = anchorBox()
  const point = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) }
  const { scaleFactor: displayScale, workArea: area } = screen.getDisplayNearestPoint(point)
  const placed = placeTaskWindow({
    island: box, workArea: area, panel: next,
    maxPanel: maxHeightFor(area.height), clamp: clampHeight,
    scale: fontScale, minPanel: MIN_H * fontScale, side: sideOpen,
    displayScale, // 那块屏的缩放比：窗顶按物理像素落在小条底边（缝 0）
  })
  panelHeight = placed.panelHeight
  return placed.bounds
}

function sendAnim(kind) {
  sidePreview.anim(kind)
  anim.send(kind)
}

// 小岛改了大小、或者被拖走了：任务窗跟着重摆到小岛正下方（缝 0）。
// 开着的时候才重摆；收着的下次露脸自然摆对。拖动中不重摆（跟着鼠标一路抖），
// 拖完那一下重摆一次。
function relayout() {
  if (!win || win.isDestroyed() || !win.isVisible()) return false
  try {
    win.setBounds(boundsFor(panelHeight))
    return true
  } catch {
    return false
  }
}

// 字号档位变了：开着的窗立刻变（页面 zoom + 重摆）；收着的窗下次露脸重摆
function applyFontScale(next) {
  fontScale = next
  if (!win || win.isDestroyed()) return
  applyZoomFactor(win.webContents, fontScale)
  if (win.isVisible()) win.setBounds(boundsFor(panelHeight))
}

// 任务窗里的 Ctrl 加号 / 减号 / 0：在设置那四档里走，到头不再变（Ctrl 滚轮那路已经关了，Electron 自带的缩放快捷键也让位给这儿）
function onTaskKey(event, input) {
  if (!input.control || input.type !== 'keyDown' || input.repeat) return
  const key = String(input.key || '')
  const code = String(input.code || '')
  if (key === '=' || key === '+' || code === 'NumpadAdd') {
    fontStep(1)
    event.preventDefault()
  } else if (key === '-' || code === 'NumpadSubtract') {
    fontStep(-1)
    event.preventDefault()
  } else if (key === '0' || code === 'Numpad0') {
    setFontScale(1)
    event.preventDefault()
  }
}

function createWindow() {
  const metrics = taskMetrics(fontScale)
  win = new BrowserWindow({
    ...taskWindowOptions({ width: metrics.winW, height: winHeight(panelHeight, fontScale), onTop, icon: iconPath }),
    webPreferences: { preload: join(dir, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  })
  // 字号跟着设置走；Ctrl 滚轮那路缩放关掉，只认四档（页面没起来会在 DOM 好了那一下再放）
  applyZoomFactor(win.webContents, fontScale)
  win.webContents.on('before-input-event', onTaskKey)
  // 新页面从收起开始，等它说 ready；ready 之前攒下的动画 did-finish-load 补发（不靠 ready-to-show：窗露着它就不发）
  anim.reset()
  win.webContents.on('did-finish-load', () => anim.loaded())
  // 普通重载（Ctrl+R、调试器 Page.reload）也是新页面、从收起开始：复位，等它说 ready 时窗露着就补 in。
  // 挂 did-navigate（主框真换了文档才发），不挂「开始跳转」那个：它在 will-navigate 拦下之前就发，拖文件进窗这种被拦的跳转也会误复位
  win.webContents.on('did-navigate', () => anim.reset())
  // 层级只在任务窗自己露脸、被点到的时候说一遍。不定期抢：别的置顶窗（截图、输入法、别的悬浮窗）被用户点到就该在上面，
  // 没勾「置顶」时也不该一下下跳到用户正在用的程序前面（12-11：以前失焦了每 500ms 往最前提一次，就是为了压住
  // 小岛垫出来的那截透明边；现在那截在小岛那头裁掉了，见 app/pet/shell.mjs 的 fitShape）
  win.on('focus', () => { applyOnTop(win, raiseTop || onTop); raiseAbove() })
  win.on('show', () => { applyOnTop(win, raiseTop || onTop); raiseAbove() })
  // 任务窗收起：前窗、平级窗（浏览器 / 预览 / 设置）退回普通窗（app/main/stack.mjs）
  win.on('hide', () => { stack.liftFronts() })
  win.on('closed', () => { sidePreview.drop() })
  win.on('resize', () => sidePreview.layout())
  for (const name of ['focus', 'blur', 'minimize', 'restore', 'show', 'hide', 'closed']) win.on(name, foreground)
  // 失焦不收：从资源管理器往里拖文件、切去别的程序看一眼，窗口都留着；只有再点一下小岛才收
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('render-process-gone', (_event, details) => {
    const reason = details?.reason || 'unknown'
    const exitCode = details?.exitCode ?? null
    log('render-gone', { reason, exitCode })
    if (!win || win.isDestroyed() || reason === 'clean-exit') return
    count('stable.crash') // 任务窗崩溃重开几次（只记次数）
    const plan = guard.gone({ reason, exitCode })
    if (!plan.reload) {
      log('render-gave-up', { reason, exitCode, count: plan.count })
      return
    }
    log('render-reload', { reason, exitCode, count: plan.count })
    anim.reset() // 新页面又是收起的：等它再说 ready（那时窗还露着就补一个 in）
    win.webContents.loadFile(join(dir, 'task.html'))
  })
  // 任务窗卡住没响应（Windows 上标「未响应」那种）：记一行日志、记一次「卡住」
  // 电脑刚醒来那一阵窗口也会报一次没响应：照样记日志，但不算「程序卡住」（不发出去）
  win.on('unresponsive', () => { log('unresponsive', {}); if (!justWoke()) count('stable.hang') })
  win.loadFile(join(dir, 'task.html'))
  applyOnTop(win, onTop)
  stack.setTask(() => win)
}

// 提到小岛前面：Windows 上两个同样置顶的窗，层级按最后一次设层级/激活排。小岛被点到、自己再说一遍层级时会提到最前，
// 任务窗跟着往前提一次（只在这些时候，不定期抢）
function raiseAbove() {
  if (!win || win.isDestroyed() || menuOpen()) return false
  try {
    applyOnTop(win, raiseTop || onTop)
    // 首次运行这类前窗露着的话只提到小岛上面；浏览器 / 预览 / 设置是平级窗，任务窗被点到就在它们前面
    stack.raiseTask(win)
    return true
  } catch {
    return false
  }
}

// 露脸：先按最终高度摆好，再露脸；页面第一帧是收起状态，下一帧才垂下来
function showNow() {
  cycle.show()
  // 再说一遍层级：Windows 上别的置顶窗一激活就会抢走
  applyOnTop(win, onTop)
  // 露脸的小岛在前面的话，任务窗得排到它前面
  raiseAbove()
}

// 宠和托盘都从这里叫窗：没有就建，有就弄到前面；带 detail 就顺手喂事件
function open(detail) {
  toggler.opened()
  cycle.cancel()
  log('open', { detail: detail ? 1 : 0 })
  if (!win || win.isDestroyed()) createWindow()
  if (win.isMinimized()) win.restore()
  if (anim.isReady()) {
    // 页面说了一声准备好了：直接摆好露脸
    pendingOpen = false
    readyGate.clear()
    showNow()
  } else {
    // 页面还没起来：先别露脸，等它说一声（免得先闪出一块，再跳一下）；最多等 1.5 秒（ready-gate.mjs）
    pendingOpen = true
    readyGate.arm()
  }
  if (detail) runner.opened(detail)
  // 小岛在等这个：任务窗开了，做完了、要你看一眼、没干成就收回去
  onOpen()
}

// ipcMain 只注册一次，只收任务窗自己 webContents 发来的
const mine = (event) => !!win && !win.isDestroyed() && event.sender === win.webContents

// 配没配能看图的模型（能用的里面有没有勾了看图的）：输入框上方那句提醒说「去配」还是「去选」
function hasVisionModel() {
  try {
    const files = modelFiles()
    const catalog = loadCatalog(files.catalog)
    const ready = new Set(usable(catalog, { hasKey: hasKeyOf(openKeyring()) }).map((one) => `${one.entry}/${one.model}`))
    return (catalog.entries || []).some((entry) => (entry?.models || []).some((model) => model?.vision === true && ready.has(`${entry.id}/${model.id}`)))
  } catch {
    return false
  }
}

// 现在选的模型看不看得懂图：清单里这个模型勾没勾「看图」（vision）。
// choice 是任务里选的；没选用清单默认。找不到就读作看得见，免得误拦。
function visionOf(choice) {
  try {
    const catalog = loadCatalog(modelFiles().catalog)
    const picked = choice && typeof choice.entry === 'string' ? choice : catalog.default
    const entry = (catalog.entries || []).find((one) => one && one.id === picked?.entry) || null
    const model = entry && Array.isArray(entry.models) ? entry.models.find((one) => one && one.id === picked?.model) : null
    return model ? model.vision === true : true
  } catch {
    return true
  }
}

// 小签上的缩略图：只给当前视图里带图的小签算，缩成 56 宽的 data: 给页面
function thumbOf(path) {
  if (!win || win.isDestroyed() || typeof path !== 'string' || !path) return ''
  const now = runner?.view()
  if (!now) return ''
  const onTag = (now.tags || []).some((one) => one.path === path && one.thumb)
  // 气泡里的小块也带缩略图：那一轮的拷贝也算
  const onChip = (now.blocks || []).some((one) => one.kind === 'user' && (one.files || []).some((f) => f.path === path && f.thumb))
  if (!onTag && !onChip) return ''
  try {
    const img = nativeImage.createFromPath(path)
    if (img.isEmpty()) return ''
    return img.resize({ width: 56 }).toDataURL()
  } catch {
    return ''
  }
}

function bind() {
  if (bound) return
  bound = true
  ipcMain.handle('task:ready', (event) => {
    if (!mine(event)) return null
    const view = runner.view()
    log('ready', { phase: view.phase })
    // 页面挂好了收动画的口子才说 ready：从这起动画直接发。高度是定好的，不等页面量：说一声就露脸
    anim.ready()
    readyGate.clear()
    if (pendingOpen) {
      pendingOpen = false
      showNow()
    } else if (cycle.visible() && !cycle.closing() && !anim.shown()) sendAnim('in') // 崩溃重开时窗还露着：新页面是收起的，补一个 in
    return view
  })
  ipcMain.on('task:act', (event, action) => {
    if (!mine(event)) return
    runner.act(action)
  })
  // 设置 › 关于「再认识一次桌伴」（0.5.1）：桌伴文件夹里放回 BOOTSTRAP.md，叫出任务窗、切到桌伴，它开口带一遍
  ipcMain.on('settings:meet-again', () => {
    try { seedBootstrapAgain(appRoot(), 'desk') } catch (error) { log('meet-again-failed', { error: error?.message || '' }); return }
    if (!cycle.isOpen()) open()
    const ok = runner.meetAgain('desk')
    log('meet-again', { ok })
  })
  ipcMain.on('task:drop', (event, payload) => { if (mine(event)) runner.drop(payload?.paths, { dragged: true }) })
  // 页面里按 Esc：弹层、下拉、菜单都没开的时候收任务窗（跟点小岛收起一样）
  ipcMain.on('task:hide', (event) => { if (mine(event)) hideWindow() })
  // 成品卡上点右键：弹系统原生菜单（四项：预览 / 打开 / 在文件夹里显示 / 另存为）
  ipcMain.on('task:card-menu', (event, payload) => {
    if (!mine(event) || !win || win.isDestroyed()) return
    const path = String(payload?.path ?? '')
    if (!path) return
    const labels = { preview: t('output.preview'), open: t('output.open'), reveal: t('output.reveal'), saveAs: t('output.saveAsMenu') }
    const template = cardMenuTemplate(labels).map((one) => ({ label: one.label, click: () => runner.act({ type: one.type, path }) }))
    trackMenu(Menu.buildFromTemplate(template)).popup({ window: win })
  })
  // 图上点右键：弹系统原生菜单（另存为图片 / 复制图片）。图片是页面导好了给过来的
  ipcMain.on('task:chart-menu', (event, payload) => {
    if (!mine(event) || !win || win.isDestroyed()) return
    chartKind = payload?.kind === 'flow' ? 'flow' : 'chart'
    chartTitle = String(payload?.title ?? '')
    const labels = { saveAs: t('chartMenu.saveAs'), copy: t('chartMenu.copy') }
    const template = chartMenuTemplate(labels).map((one) => ({
      label: one.label,
      click: () => {
        if (win && !win.isDestroyed()) win.webContents.send('task:chart-export', { action: one.type === 'copy' ? 'copy' : 'save' })
      },
    }))
    trackMenu(Menu.buildFromTemplate(template)).popup({ window: win })
  })
  // 页面把图导好了：另存为（系统另存为对话框）或复制（进剪贴板）。存好不弹提示
  ipcMain.handle('task:chart-image', async (event, payload) => {
    if (!mine(event)) return { ok: false }
    const prefix = 'data:image/png;base64,'
    const dataUrl = String(payload?.dataUrl ?? '')
    if (!dataUrl.startsWith(prefix)) return { ok: false }
    const action = payload?.action === 'copy' ? 'copy' : 'save'
    if (action === 'copy') {
      const image = nativeImage.createFromDataURL(dataUrl)
      if (image.isEmpty()) return { ok: false }
      clipboard.writeImage(image)
      log('chart-copy', {})
      return { ok: true }
    }
    const fallback = chartKind === 'flow' ? t('chartMenu.flowName') : t('chartMenu.chartName')
    const name = chartFileName(chartTitle, fallback)
    try {
      const done = await dialog.showSaveDialog(win, { title: t('output.saveAs'), defaultPath: name })
      if (done?.canceled || !done?.filePath) return { ok: false }
      writeFileSync(done.filePath, Buffer.from(dataUrl.slice(prefix.length), 'base64'))
      log('chart-save', { path: done.filePath })
      return { ok: true, path: done.filePath }
    } catch (error) {
      log('chart-save-failed', { error: error?.message || '' })
      return { ok: false }
    }
  })
  // 对话里的图片：本地的核过工作区才给页面一个能用的地址（https 的直接显示）
  ipcMain.handle('task:image', (event, payload) => {
    if (!mine(event)) return { ok: false, reason: 'denied' }
    const url = String(payload?.url ?? '')
    const kind = imageKind(url)
    if (kind === 'https') return { ok: true, src: url }
    if (kind !== 'local') return { ok: false, reason: 'other' }
    const hit = imagePath(runner?.workspace() || '', url)
    if (!hit.ok) {
      log('image-denied', { reason: hit.reason })
      return hit
    }
    return { ok: true, src: pathToFileURL(hit.path).href, path: hit.path, name: hit.name }
  })
  // 图上点右键：弹系统原生菜单（另存为图片 / 复制图片）
  ipcMain.on('task:image-menu', (event, payload) => {
    if (!mine(event) || !win || win.isDestroyed()) return
    const target = imageTarget(payload, runner?.workspace() || '')
    if (!target) return
    const labels = { saveAs: t('chartMenu.saveAs'), copy: t('chartMenu.copy') }
    const template = chartMenuTemplate(labels).map((one) => ({
      label: one.label,
      click: () => { void imageAction(target, one.type === 'copy' ? 'copy' : 'save', win, log) },
    }))
    trackMenu(Menu.buildFromTemplate(template)).popup({ window: win })
  })
  // 贴进来的图片 / 长文字：主进程存成文件、加小签；取回文字也走主进程（只认贴出来的那几个文件）
  ipcMain.on('task:paste', (event, payload) => {
    if (!mine(event)) return
    if (Array.isArray(payload?.images)) runner.pasteImages(payload.images)
    else if (typeof payload?.text === 'string') runner.pasteText(payload.text)
  })
  ipcMain.handle('task:restore', (event, payload) => {
    if (!mine(event)) return { ok: false }
    return runner.restorePaste(String(payload?.path ?? ''))
  })
  ipcMain.handle('task:thumb', (event, payload) => {
    if (!mine(event)) return ''
    return thumbOf(String(payload?.path ?? ''))
  })
  // 点气泡里的小块：在预览窗里看这次任务工作区里的那份拷贝。只放工作区里的文件（绝对路径必须在工作区内，符号链接按真身再核）；
  // 拷贝清掉了（历史里打开的旧对话）、原件还在：看原件（预览窗认对话记录里记着的原件）
  ipcMain.handle('task:open-chip', async (event, payload) => {
    if (!mine(event)) return { ok: false, reason: 'denied' }
    const workspace = runner?.workspace?.() || ''
    const path = String(payload?.path ?? '')
    const hit = openablePath(workspace, path)
    if (!hit.ok) {
      const from = hit.reason === 'missing' ? runner.originOf(path) : ''
      if (from && await reachable(from)) {
        openPreviewWindow(from, workspace)
        return { ok: true, path: from }
      }
      log('chip-denied', { reason: hit.reason })
      return hit
    }
    openPreview(hit.path)
    return { ok: true, path: hit.path }
  })
  // 气泡里灰着的那块：原件还在不在（异步查：原件可能在掉线的网络盘上，同步查要卡主进程 40 秒）
  ipcMain.handle('task:chip-origin', async (event, payload) => {
    if (!mine(event)) return { there: false }
    const from = runner.originOf(String(payload?.path ?? ''))
    return { there: from ? await reachable(from) : false }
  })
  // 从产出卡里把文件拖出去：系统拖拽（主进程起拖，页面只发路径）
  ipcMain.on('task:drag-out', (event, payload) => {
    if (!mine(event) || !win || win.isDestroyed()) return
    const workspace = runner?.workspace?.() || ''
    const hit = openablePath(workspace, String(payload?.path ?? ''))
    if (!hit.ok) {
      log('drag-denied', { reason: hit.reason })
      return
    }
    try {
      // 跟着鼠标走的是这种文件的系统图标（按下卡片时已经问好）；startDrag 要等放下才回来
      win.webContents.startDrag({ file: hit.path, icon: dragIcons.get(hit.path) })
      log('drag-out', { path: hit.path })
    } catch (error) {
      log('drag-out-failed', { error: error?.message || '' })
    }
    void dragIcons.warm(hit.path)
    // 拖完了：页面那边「刚从自己这儿拖出去」的记号收掉
    if (win && !win.isDestroyed()) win.webContents.send('task:drag-end')
  })
  // 按下产出卡（还没真拖）：先把这种文件的系统图标问好
  ipcMain.on('task:drag-prep', (event, payload) => {
    if (!mine(event)) return
    const hit = openablePath(runner?.workspace?.() || '', String(payload?.path ?? ''))
    if (hit.ok) void dragIcons.warm(hit.path)
  })
  // 拖底边把手改高度：页面只量指针，算法在 ./height.mjs；抬手那一下记进 userData
  ipcMain.on('task:height', (event, payload) => {
    if (!mine(event) || !win || win.isDestroyed()) return
    const wanted = dragHeight(payload?.from, payload?.startY, payload?.nowY)
    if (!Number.isFinite(wanted)) return
    const bounds = boundsFor(wanted)
    win.setBounds(bounds)
    if (payload?.commit === true) {
      writeHeight(heightFile, panelHeight)
      log('height', { h: panelHeight })
    }
  })
  // 回话里的链接：渲染进程已挑过一遍，这里再核一遍：new URL 解析得动、
  // 协议是 http(s)、不带空白和控制字符才开，开的是规范化后的 href
  ipcMain.on('task:link', (event, payload) => {
    if (!mine(event)) return
    const url = httpUrl(payload)
    if (url) void shell.openExternal(url)
  })
  // 历史对话的列表：能搜、能筛，按天分好组交给页面
  ipcMain.handle('task:history-list', (event, payload) => {
    if (!mine(event)) return null
    const topic = typeof payload?.topic === 'string' && payload.topic ? payload.topic : null
    const listed = history.list({ query: String(payload?.query ?? ''), kind: payload?.kind ?? null, topic })
    // 每条带上状态：在跑的、跑完还没回来看的（行里画标记用）
    const items = listed.map((one) => ({ ...one, status: runner?.statusOf?.(one?.id) || '' }))
    return { items, groups: groupByDay(items) }
  })
  // 打开一条历史对话：干活中也能开，正在跑的那条在后台接着跑
  ipcMain.handle('task:history-open', (event, payload) => {
    if (!mine(event)) return null
    return runner.openHistory(String(payload?.id ?? ''))
  })
}

async function pickFiles() {
  const chosen = await picker.pick(win, {
    title: t('input.pickTitle'),
    // 12-15 起不限类型（不做输入限制，交给模型自己的工具读）：系统框里列出所有文件
    properties: ['openFile', 'multiSelections'],
  })
  if (chosen && !chosen.canceled && chosen.filePaths.length) runner.drop(chosen.filePaths)
}

// 找文件的范围（app/files/scopes.mjs）：设置里存的，没存过就是文档、桌面、下载（真实位置问 Electron）
function findScopes() {
  return loadFindScopes(appPaths().ability, defaultScopes((place) => app.getPath(place)).paths)
}

// 给伙伴选一个文件夹（app/bots/folders.mjs）：系统的选文件夹框，用户自己点；伙伴说过是哪个就先打开到那儿。
// 任务窗收着（伙伴在后台调的）就先露出来，框挂在它上面。关掉了回空串
async function chooseFolder(_botId, { hint = '', name = '' } = {}) {
  if (!win || win.isDestroyed()) return ''
  if (!win.isVisible()) open()
  let defaultPath = ''
  try { defaultPath = hint && existsSync(hint) ? hint : '' } catch { defaultPath = '' }
  const chosen = await picker.pick(win, {
    title: name ? t('input.folderTitle', { name }) : t('input.folderTitleBare'),
    properties: ['openDirectory'],
    ...(defaultPath ? { defaultPath } : {}),
  })
  return chosen && !chosen.canceled && chosen.filePaths.length ? chosen.filePaths[0] : ''
}

function openPath(path, reveal) {
  if (reveal) return void shell.showItemInFolder(path)
  // 任务列表那个文件夹还没建过（一个任务都没开过）：先建出来再打开
  if (path === appPaths().tasks) {
    try { mkdirSync(path, { recursive: true }) } catch { /* 建不了就交给打开 */ }
  }
  void shell.openPath(path)
}

// 预览：在预览小窗里看这份文件（只读，见 app/preview/shell.mjs）
function openPreview(path) {
  openPreviewWindow(path)
}

// 按文件夹打开预览窗：这次对话有成品或材料才开得了（见 app/preview/shell.mjs）
function openPreviewFolder(path) {
  openPreviewFolderWindow(path)
}

// 这次对话有没有东西可看：成品或材料有一份就算（跟预览窗左栏同一套）
function previewInfo(folder) {
  const dir = typeof folder === 'string' ? folder : ''
  if (dir === '') return { path: '', count: 0 }
  const groups = listFolder(dir)
  return { path: dir, count: hasFiles(groups) ? groups.done.length + groups.material.length : 0 }
}

// 另存为（下载钮、右键菜单）：默认放「下载」、只列同类型；文件不在了、拷不成都说一声（12-10 r5：原来停在上次的位置、悄悄失败）
async function saveAs(path) {
  if (typeof path !== 'string' || !path) return { ok: false }
  const tell = (message) => void inAppDialog.showMessageBox(win, { type: 'info', title: t('output.saveAs'), message, buttons: [t('output.gotIt')] }).catch(() => {})
  if (!existsSync(path)) { tell(t('output.saveGone')); return { ok: false } }
  const ext = extname(path).slice(1)
  try {
    const done = await dialog.showSaveDialog(win, { title: t('output.saveAs'), defaultPath: join(app.getPath('downloads'), basename(path)), filters: ext ? [{ name: ext.toUpperCase(), extensions: [ext] }] : [] })
    if (done?.canceled || !done?.filePath) return { ok: false }
    copyFileSync(path, done.filePath)
    log('save-as', { path })
    return { ok: true, path: done.filePath }
  } catch (error) {
    log('save-as-failed', { error: error?.message || '' })
    tell(t('output.saveFailed'))
    return { ok: false }
  }
}

// 小岛被叫回最前时，任务窗跟着到前面
// 不抢焦点（用户正在打字的窗口不该失焦），也不改用户勾的「保持在最前」
function raiseFront() {
  if (!win || win.isDestroyed() || !win.isVisible()) return false
  try {
    win.showInactive()
    if (!onTop) {
      // 没勾「保持在最前」时它会被别的窗盖住：临时置顶一下，才提得到前面
      raiseTop = true
      applyOnTop(win, true)
      clearTimeout(raiseTimer)
      raiseTimer = setTimeout(() => { raiseTimer = null; raiseTop = false; applyOnTop(win, onTop); stack.liftFronts() }, RECALL_TOP_MS)
    }
    stack.raiseTask(win)
  } catch {
    return false
  }
  return true
}

// 开工前算模型、并上能力（./pick-model.mjs）：任务窗的每一轮、bot 例行到点那一段都用它
const pickModel = (choice) => pickModelFor(choice, { log })

export function startTask(options = {}) {
  logFile = dataPaths().taskLog
  // 面板高度是窗的状态，跟 Electron 的 profile 放一起（%LOCALAPPDATA%\sidemate\electron\）
  heightFile = join(app.getPath('userData'), 'task-height.json')
  // 字号档位：设置里存的那份（不在档位里当标准），改了立刻生效
  fontScale = currentDisplay().fontScale
  stopDisplay = onDisplay(({ fontScale: next }) => applyFontScale(next))
  // 上次拖到多高：读不出来就用默认 520，先按主屏夹一遍，露脸前 boundsFor 还会再夹
  panelHeight = clampHeight(readHeight(heightFile) ?? DEFAULT_H, maxHeightFor(screen.getPrimaryDisplay().workArea.height))
  if (typeof options.onOpen === 'function') onOpen = options.onOpen
  if (typeof options.onHidden === 'function') onHidden = options.onHidden
  const recentFile = dataPaths().recent
  // 对话记录：每个任务一条，存在它自己的任务文件夹里（.sidemate\conversation.json）；
  // 0.5 起一个 bot 一段对话，记在 bot 自己的文件夹里（bots\<botId>\.sidemate\conversation.json）
  const paths = appPaths()
  // bot 的家：根标记、共用的 USER.md、默认的桌伴和新闻（有的不动）。建不出来就照 0.4 那种任务跑，不挡开窗
  let botsReady = false
  try { ensureBotsHome(appRoot()); botsReady = true } catch (error) { log('bots-failed', { error: error?.message || '' }) }
  history = createHistory({ tasksDir: paths.tasks, newsDir: paths.news, botsDir: botsDir(appRoot()) })
  anchorOf = typeof options.anchor === 'function' ? options.anchor : null
  // 识别扫描件、读打不开的网页这两个工具：跟外部工具服务一起随会话参数交给 dsh（mcpServers），
  // 走哪条线跟着模型页的默认模型（app/abilities/deepseek-tools.mjs），工作区用这一轮自己的
  const withTools = toolsRunTask(runTask, {
    catalog: () => loadCatalog(modelFiles().catalog),
    keyring: openKeyring,
    passHeaders: () => passHeaders({ device: deviceIdentity(dataPaths().device), version: app.getVersion(), internal: internalNow() }),
    log,
  })
  // bot 列表、信箱、例行（./bots-wire.mjs）：bot 那段对话的每一轮都带上本地工具服务
  // 内置浏览器的宿主就是桌伴自己带 --browser-host 再起一次（开发时是 electron.exe <仓库>）
  const hostCommand = { command: process.execPath, baseArgs: app.isPackaged ? [] : [app.getAppPath()] }
  const { botList, botHost } = botsReady ? wireBots({ root: appRoot(), currentFile: dataPaths().bots, model: (choice) => pickModel(choice), runTask: withTools, runner: () => runner, log, hostCommand, chooseFolder, findScopes }) : { botList: null, botHost: null }
  runner = createRunner({
    runTask: botHost ? botHost.wrapRunTask(withTools) : withTools,
    prepareTask, clearWorkspace,
    // bot 的一轮：就在它自己的文件夹里干（拖进来的拷进它的 received\）
    prepareBot: (input) => prepareBot({ ...input, root: appRoot() }),
    // bot 列表、现在看哪个（看哪个记在 data\bots.json）；「我来登录」：右边浏览器人接管
    bots: botList, introduce: true, takeover: () => sideBrowser?.take(), freeBrowser: (id) => sideBrowser?.free?.(id), openBrowser: (arg) => sideBrowser?.open(arg),
    browserOf: (botId) => (botHost?.hosts ? { on: true, running: botHost.hosts.isRunning?.(botId) === true } : { on: false }), // 顶栏浏览器小图标：有浏览器功能就常驻（12-16 ）；running = 它的浏览器起着没有
    keyQueue, // 每把密钥的排队器：同一把钥匙同时只能跑几个请求
    root: appRoot,
    // 开工前先算清楚用哪个模型，再并上能力（技能开关、外部工具服务）：能力的补丁排在模型补丁后面，钥匙进子进程环境变量。
    // 通行证退出了、默认被换回没填密钥的 DeepSeek：横幅改说通行证退出了（./pass-out.mjs）
    model: (choice) => pickModel(choice),
    probeKey: (key) => probeDeepseek({ key, timeoutMs: 5000 }), // DeepSeek 报「连不上」时核钥匙（./key-probe.mjs）
    copyMaterials,
    visionOf,
    hasVisionModel,
    recent: readRecent(recentFile),
    onRecent: (list) => {
      ensureDataDir()
      try { writeFileSync(recentFile, `${JSON.stringify(list, null, 2)}\n`) } catch { /* 存不下就只记内存 */ }
    },
    onPet: options.onPet,
    onUnread: () => options.onUnread?.(), // 哪个 bot 在后台做完了一轮、有新消息了（主进程照它重算小岛的新闻红点）
    // 小岛平时那几句里要不要加「拖个图片试试？」：现在的模型看不看得了图
    onSees: (sees) => options.onPet?.({ type: 'sees', sees }),
    onView: push,
    // 右边侧栏开、关、在侧栏那个位置预览：窗子跟着变宽变窄（先变窗子，再贴预览、页面再画侧栏）
    onSide: (open, preview) => { sideOpen = open === true && (preview ? 'preview' : true); relayout(); sidePreview.set(open === true ? preview : '') },
    sidePreview: true,
    // 任务窗里不选模型（只在设置里换），模型选项变了也不用推
    modelsChanged: () => {},
    openSettings,
    pickFiles,
    openPath,
    openPreview,
    openPreviewFolder,
    previewInfo,
    saveAs,
    history,
    log,
  })
  bind()
  // 信箱的本地服务要在第一个会话开之前起好（dsh 开会话时就去连）；起不来只记日志，bot 照常聊、只是不能互相发信
  if (botHost) void botHost.start().catch((error) => log('bot-host-failed', { error: error?.message || '' }))
  // 电脑睡醒：例行重新对账、重设定时器（不然最多晚半小时才想起来）
  powerMonitor.on('resume', () => botHost?.routines.wake())
  // bot 的浏览器宿主起了、退了（闲十分钟自己收）：顶栏小图标跟着露、收；头一回起来时挂上它的页面列表（这一轮用过浏览器就挂网页卡），挂一次就行
  const paged = new Set()
  botHost?.hosts?.onEvent?.((event) => { if (event.type === 'started' && !paged.has(event.botId)) { paged.add(event.botId); botHost.hosts.panelOf(event.botId).onPages((pages) => runner.notePages(event.botId, pages)) } if (event.type === 'started' || event.type === 'exited') push(runner.view()) })
  const sideBrowser = wireBrowserWindow({ ipcMain, hosts: botHost?.hosts, currentBot: () => runner.currentBot(), bot: (id) => botList?.get(id), taskWin: () => win, iconPath, flagOf: (botId) => takeoverBotFlag(takeoverDir(appRoot()), botId), flagDir: takeoverDir(appRoot()), onHandBack: (botId) => runner.loginBack(botId), log })
  // 退出前问一声：还有伙伴在干活时，先弹桌伴自己画的问话框问用户（./quit-guard.mjs，框在 app/confirm）
  guardQuit({
    app, dialog: inAppDialog, busy: () => runner.busyList(), win: () => win,
    onQuit: () => { clearTimeout(raiseTimer); stopDisplay(); runner.quit(); sideBrowser.stop(); void botHost?.stop() },
  })
  // 小岛在任务窗之后才起来：等这一拍走完再告诉它现在的模型看不看得了图
  setImmediate(() => { options.onPet?.({ type: 'sees', sees: runner.sees() }); runner.paintPet() })
  log('boot')
  return {
    open,
    isOpen: () => cycle.isOpen(),
    // detail：打开时交给任务窗（小岛点开时带着它说的那一轮的 taskId）
    toggle: (detail) => toggler.toggle(detail),
    // 换去看另一个 bot（小岛新闻红点点下去走它）：现在看着的在干活就留在后台接着干
    showBot: (id) => runner.showBot(String(id ?? '')),
    // 一个 bot 那段对话是不是「后台做完了还没回来看」（小岛的新闻红点照它）
    botUnread: (botId) => runner.botUnread(String(botId ?? '')),
    // 小岛的「保持在最顶」：任务窗跟着
    setOnTop: (value) => {
      onTop = !!value
      applyOnTop(win, onTop)
      // 小岛刚改完层级（它自己会提到最前），任务窗抢回前面来、平级窗跟着改层级；是从小岛菜单里勾的，等菜单收起再做
      afterMenu(raiseAbove)
      return onTop
    },
    // 小岛叫回最前时，任务窗跟着到前面
    raise: raiseFront,
    // 小岛改了大小或被拖走：任务窗跟着重摆到小岛正下方（缝 0）
    relayout,
    // 提到小岛前面：小岛自己抢了层级的时候用（层级在小岛那头，任务窗自己抢回来）
    raiseAbove,
    // 有没有任务在干活（看着的、切到后台的都算）：小岛的新闻红点等手头的活干完再亮
    busy: () => runner?.busy() === true,
    // 正在跑的任务在用哪些模型（'条目/模型'）
    inUse: () => runner?.inUse() ?? [],
    // 中断正在跑的会话：给了名单只停这些，不给就全停
    interrupt: (choices) => runner?.interrupt(choices) ?? 0,
    // 设置里改了默认模型、加删模型：任务窗里不显示模型，不用推
    modelsChanged: () => {},
  }
}
