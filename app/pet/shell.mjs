// 小岛：贴在屏幕顶边的墨色小条，平时只有一双眼睛。
// 拖动不用 app-region：那块会被当成标题栏，页面收不到拖放；这里手动跟鼠标。
// 完整路径在 preload 里用 webUtils.getPathForFile 拿。

import { app, BrowserWindow, Menu, Notification, Tray, ipcMain, screen, systemPreferences } from 'electron'
import { setAppId } from '../main/app-id.mjs'
import { createResize } from './resize.mjs'
import { appendFileSync } from 'node:fs'
import { cpus } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { bubbleOf, createSayer, elapsedText } from './bubble.mjs'
import { cubicBezier } from './ease.mjs'
import { createPetMenu, petMenuItems, trayMenuTemplate } from './menu.mjs'
import { createMenuView } from './menu/shell.mjs'
import { applyOnTop, createOnTop, onTopFromPlace } from './on-top.mjs'
import { createRecaller } from './recall.mjs'
import { readPlace, writePlace } from './place-store.mjs'
import { createInk } from './ink.mjs'
import { createExpect } from './expect.mjs'
import { watchNear } from './near.mjs'
import { watchBusy } from './busy.mjs'
import { trayIcon } from './tray-icon.mjs'
import { coversDisplay, lastFrontWindow, readForeground, readyUser32, setIslandWindow, watchForeground } from './foreground.mjs'
import { INTRO_LINE, introAlive, introTiming } from './intro.mjs'
import { centerX, displayAt, dragBounds, dragGrab, dropScene, expandedBounds, restorePlace, topStrip } from './place.mjs'
import { onCollapse, onExpand, onHover, onStateChange } from './scene.mjs'
import { clearHeld, createState, heldTask, reduce } from './state.mjs'
import { petClick, petDrop } from './click.mjs'
import { pressIsland } from './press.mjs'
import { newsDotOf } from './news.mjs'
import { theme, applyFont, bubbleBoxWidth } from './theme.mjs'
import { BASE, visibleStripHeight } from './layout.mjs'
import { currentDisplay, onDisplay } from '../main/display.mjs'
import { menuOpen } from '../main/menu-state.mjs'
import { stack } from '../main/stack.mjs'
import { appRoot, dataPaths, ensureDataDir } from '../paths.mjs'
import { getBot, readCurrent } from '../bots/index.mjs'
import { t } from '../copy/copy.mjs'
import { iconPath } from '../assets/icon.mjs'
import { startTestHook } from './test-hook.mjs'

const dir = dirname(fileURLToPath(import.meta.url))
const easeOut = cubicBezier(...theme.curveOut)

let pet, tray, logFile, rest = null, dragTimer = null, dragging = false, grab = null
let leaveTimer = null, hoverTimer = null
let introBusy = null, introGen = 0, introPhase = 'idle', introTimers = [], state = createState()
let openTask = () => {}, toggleTask = () => 'opened', openSettings = () => {}
let scene = 'strip', bubbleWidth = 0, stopWatch = null, lineHoldUntil = 0
let rendererReady = false
const ink = createInk((payload) => send('pet:color', payload))
let workSince = 0, workTimer = null
let topper = null
let setTaskTop = () => {}
let raiseTask = () => {}
// 小岛改了大小、或者被拖走了：任务窗跟着重摆到小岛正下方（缝 0）
let relayoutTask = () => {}
let recaller = null
let stopHook = () => {}
let nearWatch = { sync: () => {}, stop: () => {} }
// 忙不忙：整机 CPU 连续 10 秒高位算忙，变了才发 pet:busy（小岛收着装饰小动作）
let busyWatch = null
// 接文件·期待：进来先弹一下等 250ms 再张托；拖走取消；这 250ms 里松手直接处理
let expectTray = { enter: () => {}, leave: () => {}, drop: () => {}, stop: () => {} }
// 新闻红点：主进程算好「新闻 bot 有没有后台做完了还没回来看的东西」传进来（newsAlert），这边管什么时候亮
let newsPending = false, newsDot = false
// 新闻红点亮着时点小岛干什么：打开任务窗、切到新闻 bot（main.mjs 接上）
let newsOpen = () => {}
let busyOf = () => false
// 任务窗开着、看得见：做完了这些不上小岛、不弹通知（./state.mjs 的 IN_WINDOW）；main.mjs 接上
let taskOpen = () => false
// 叫回小岛时临时置顶着：别让别的置顶窗一激活就把它压回去
let tempTop = false
// 显示偏好里的小岛大小：档位变了整套尺寸重算（订阅在 startPet 里接上）
let stopScaleWatch = () => {}
// 测试钩子钉住的指针位置：拖动靠真鼠标动，自动化测试不动真鼠标
let fakeCursor = null
// 小岛临时冒的那一句（拖到小岛上的文件给了谁）：说过之后几秒内一直是这句，到点收回，别的照旧
const sayer = createSayer({
  onSay: () => { push(); expand() },
  onEnd: () => { push(); collapse() },
})

// 程序编号：开发版另用一个，免得开发时的 Electron 图标记到正式版头上（app/main/app-id.mjs）
setAppId()

