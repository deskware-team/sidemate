// bot 的内置浏览器单开一个窗口看（0.5 起）：能拉大、能最大化、能拖到另一块屏；看着的时候只出画面，
// 在画面上按下鼠标、滚滚轮、按键、打字，或者在地址栏回车，就算你在操作（它先等着），点「好了」交还。
// 右边抽屉里只留一行「正在看哪个网页」和一个「打开」；画面只往这个窗口送。
// 画面、接管、输入、页签、地址栏那一套在 ./side-browser-ipc.mjs（照旧），这里只管窗口：开、关、往哪送、认谁发来的。
// 窗口：系统标题栏藏起来、只留右上角三个系统按钮（titleBarOverlay），顶上那一条页面自己画（能拖窗）。
// 对话窗只在点小岛时收，点进这个窗口不会把对话收起来，可以左边说、右边看。

import { BrowserWindow, screen } from 'electron'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { t } from '../copy/copy.mjs'
import { stack } from '../main/stack.mjs'
import { wireSideBrowser } from './side-browser-ipc.mjs'

const dir = dirname(fileURLToPath(import.meta.url))
// 默认大小：网页按 1280 宽渲，这个大小看得清字；最小也别小于抽屉以前那么点
const SIZE = { width: 1100, height: 760 }
const MIN = { width: 640, height: 480 }

// taskWin()：对话窗（抽屉那一行要知道地址，状态也送它一份）；bot(id)：{ name, color }；其余照 wireSideBrowser
export function wireBrowserWindow({ ipcMain, hosts, currentBot, bot = () => null, taskWin = () => null, flagOf, flagDir, onHandBack, iconPath = '', log = () => {} }) {
  let win = null
  let last = null // 这次开过的窗口在哪、多大：关了再开放回原处
  const alive = (one) => Boolean(one) && !one.isDestroyed()

  const side = wireSideBrowser({
    ipcMain,
    // 只认这个窗口发来的（要画面、接管、接管时的输入）
    mine: (event) => alive(win) && event.sender === win.webContents,
    // 画面只送这个窗口；状态（地址、标题、起着没有）对话窗也送一份，抽屉那一行用
    send: (channel, payload) => {
      if (alive(win)) win.webContents.send(channel, payload)
      if (channel === 'task:browser-state' && alive(taskWin())) taskWin().webContents.send(channel, payload)
    },
    hosts, currentBot, flagOf, flagDir, onHandBack, log,
  })

  // 第一次开：摆在对话窗旁边（右边放得下放右边，不然放左边）；开过的放回原处
  function bounds() {
    if (last) return last
    const task = alive(taskWin()) ? taskWin().getBounds() : null
    const area = (task ? screen.getDisplayMatching(task) : screen.getPrimaryDisplay()).workArea
    const width = Math.min(SIZE.width, area.width)
    const height = Math.min(SIZE.height, area.height)
    let x = area.x + Math.round((area.width - width) / 2)
    const y = area.y + Math.round((area.height - height) / 2)
    if (task) {
      if (task.x + task.width + width <= area.x + area.width) x = task.x + task.width
      else if (task.x - width >= area.x) x = task.x - width
    }
    return { x, y, width, height }
  }

  // 告诉页面看哪个 bot（名字、颜色给顶上那一条），页面自己去要画面
  function init(id) {
    const info = bot(id) || {}
    win.setTitle(t('browserWin.title', { name: info.name || '' }))
    win.webContents.send('browser:init', {
      bot: id, name: info.name || '', color: info.color || '',
      labels: { browserIdle: t('side.browserIdle'), takingOver: t('side.takingOver'), done: t('side.done'), addressHint: t('side.addressHint'), newTab: t('side.newTab'), closeTab: t('side.closeTab'), zoomOut: t('side.zoomOut'), zoomIn: t('side.zoomIn'), zoomReset: t('side.zoomReset') },
    })
  }

  // 不给 url 就跟原来一样只开窗；给了（网页卡点开）：先过地址栏那套判断，
  // 有网址相同的一页就切过去，没有就新开一页打开它
  function open({ url } = {}) {
    const id = currentBot()
    if (!id) return false
    const go = url ? () => side.openUrl(id, url) : null
    if (alive(win)) {
      init(id)
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
      go?.()
      return true
    }
    win = new BrowserWindow({
      ...bounds(),
      minWidth: MIN.width, minHeight: MIN.height,
      show: false, resizable: true, maximizable: true, autoHideMenuBar: true,
      titleBarStyle: 'hidden', titleBarOverlay: { color: '#f5f1e8', symbolColor: '#22201c', height: 40 },
      backgroundColor: '#f5f1e8', title: t('browserWin.title', { name: '' }), icon: iconPath || undefined,
      webPreferences: { preload: join(dir, 'browser-preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
    })
    win.webContents.on('will-navigate', (event) => event.preventDefault())
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    // 跟任务窗平级（app/main/stack.mjs，12-16 P0）：谁被点到谁在前，置顶跟着任务窗
    stack.addPeer(win)
    win.once('ready-to-show', () => win.show())
    win.webContents.once('did-finish-load', () => { init(id); go?.() })
    // 最小化、藏起来：停画面；还原、露出来：接着要（12-16 「最小化再点开就卡死」）
    win.on('minimize', () => side.pause(true))
    win.on('hide', () => side.pause(true))
    win.on('restore', () => side.pause(false))
    win.on('show', () => { if (!win.isMinimized()) side.pause(false) })
    const keep = () => { if (alive(win) && !win.isMaximized() && !win.isMinimized()) last = win.getBounds() }
    win.on('resize', keep)
    win.on('move', keep)
    // 关窗：不看了就只停画面；正在操作就走交还（含替人说「登好了」，在 side-browser-ipc 里）
    win.on('closed', () => { win = null; side.close() })
    win.loadFile(join(dir, 'browser.html'))
    return true
  }

  return {
    // 开窗看：open() 只开窗；open({ url }) 开窗并切到 / 新开那一页（网页卡用）
    open,
    // 「要登录」卡上点了「我来登录」：开这个窗口、人接管
    take() {
      open()
      return side.take()
    },
    stop() {
      side.stop()
      if (alive(win)) win.close()
    },
    // 用户在对话里跟这个伙伴说话了：接管着就算交还（窗口不关）
    free: (botId) => side.free(botId),
  }
}
