// 新手引导的卡：一个透明、无边框、置顶的小窗口，跟着小岛（最后一步跟着托盘图标）摆。
// 走到哪步、摆在哪、卡上写什么在 ./steps.mjs；这里只管窗口和事件。
import { BrowserWindow, ipcMain, screen } from 'electron'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { t } from '../copy/copy.mjs'
import { ON_TOP_LEVEL } from '../pet/on-top.mjs'
import { STEPS, CARD_WIDTH, advance, cardOf, placeCard } from './steps.mjs'
import { replayIntro } from '../byok/shell.mjs'

const dir = dirname(fileURLToPath(import.meta.url))
const FOLLOW_MS = 400 // 小岛被拖走、任务窗开合时卡跟着挪

// anchor()：小岛看得见的那一条；trayBounds()：托盘图标；taskBounds()：任务窗（没开回 null）。都是屏幕坐标
// tucked()：小岛因为全屏程序在前台收成了小把手——卡也先藏起来（不然放 PPT、看视频时压在画面上），回来再露
export function createGuide({ anchor, trayBounds, taskBounds, tucked = () => false, log = () => {} }) {
  let win = null
  let index = -1
  let height = 130
  let ready = false
  let sent = ''
  let timer = null

  const live = () => win && !win.isDestroyed()
  const mine = (event) => live() && event.sender === win.webContents
  const safe = (fn) => { try { return fn?.() ?? null } catch { return null } }

  // 现算这一步的卡摆哪、写什么：摆好位置，字或箭头变了才推给页面
  function render() {
    if (!live() || index < 0) return
    if (safe(tucked)) {
      if (win.isVisible()) win.hide()
      return
    }
    const island = safe(anchor)
    if (!island) return
    const lastStep = STEPS[index] === 'tray'
    const tray = lastStep ? safe(trayBounds) : null
    const trayFound = Boolean(tray && tray.width > 0 && tray.height > 0) // 跟 placeCard 同一个判断
    // getDisplayNearestPoint 只收整数（带小数会抛错）
    const at = trayFound ? { x: Math.round(tray.x), y: Math.round(tray.y) } : lastStep ? null : { x: Math.round(island.x + island.width / 2), y: Math.round(island.y) }
    const work = (at ? screen.getDisplayNearestPoint(at) : screen.getPrimaryDisplay()).workArea
    const spot = placeCard({ index, island, tray, task: lastStep ? null : safe(taskBounds), work, height })
    const to = { x: Math.round(spot.x), y: Math.round(spot.y), width: CARD_WIDTH, height: Math.round(height) }
    const now = win.getBounds()
    if (now.x !== to.x || now.y !== to.y || now.height !== to.height) win.setBounds(to)
    if (!ready) return
    // 摆好了再露（不抢焦点：用户可能正在别的程序里）；小把手回来时也从这里露
    if (!win.isVisible()) win.showInactive()
    const card = { ...cardOf(index, t, { trayFound }), arrow: spot.arrow, arrowAt: Math.round(spot.arrowAt) }
    const sig = JSON.stringify(card)
    if (sig === sent) return
    sent = sig
    win.webContents.send('guide:card', card)
  }

  function open() {
    ready = false
    sent = ''
    win = new BrowserWindow({
      width: CARD_WIDTH, height, show: false, frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false,
      resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true,
      webPreferences: { preload: join(dir, 'preload.cjs'), contextIsolation: true, nodeIntegration: false },
    })
    win.setAlwaysOnTop(true, ON_TOP_LEVEL)
    win.webContents.on('will-navigate', (event) => event.preventDefault())
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    // 卡被 Alt+F4 关了：当作跳过，别让引导悬在半截（定时器还在跑、点小岛也不再出卡）
    win.on('closed', () => { win = null; ready = false; stop('closed') })
    win.loadFile(join(dir, 'page.html'))
  }

  // 从第 1 步开始（关于页「再看一遍」；0.5 起小岛出场以后不再自己开）
  function start() {
    index = 0
    sent = ''
    if (!live()) open()
    else render()
    if (!timer) { timer = setInterval(render, FOLLOW_MS); timer.unref?.() }
    log('guide', { step: STEPS[index] })
  }

  function stop(why) {
    if (index < 0) return
    index = -1
    clearInterval(timer)
    timer = null
    if (live()) win.close()
    log('guide', { end: why })
  }

  // 用户点了「下一步」，或者直接点了小岛 / 拖了文件（见 ./steps.mjs 的 advance）
  function go(what) {
    if (index < 0) return
    let next = advance(index, what)
    // 任务窗已经开着（关于页「再看一遍」时常这样）：「点一下会打开任务窗」那步跳过
    if (STEPS[next] === 'click' && safe(taskBounds)) next = advance(next, 'click')
    if (next === index) return
    if (next < 0) { stop('done'); return }
    index = next
    render()
    log('guide', { step: STEPS[index], by: what })
  }

  ipcMain.on('guide:ready', (event) => {
    if (!mine(event)) return
    ready = true
    sent = ''
    render()
  })
  ipcMain.on('guide:size', (event, h) => {
    const n = Number(h)
    if (!mine(event) || !Number.isFinite(n) || n < 40 || n > 400 || Math.abs(n - height) < 1) return
    height = n
    render()
  })
  ipcMain.on('guide:next', (event) => { if (mine(event)) go('next') })
  ipcMain.on('guide:skip', (event) => { if (mine(event)) stop('skip') })
  // 关于页「再看一遍新手引导」：12-11 起放首次运行第三屏「快速使用」那段动画（跟新用户看到的同一套），不再放这四步卡
  ipcMain.on('guide:replay', () => replayIntro())

  return { start, saw: go, stop }
}