function log(event, data = {}) {
  if (!logFile) return
  ensureDataDir()
  try { appendFileSync(logFile, `${JSON.stringify({ t: Date.now(), event, ...data })}\n`) } catch { /* 日志失败不能弄丢拖放 */ }
}

function stillMotion() {
  if (process.env.SIDEMATE_PET_STILL === '1') return true
  try { return systemPreferences.getAnimationSettings().prefersReducedMotion === true } catch { return false }
}

// 指针位置：测试钩子钉住的就用它，不然问系统
function cursorPoint() { return fakeCursor || screen.getCursorScreenPoint() }

function send(channel, payload) {
  if (pet && !pet.isDestroyed()) pet.webContents.send(channel, payload)
}

function notify(body) {
  // 点通知：打开任务窗、小岛收回待命（12-17 晚；以前点了没反应）
  try { if (Notification.isSupported()) { const note = new Notification({ title: t('sidemate'), body, icon: iconPath }); note.on('click', () => { try { openTask() } catch { /* 开不了就算了 */ } }); note.show() } } catch { /* 没有通知服务 */ } }

// 小岛待的那块屏：只能吸顶，能贴到哪块屏的顶边就贴哪块
function homeDisplay() {
  const point = { x: (rest?.x ?? 0) + theme.island / 2, y: (rest?.y ?? 0) + 4 }
  return displayAt(screen, point)
}

function area() {
  return homeDisplay().workArea
}

// 「打开」开的那份：只认这一轮自己交出去的（做完的事件里带着），不去全盘找最新的
function artifactName() {
  return state.artifact ? basename(state.artifact) : ''
}

// 现在这个伙伴（任务窗上次打开的那个）：拖到小岛上的文件交给了他
function partnerName() {
  const root = appRoot()
  return getBot(root, readCurrent(root, dataPaths(root).bots))?.name || ''
}

function push() {
  const artifact = artifactName()
  send('pet:state', { mode: state.mode, message: state.message, artifact, phase: state.phase || '' })
  send('pet:bubble', bubbleOf({ ...state, artifact, news: newsDot, elapsed: elapsedText(workSince ? Date.now() - workSince : 0), said: sayer.current() }))
}

// 有新新闻的红点：有没看的、且用户手头没在干活才亮；正在干活的先等，
// 活干完（apply 每次都会再走一遍）才亮。亮起来那一下眨两下眼（渲染进程那边放）。
function syncNewsDot() {
  const plan = newsDotOf({ pending: newsPending, busy: busyOf() })
  if (plan.dot === newsDot) return
  newsDot = plan.dot
  send('pet:news', { dot: newsDot, blink: newsDot })
  push() // 停上来冒的那行要跟着换
}

// 右键菜单（自己画的小窗，见 ./menu.mjs、./menu/shell.mjs）：startPet 里建好。
// 「新闻」那项点了打开任务窗、切到新闻 bot；红点亮着时那一项后面也亮一个，一眼看得到
let menu = null

// 收菜单，怎么收的记一行（点了哪项另记 menu）。how：同一种收法里再细分（blur 是失焦还是在外面按了鼠标）
function shutMenu(why, how = why) {
  if (!menu) return
  if (menu.isOpen()) log('menu-close', { why: how })
  menu.close(why)
}

// 干活中每秒重发一次悬停那行：等重试时倒数的秒数自己走（干活那句 0.5 起不带计时）
function syncClock() {
  if (state.mode === 'work') {
    if (!workSince) workSince = Date.now()
    if (workTimer) return
    workTimer = setInterval(() => {
      send('pet:bubble', bubbleOf({ ...state, artifact: artifactName(), elapsed: elapsedText(Date.now() - workSince), said: sayer.current() }))
    }, 1000)
    return
  }
  workSince = 0
  clearInterval(workTimer)
  workTimer = null
}

// 看你：主进程每 120ms 问一次鼠标位置，算出眼睛该挪多少发 pet:near。
// 只在小岛显示着、scene 是 strip 或 expanded、没在拖、没在出场、不是 still、待命中才轮询；
// 偏移取到 0.5 精度，变了才发。still 每回都问系统有点贵，门上 2 秒问一次就够。
let stillCheckedAt = 0
let stillChecked = false
const stillNow = () => Date.now() - stillCheckedAt > 2000
  ? (stillCheckedAt = Date.now(), stillChecked = stillMotion())
  : stillChecked
const nearActive = () => Boolean(pet && !pet.isDestroyed() && pet.isVisible())
  && !dragging && !introBusy && state.mode === 'idle'
  && (scene === 'strip' || scene === 'expanded') && !stillNow()

function apply(event) {
  if (ink.take(event)) return // 任务窗换了 bot：小岛换成它的颜色（./ink.mjs）
  const step = reduce(state, taskOpen() ? { ...event, open: true } : event)
  state = step.state
  if (step.notify) notify(state.notice || state.message)
  syncClock()
  push()
  // 有事不自动冒字：状态变了只改眼神，不自己张开
  if (onStateChange().expand) expand()
  // 用户手头的活干完了：等着的新早报这会儿才亮
  syncNewsDot()
  nearWatch.sync()
  busyWatch?.sync()
}

// 用户点开小岛 / 任务窗打开：做完了、要你看一眼、没干成这三种收回去，回待命
function resetHeld() {
  const next = clearHeld(state)
  if (next === state) return false
  state = next
  push()
  syncClock()
  return true
}

// 窗子跟着样子改大小
function targetBounds() {
  const work = area()
  // 接文件：小岛自己往两边长开，跟冒一行一样宽的长法，高度不变（任务窗开着也不往下挡）
  if (scene === 'tray') return expandedBounds(rest, dropWidth(), work)
  if (scene === 'line') {
    const width = theme.lineWidth
    // 全屏程序把任务栏也盖住了：把手挂在整块屏的顶边（任务栏在上面时工作区从 56 起，挂在那就悬在画面中间）
    return { ...topStrip(rest.x + (rest.width - width) / 2, work, width, theme.lineHeight), y: homeDisplay().bounds.y }
  }
  if (scene === 'expanded') return expandedBounds(rest, expandedWidth(), work)
  return topStrip(rest.x, work, rest.width, rest.height)
}

function expandedWidth() {
  // 左边表情区 + 空 + 文字区（跟着字走）+ 右边留白；太长封顶 bubbleHardMax
  return bubbleBoxWidth(bubbleWidth)
}

// 接文件时长开多宽：右边那句「松手交给我」按字数估（汉字一个约一个字号宽，加粗多留一点）
function dropWidth() {
  return bubbleBoxWidth(Math.ceil(t('desk.dropHere').length * theme.font * 1.08))
}

// 窗口的开合：长开一次开到位、收窄等页面演完再一次缩（整条岛错位一帧的根治，见 resize.mjs）
const resize = createResize({ getWindow: () => pet, still: stillMotion })

// 场景消息带上这次要长到的宽（页面里 --strip-w 用）：接文件的托有多宽只有这里算得出，
// 干脆每个场景都带过去，页面不用自己再算一份。snap：贴着屏幕边长开（居中长会跳位）
// 和要立刻落位的那一下，页面里不过渡、直接到位。
// 现在的窗口没对着小岛居中（贴边长开时被挡回屏幕里）也算：从那儿居中收窄会先往中间缩、再跳回边上
function scenePayload(next, to, options = {}) {
  const mid = rest.x + rest.width / 2
  const centered = (b) => Math.abs(b.x + b.width / 2 - mid) <= 1 // 留 1px：缩放取整
  const now = pet && !pet.isDestroyed() ? pet.getBounds() : to
  const snap = options.immediate === true || !centered(to) || !centered(now)
  return { scene: next, w: to.width, snap }
}

function applyScene(next, options = {}) {
  const changed = scene !== next
  const before = scene
  scene = next
  const to = targetBounds()
  const payload = scenePayload(next, to, options)
  if (changed) {
    send('pet:scene', payload)
    if (next === 'tray') log('expand', { scene: next })
    else if (before === 'tray') log('collapse', { scene: next })
  }
  // 细线变回来的时候再说一遍层级
  if (next === 'strip' && before === 'line') refreshTop()
  // 窗口：长开一次开到位；收窄（收起、收成细线）等页面里的动画演完再一次缩回去；页面直接到位（snap）的窗口也不等
  const duration = next === 'expanded' ? theme.expandMs : next === 'strip' ? theme.collapseMs : theme.sceneMs
  // 窗口落定再重裁（细线和小条看得见的高不一样；窗口大小没变时 resize 不来）。不能先裁：裁掉的那块连画都不画，收窄的动画会被切掉
  resize.fit(to, options.immediate || payload.snap ? 0 : duration, fitShape)
}

function expand() {
  if (!onExpand(scene).expand) return
  scene = 'expanded'
  const to = targetBounds()
  send('pet:scene', scenePayload(scene, to))
  // 没量过字就先开到跟小岛一样宽的那条；量完（pet:measure）会再开到真宽
  resize.fit(to, theme.expandMs)
}

function collapse() {
  if (!onCollapse(scene).collapse) return
  scene = 'strip'
  const to = targetBounds()
  const payload = scenePayload(scene, to)
  send('pet:scene', payload)
  // 页面里先把岛收窄（CSS），演完窗口再一次缩回去（贴边的直接到位、不等）；任务窗在窗口落定后重摆
  resize.fit(to, payload.snap ? 0 : theme.collapseMs, () => relayoutTask())
}

function showMenu() {
  log('menu-open')
  // 弹失败记一行就算了，别让异常从 IPC 处理里冒到主进程把桌伴带走
  try { menu?.show(cursorPoint()) } catch (error) { log('menu-failed', { error: error?.message || '' }) }
}

// 菜单里点了哪项（置顶切了菜单不收，别的菜单先收了再做，见 ./menu.mjs 的 pick）
function menuAct(id) {
  const onTop = topper ? topper.onTop : true
  log('menu', id === 'onTop' ? { item: id, onTop: !onTop } : { item: id })
  if (id === 'settings') openSettings()
  else if (id === 'onTop') setTop(!onTop)
  else if (id === 'quit') app.quit()
}

// 托盘单击：把小岛叫回最前
function trayClick() {
  const ok = recallIsland('tray-click')
  log('tray', { item: 'click', recalled: ok })
}

// 托盘：图标留着，右键只有「设置」「退出」
function createTray() {
  tray = new Tray(trayIcon())
  tray.setToolTip(t('sidemate'))
  tray.setContextMenu(Menu.buildFromTemplate(trayMenuTemplate({
    onSettings: () => { log('tray', { item: t('menu.settings') }); openSettings() },
    onQuit: () => app.quit(),
  })))
  tray.on('click', trayClick)
}

// 位置记住：下次启动还在那块屏的顶边
// display：那块屏的 id；displayBounds：那份 bounds，id 变了（拔了重插）还找得回来；x：相对那块屏工作区左边的偏移
const placeFile = () => join(app.getPath('userData'), 'pet-place.json')
const loadPlace = () => readPlace(placeFile())

function savePlace() {
  const display = homeDisplay(), work = display.workArea
  writePlace(placeFile(), {
    display: display.id,
    displayBounds: { ...display.bounds },
    x: (rest?.x ?? work.x) - work.x,
    onTop: topper ? topper.onTop : true,
  })
}

// 「置顶」的选择：跟位置记在同一个文件里
function saveTop(onTop) {
  const saved = loadPlace() || {}
  writePlace(placeFile(), { ...saved, onTop })
}

// 勾上/不勾：小岛自己改层级，任务窗跟着
function setTop(onTop) {
  if (!topper) return
  topper.set(onTop)
  setTaskTop(onTop)
}

// 只留看得见的那块接点击：透明无边框窗会被 Windows 垫高一截（要 30 实得 36，100% 缩放时 71），那截透明但还接点击，
// 正好压在任务窗顶边上（任务窗贴着看得见的小条垂下来），点任务窗顶边会打到小岛。setShape 把那截裁掉，点那儿就落到底下的窗上。
// 12-11 以前靠任务窗每 500ms 往最前抢层级顶着，压住了别的置顶窗、没勾置顶也一下下跳出来
function fitShape() {
  if (!pet || pet.isDestroyed() || typeof pet.setShape !== 'function') return
  try {
    const box = pet.getContentBounds()
    const height = Math.max(1, Math.round(visibleStripHeight(box.height, theme.height, scene, theme.lineHeight)))
    pet.setShape([{ x: 0, y: 0, width: Math.max(1, Math.round(box.width)), height }])
  } catch { /* 裁不了就照整窗接点击 */ }
}

// 再说一遍层级：别的置顶窗一被激活就会把小岛压下去
function refreshTop() {
  if (!topper) return
  // 叫回小岛时临时置顶着：这时别按用户勾的来，否则刚提到前面又被压回去
  if (tempTop) {
    if (pet && !pet.isDestroyed()) applyOnTop(pet, true)
    return
  }
  topper.apply()
}

// 把小岛叫回最前：
// 被别的窗盖住的、收成细线的，都叫得回来；不改用户勾的「置顶」，不抢焦点
function recallIsland(from) {
  if (!pet || pet.isDestroyed()) return false
  if (!recaller) return false
  const result = recaller.recall()
  log('recall', { from, ...result })
  return true
}

function createWindow() {
  const saved = loadPlace()
  topper = createOnTop({
    initial: onTopFromPlace(saved),
    persist: saveTop,
    getWindows: () => (pet && !pet.isDestroyed() ? [pet] : []),
  })
  const middle = process.env.SIDEMATE_PET_AT === 'center'
  // 存过就照存的放（哪块屏、那块屏顶边的哪个 x）；那块屏不在了回主屏顶边正中
  const spot = middle ? null : restorePlace(saved, screen, theme.island)
  const work = middle ? screen.getPrimaryDisplay().workArea : spot.area
  const x = middle
    ? Math.round(work.x + (work.width - theme.island) / 2)
    : spot.x
  const y = middle ? Math.round(work.y + (work.height - theme.height) / 2) : work.y
  rest = { x, y, width: theme.island, height: theme.height }
  pet = new BrowserWindow({
    width: theme.island, height: theme.height, x, y,
    frame: false, transparent: true, resizable: false,
    maximizable: false, minimizable: false, fullscreenable: false, alwaysOnTop: topper.onTop,
    skipTaskbar: true, hasShadow: false, show: false, backgroundColor: '#00000000',
    webPreferences: { preload: join(dir, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  })
  pet.loadFile(join(dir, 'pet.html'))
  stack.setIsland(() => pet)
  // 建窗时只说了要不要置顶，层级在这儿补上
  refreshTop()
  pet.once('ready-to-show', () => { pet.showInactive(); refreshTop() })
  setIslandWindow(pet.getNativeWindowHandle())
  // 窗口大小一变（开合、换小岛大小那档、换缩放）就照看得见的那块重裁一遍
  pet.on('resize', fitShape)
  fitShape()
  // 别的置顶窗一被激活，小岛就被压下去：窗口自己动的时候再说一遍层级
  pet.on('focus', refreshTop)
  // 露脸：页面里的定时器重新排，看你的轮询也重新开
  pet.on('show', () => { refreshTop(); send('pet:shown', { shown: true }); nearWatch.sync(); busyWatch?.sync() })
  log('start', { bounds: pet.getBounds(), scene })
}

// 首次运行的小岛出场：
// 小岛放到顶边正中，从顶边上方 30px 滑到贴顶，320ms，出来曲线；
// 滑的时候眼睛往上看，落定眨一下换睁眼；停 0.3 秒冒一行「你好，我是桌伴」；
// 停 6 秒或鼠标离开就收回。只放这一次。
export function playIntro() {
  if (!pet) return Promise.resolve()
  if (introBusy) return introBusy.promise
  const gen = ++introGen
  let resolve
  const promise = new Promise((done) => { resolve = done })
  introBusy = { promise, resolve, gen }
  clearIntroTimers()
  const still = stillMotion()
  const work = area()
  // 首次运行只有这一次：小岛放到顶边正中，不管用户之前把它挪到哪
  rest = { x: centerX(work, theme.island), y: work.y, width: theme.island, height: theme.height }
  scene = 'strip'
  introPhase = 'slide'
  send('pet:scene', scenePayload(scene, targetBounds()))
  const top = targetBounds()
  // 页面还没好就先等一下，别把出场动画丢了
  whenReady(gen, () => {
    // 兜底已经把那一行冒出来的话，就别再滑一次
    if (!introAlive(gen, introGen, introBusy)) return
    if (still) {
      // 关了「显示动画」：直接出现在贴顶、冒一行的那一帧
      pet.setBounds(top)
      introPhase = 'land'
      send('pet:intro', { phase: 'line', text: INTRO_LINE })
      return
    }
    // 从顶边上方 30px 滑到贴顶
    pet.setBounds({ ...top, y: top.y + introTiming.fromOffset })
    send('pet:intro', { phase: 'slide' })
    resize.slide(top, introTiming.slideMs, easeOut)
    introTimers.push(setTimeout(() => {
      if (!introAlive(gen, introGen, introBusy)) return
      introPhase = 'land'
      send('pet:intro', { phase: 'land' })
      // 落定后停 0.3 秒再冒那一行
      introTimers.push(setTimeout(() => {
        if (!introAlive(gen, introGen, introBusy)) return
        send('pet:intro', { phase: 'line', text: INTRO_LINE })
      }, introTiming.pauseMs))
    }, introTiming.slideMs))
  })
  // 页面没回话也别把设置页吊着
  introTimers.push(setTimeout(() => showIntroLine(gen), introTiming.slideMs + introTiming.pauseMs + 2000))
  return promise
}

// 冒那一行：小岛张开，字最后 120ms 淡入。promise 到这就 resolve，不等 6 秒
function showIntroLine(gen, tries = 0) {
  if (!introAlive(gen, introGen, introBusy)) return
  // 正在接文件就先等着，别把「松手交给我」顶掉
  if (scene === 'tray' && tries < 40) {
    introTimers.push(setTimeout(() => showIntroLine(gen, tries + 1), 100))
    return
  }
  if (scene === 'strip') expand()
  introPhase = 'hold'
  finishIntro(gen)
  // 停 6 秒就收回；鼠标离开也收回（见 pet:leave）
  introTimers.push(setTimeout(() => {
    if (scene === 'expanded') collapse()
    introPhase = 'idle'
  }, introTiming.holdMs))
}

function whenReady(gen, cb) {
  if (rendererReady) { cb(); return }
  const timer = setTimeout(function poll() {
    if (!introAlive(gen, introGen, introBusy)) return
    if (!rendererReady) { introTimers.push(setTimeout(poll, 50)); return }
    cb()
  }, 50)
  introTimers.push(timer)
}

function clearIntroTimers() {
  for (const timer of introTimers) clearTimeout(timer)
  introTimers = []
}

function finishIntro(gen) {
  if (!introBusy || introBusy.gen !== gen) return
  const resolve = introBusy.resolve
  introBusy = null
  resolve()
  nearWatch.sync()
}

// 全屏程序盖住顶边时收成一条细线
function startWatch() {
  if (process.env.SIDEMATE_PET_NO_FULLSCREEN === '1') return
  stopWatch = watchForeground((rect) => {
    if (!pet || dragging || introBusy) return
    let display
    try { display = screen.getDisplayNearestPoint({ x: rest.x, y: rest.y }) } catch { return }
    const covered = coversDisplay(rect, display.bounds)
    if (covered && scene !== 'line') {
      if (Date.now() < lineHoldUntil) return
      applyScene('line')
      log('line', { rect })
      return
    }
    if (!covered && scene === 'line') applyScene('strip')
  })
}

function bind() {
  ipcMain.handle('pet:ready', () => {
    rendererReady = true
    const artifact = artifactName()
    return {
      still: stillMotion(),
      // 页面里那套尺寸跟着这个字号算（含小岛大小那档）；不在两边各存一份
      font: theme.font,
      mode: state.mode,
      message: state.message,
      phase: state.phase || '',
      scene,
      news: newsDot,
      busy: Boolean(busyWatch?.busy),
      bubble: bubbleOf({ ...state, artifact, news: newsDot, said: sayer.current() }),
      ink: ink.current(), // 小岛的颜色（./ink.mjs）
    }
  })
  ipcMain.on('pet:jank', (_event, payload) => {
    // 卡了一下（小岛动画掉帧）：只记状态，不记用户内容
    log('jank', {
      gapMs: Math.round(Number(payload?.gapMs) || 0),
      pose: String(payload?.pose ?? ''),
      mode: String(payload?.mode ?? ''),
      sleep: String(payload?.sleep ?? ''),
      waking: payload?.waking === true,
      scene: String(payload?.scene ?? ''),
    })
  })
  ipcMain.on('pet:hover', () => {
    // 鼠标进小岛时顺手记一次前台（盯前台 700ms 才问一次：Alt+Tab 完马上右键，菜单收起会还给上一个程序）
    try { readForeground(readyUser32()) } catch { /* 问不到就用盯前台记的 */ }
    if (introBusy) return
    if (scene === 'line') {
      // 细线被碰一下就变回来
      lineHoldUntil = Date.now() + 10000
      applyScene('strip')
      return
    }
    if (scene !== 'strip') return
    clearTimeout(leaveTimer)
    if (hoverTimer) return
    // 鼠标停 0.3 秒才冒一行
    hoverTimer = setTimeout(() => {
      hoverTimer = null
      if (onHover(scene, theme.hoverMs, theme.hoverMs).expand) expand()
    }, theme.hoverMs)
  })
  ipcMain.on('pet:leave', () => {
    clearTimeout(hoverTimer)
    hoverTimer = null
    clearTimeout(leaveTimer)
    leaveTimer = setTimeout(() => { leaveTimer = null; collapse() }, theme.leaveMs)
  })
  ipcMain.on('pet:measure', (_event, payload) => {
    // 页面量好那一行发过来的是一个数（也认 { width }）
    const raw = payload && typeof payload === 'object' ? payload.width : payload
    const width = Math.round(Number(raw))
    if (!Number.isFinite(width) || width === bubbleWidth) return
    bubbleWidth = width
    // 已经张开了就跟着改宽度，一改完字就放得下；别一边拉宽一边裁字
    if (scene === 'expanded') resize.set(targetBounds())
  })
  ipcMain.on('pet:drag-start', () => {
    // 小岛被拖走：菜单收了（拖着别还前台，见 ./menu.mjs 的 keep）
    shutMenu('drag')
    if (scene === 'tray' || introBusy) return
    dragging = true
    const point = cursorPoint()
    // 拖动只有吸顶一种样子：张着的先收回小条再拖。
    // 收回时小条居中对着鼠标：别把在张开那块上按下的偏移（可能两三百 px）
    // 带给 112 宽的小条，不然小条一收就往左跳
    grab = dragGrab(scene, point, pet.getBounds(), theme.island)
    if (scene !== 'strip') {
      scene = 'strip'
      send('pet:scene', scenePayload(scene, targetBounds()))
    }
    clearInterval(dragTimer)
    dragTimer = setInterval(tickDrag, 16)
  })
  ipcMain.on('pet:drag-end', () => {
    if (!dragging) return
    dragging = false
    clearInterval(dragTimer)
    const point = cursorPoint()
    const work = displayAt(screen, point).workArea
    const next = dragBounds(point, grab, { work, island: theme.island })
    scene = 'strip'
    rest = { ...rest, x: next.x, y: next.y }
    send('pet:scene', scenePayload(scene, targetBounds()))
    // 拖完了：小岛落定，任务窗跟着重摆一次（拖动中不重摆，免得一路抖）
    resize.set(targetBounds())
    relayoutTask()
    grab = null
    savePlace()
    log('drag-end', { bounds: pet.getBounds(), scene })
    nearWatch.sync()
  })
  ipcMain.on('pet:drag-enter', () => {
    // 出场滑下来那一下别抢；滑完了拖文件照常接
    if (introPhase === 'slide') return
    const next = dropScene(scene)
    if (!next) return
    // 收成细线的时候也要张开接文件：不然从桌面拖过来落点只剩 64×4
    if (scene === 'line') {
      lineHoldUntil = Date.now() + 10000
      log('line-open', { scene })
    }
    // 接文件·期待：先弹一下等 250ms 再长开接文件（still 不弹不等，立刻长开）
    expectTray.enter()
  })
  ipcMain.on('pet:drag-leave', () => {
    // 期待的 250ms 里拖走了：取消，不张托
    expectTray.leave()
    clearTimeout(leaveTimer)
    leaveTimer = setTimeout(() => {
      leaveTimer = null
      if (scene === 'tray') applyScene('strip', { immediate: true })
    }, theme.leaveMs)
  })
  ipcMain.on('pet:drop', (_event, payload) => {
    clearTimeout(leaveTimer)
    // 期待的 250ms 里松手了：托不等了，文件直接照松手处理，不能丢
    expectTray.drop()
    const paths = Array.isArray(payload?.paths) ? payload.paths.filter((one) => typeof one === 'string' && one) : []
    const images = Array.isArray(payload?.images) ? payload.images : []
    const bounds = pet.getBounds()
    const at = payload?.at || { x: 0, y: 0 }
    log('drop', { paths, images: images.length, at, bounds })
    applyScene('strip')
    const took = petDrop({ openTask, clearAsk: resetHeld, paths, images })
    // 收下了就说清给了谁：冒一句「交给了{名字}」，几秒后收回
    const name = partnerName()
    if (took && name) sayer.say(t('island.gaveTo', { name }))
  })
  // 点小岛：任务窗开着就收起来，收起不到半秒的别再弹出来
  ipcMain.on('pet:click', () => {
    // 菜单开着时按在小岛上把菜单收了：这一下只算收菜单（跟原生菜单一样），不开关任务窗
    if (menu?.justDismissed()) { log('click', { what: 'menu-dismissed' }); return }
    // 停在做完了 / 要你看一眼 / 没干成：把那一轮交给任务窗，打开就切到那条对话（可能在后台，不是眼前这条）
    const held = heldTask(state)
    const what = petClick({
      toggle: () => toggleTask(held),
      clearAsk: resetHeld,
      // 红点亮着：点一下去开新闻 bot，不走开关任务窗
      news: newsDot,
      openNews: () => newsOpen(),
      // 小岛被点那一下：缩到 0.96 再弹回
      press: () => pressIsland({ send, still: stillMotion, scale: theme.pressScale, downMs: theme.pressDownMs, backMs: theme.pressBackMs }),
    })
    log('click', { what })
  })
  ipcMain.on('pet:menu', showMenu)
  ipcMain.on('pet:action', (_event, payload) => {
    const id = typeof payload === 'string' ? payload : payload?.id
    log('action', { id })
    // 通行证退出了的「重新登录」开通行证页；配置类的错的「去设置」开模型页（不再落到默认的用量页）
    if (id === 'settings' || id === 'pass') openSettings(id === 'pass' ? 'user' : 'models')
  })
  // 页面量好那一行、准备好了：这时才把小岛张开
  ipcMain.on('pet:intro-line', () => {
    if (!introBusy) return
    showIntroLine(introBusy.gen)
  })
}

// 拖动：小岛只贴顶边，左右跟着鼠标走；鼠标在哪块屏就贴那块屏的顶边，拖多低都不离顶
function tickDrag() {
  if (!pet) return
  const point = cursorPoint()
  const work = displayAt(screen, point).workArea
  const next = dragBounds(point, grab, { work, island: theme.island })
  rest = { ...rest, x: next.x, y: next.y }
  resize.set(targetBounds())
}

// 小岛大小那档变了：沿用字号那套把整套尺寸按比例重算（窗口、眼睛、冒的那行字、红点），
// 还是吸在屏顶、横向中心不跑；位置重存，任务窗垂下来跟着对（它每次现算小岛的位置）
// 换小岛大小时按这个中心摆：窗口坐标取整，每换一次按取整后的中心算会一点点往右漂（来回切几次偏几像素）
let scaleCenter = null

function applyIslandScale(scale) {
  applyFont(BASE.font * scale)
  if (!pet || pet.isDestroyed() || !rest) return
  const work = area()
  const now = rest.x + rest.width / 2
  // 中间没被拖走（差不到 1 像素）就接着用上次那个没取整的中心
  const center = scaleCenter !== null && Math.abs(scaleCenter - now) < 1 ? scaleCenter : now
  scaleCenter = center
  rest = topStrip(center - theme.island / 2, work, theme.island, theme.height)
  const to = targetBounds()
  // 页面里整套尺寸跟着换，条一落到位不过渡：窗口也一次摆到位
  send('pet:layout', { font: theme.font, w: to.width })
  resize.set(to)
  // 小岛大小变了：小岛的位置和高度都变了，任务窗跟着重摆（缝 0）
  relayoutTask()
  savePlace()
}

export function startPet(options) {
  openTask = options.openTask
  if (typeof options.toggleTask === 'function') toggleTask = options.toggleTask
  openSettings = options.openSettings ?? (() => {})
  if (typeof options.isBusy === 'function') busyOf = options.isBusy
  if (typeof options.openNews === 'function') newsOpen = options.openNews
  if (typeof options.taskOpen === 'function') taskOpen = options.taskOpen
  if (typeof options.setTaskTop === 'function') setTaskTop = options.setTaskTop
  if (typeof options.raiseTask === 'function') raiseTask = options.raiseTask
  if (typeof options.relayoutTask === 'function') relayoutTask = options.relayoutTask
  logFile = process.env.SIDEMATE_PET_LOG || dataPaths().petLog
  // 看你：鼠标每 120ms 问一次，算好眼睛的偏移发 pet:near（条件不满足自己停）
  nearWatch = watchNear({
    getCursor: () => screen.getCursorScreenPoint(),
    getBounds: () => pet.getBounds(),
    active: nearActive,
    send: (plan) => send('pet:near', plan),
  })
  // 忙不忙：小岛看得见时每 2 秒采一次整机 CPU，高位连续 10 秒算忙，变了才发 pet:busy
  busyWatch = watchBusy({
    sample: () => cpus(),
    active: () => Boolean(pet && !pet.isDestroyed() && pet.isVisible()),
    send: (payload) => send('pet:busy', payload),
  })
  // 接文件·期待：张托前先弹一下那一摊（决定在 expect.mjs）
  expectTray = createExpect({
    send,
    still: stillMotion,
    openTray: () => { if (dropScene(scene)) applyScene('tray') },
    log,
  })
  bind()
  // 小岛大小：设置里存的那档先算进去（不在档位里当标准）；换了档才重算重摆——
// 字号那档跟小岛没关系，别把小岛白白动一下
  applyIslandScale(currentDisplay().islandScale)
  let islandNow = theme.font
  stopScaleWatch = onDisplay(({ islandScale }) => {
    if (BASE.font * islandScale === islandNow) return
    islandNow = BASE.font * islandScale
    applyIslandScale(islandScale)
  })
  createWindow()
  // 右键菜单：自己画的小窗挂在小岛名下；收起时前台怎么交接在 ./menu.mjs
  menu = createPetMenu({
    view: createMenuView({ owner: () => pet, onPick: (id) => menu.pick(id), onDismiss: (why) => shutMenu(why), onBlur: (how) => shutMenu('blur', how), user32: readyUser32, log }),
    items: () => petMenuItems({ onTop: topper ? topper.onTop : true }),
    act: menuAct,
    island: () => pet,
    user32: readyUser32,
    before: lastFrontWindow,
    keep: () => dragging,
  })
  // 叫回小岛的一摊
  recaller = createRecaller({
    getScene: () => scene,
    // 细线变回小条：走正常的场景切换，动画和层级都照旧
    setScene: (next) => applyScene(next),
    // 露脸但不抢焦点：用户正在打字的窗口不该失焦
    showWindow: () => { if (pet && !pet.isDestroyed()) pet.showInactive() },
    // 提到前面（也不抢焦点）
    // 右键菜单开着的时候不往最前面提，免得盖住菜单
    raiseWindow: () => { if (!menuOpen()) pet.moveTop() },
    // 用户勾没勾「置顶」：只读，不改
    getOnTop: () => (topper ? topper.onTop : true),
    // 临时置顶只动窗上的层级，不动存着的勾选
    setWindowTop: (value) => {
      tempTop = !!value
      if (pet && !pet.isDestroyed()) applyOnTop(pet, value)
    },
    // 任务窗开着就跟着到前面
    showTask: () => raiseTask(),
  })
  // 任务窗跟着小岛：先把存着的选择给它
  setTaskTop(topper.onTop)
  createTray()
  startWatch()
  // 测试钩子：托盘那一套在没有真人的机器上也能驱动
  stopHook = startTestHook({
    'tray-click': trayClick,
    // 测试时把「置顶」关掉：走的是菜单那一项，存的值也跟着改
    'on-top-off': () => { setTop(false); log('test-hook', { action: 'on-top-off' }) },
    'on-top-on': () => { setTop(true); log('test-hook', { action: 'on-top-on' }) },
    // 测试时把指针位置钉住：拖动靠真鼠标动，自动化测试不动真鼠标
    'fake-cursor': (payload) => { fakeCursor = payload?.x != null ? { x: Math.round(payload.x), y: Math.round(payload.y) } : null; log('test-hook', { action: 'fake-cursor', fakeCursor }) },
  })
  // 退出前收摊（定时器、托盘）：放在 'will-quit'——问话框开着的时候别收，点了「先不退」小岛还在
  app.on('will-quit', () => {
    clearInterval(dragTimer)
    resize.stop()
    clearInterval(workTimer)
    clearIntroTimers()
    stopScaleWatch()
    nearWatch.stop()
    busyWatch?.stop()
    expectTray.stop()
    stopWatch?.()
    stopHook?.()
    tray?.destroy()
    log('quit')
  })
  // 任务窗挂在小岛下面 8px 用：每次现算小岛在屏幕上的位置。拿「看得见的小条」的底边，
  // 不拿主题里的尺寸也不拿窗口的 contentBounds——透明无边框窗在有的缩放底下会被 Windows
  // 垫高（要 30 实得 36，100% 缩放时垫到 71），底色只画主题那么高，垫出来的那一截是透明的：
  // 照窗口的底边摆，任务窗会低一截，跟小条中间裂开一条缝。
  // 细线状态也一样：墨色只画那根线那么高（theme.lineHeight），下面透明，底边按那根线算。
  const anchor = () => {
    if (pet && !pet.isDestroyed()) {
      const box = pet.getContentBounds()
      const height = visibleStripHeight(box.height, theme.height, scene, theme.lineHeight)
      return { x: box.x, y: box.y, width: box.width, height }
    }
    return { x: rest?.x ?? 0, y: rest?.y ?? 0, width: theme.island, height: theme.height }
  }
  // clearHeld：任务窗打开了，小岛那三种状态收回去，回待命
  // refreshTop：任务窗收起来了，小岛再说一遍层级
  // newsAlert(pending)：新闻 bot 有后台做完了还没回来看的东西（主进程照任务窗对话表算好传进来），这边管红点什么时候亮
  // closeMenu：任务窗弹出来了，右键菜单开着就收（不还前台，任务窗要焦点）
  return { ingest: apply, playIntro, getState: () => state, anchor, clearHeld: resetHeld, refreshTop, newsAlert: setNewsAlert, closeMenu: () => shutMenu('task'), log }
}

// 有没看的来了 / 都看完了：亮不亮红点在这里定（正在干活的等活干完）
function setNewsAlert(pending) {
  newsPending = pending === true
  syncNewsDot()
}
