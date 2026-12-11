// 小岛右键菜单的窗（自己画的，代替 Windows 原生菜单；为什么见 ../menu.mjs）。
// 无边框、透明底的小窗，挂在小岛名下（owner：永远压在小岛上面，小岛再说一遍层级也盖不住它）。
// 第一次右键才建，建好就留着（藏起来），下次右键直接摆位置、换内容、露脸。
// 字号跟着设置里的档位走（跟任务窗一样的 zoom），尺寸和位置在 ../menu.mjs 的 menuBounds 算。
// 开着的时候登记到 app/main/menu-state.mjs：任务窗、小岛那些「自己往最前面提」的先停一停，免得盖住菜单。
//
// 跟页面说话（./preload.cjs）：
//   主进程 → 页面  pet-menu:open { seq, items }：页面换好内容回 pet-menu:painted seq，这才露脸
//                 pet-menu:items items：置顶切了，就地改
//                 pet-menu:close seq：页面先把面板藏掉、画一帧，回 pet-menu:cleared seq 再藏窗
//                 （窗藏起来时最后一帧会留着，下次露脸那一下会闪一帧上回的样子）
//   页面 → 主进程  pet-menu:ready / pet-menu:pick id / pet-menu:dismiss 'esc' | 'outside'

import { BrowserWindow, ipcMain, screen } from 'electron'
import { EventEmitter } from 'node:events'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { applyZoomFactor, currentDisplay, onDisplay } from '../../main/display.mjs'
import { trackMenu } from '../../main/menu-state.mjs'
import { setOwnWindow } from '../foreground.mjs'
import { menuBounds, watchOutsidePress } from '../menu.mjs'

const dir = dirname(fileURLToPath(import.meta.url))

// owner：小岛窗；onPick(id) 点了哪项；onDismiss(why) Esc、点了四周透明那圈、页面没回话（stuck）；
// onBlur(how) 菜单窗失焦（blur）、或者在菜单外面按了鼠标（press：菜单窗没拿到前台时靠 user32 认，见 ../menu.mjs 的 watchOutsidePress）
export function createMenuView({ owner, onPick, onDismiss, onBlur, user32 = () => null, log = () => {} }) {
  let win = null
  let ready = false
  let seq = 0
  // 等页面换好内容再露脸的那一次：{ seq, items }
  let pending = null
  let waitTimer = null
  let stopWatch = () => {}
  const tracker = trackMenu(new EventEmitter())
  let tracked = false
  const mark = (on) => {
    if (on === tracked) return
    tracked = on
    tracker.emit(on ? 'menu-will-show' : 'menu-will-close')
  }
  const alive = () => Boolean(win) && !win.isDestroyed()
  const mine = (event) => alive() && event.sender === win.webContents
  const send = (channel, payload) => { if (alive()) win.webContents.send(channel, payload) }

  function create() {
    const parent = owner()
    win = new BrowserWindow({
      width: 1, height: 1, show: false, frame: false, transparent: true, backgroundColor: '#00000000',
      resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
      skipTaskbar: true, hasShadow: false, alwaysOnTop: true,
      ...(parent && !parent.isDestroyed() ? { parent } : {}),
      webPreferences: { preload: join(dir, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
    })
    ready = false
    setOwnWindow(win.getNativeWindowHandle())
    win.on('blur', () => onBlur('blur'))
    win.on('closed', () => { win = null; ready = false; pending = null; stopWatch(); stopWatch = () => {}; mark(false) })
    // 页面挂了：整个扔掉，下次右键重建
    win.webContents.on('render-process-gone', () => { if (alive()) win.destroy() })
    win.webContents.on('will-navigate', (event) => event.preventDefault())
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    applyZoomFactor(win.webContents, currentDisplay().fontScale)
    win.loadFile(join(dir, 'page.html'))
  }

  // Windows 上跨了缩放不一样的两块屏，setBounds 头一下会按原来那块屏的缩放把尺寸算错：不对就再摆一次
  function place(bounds) {
    win.setBounds(bounds)
    const got = win.getBounds()
    if (got.x !== bounds.x || got.y !== bounds.y || got.width !== bounds.width || got.height !== bounds.height) win.setBounds(bounds)
  }

  function reveal(n) {
    if (!pending || pending.seq !== n || !alive()) return
    pending = null
    clearTimeout(waitTimer)
    win.show()
    win.focus()
    win.moveTop()
    const api = user32()
    stopWatch()
    if (api && typeof api.mouseDown === 'function') {
      const inside = () => {
        if (!alive()) return false
        const b = win.getBounds()
        const p = screen.getCursorScreenPoint()
        return p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height
      }
      stopWatch = watchOutsidePress({ down: () => api.mouseDown(), inside, onOutside: () => onBlur('press') })
    }
  }

  function cleared(n) {
    if (n === seq && alive() && !pending) win.hide()
  }

  // 露脸：摆到鼠标那儿、换内容，等页面画好再 show（拿焦点，好接键盘）
  function show(items, cursor) {
    if (!alive()) create()
    mark(true)
    const n = ++seq
    pending = { seq: n, items }
    const work = screen.getDisplayNearestPoint(cursor).workArea
    place(menuBounds({ cursor, items, scale: currentDisplay().fontScale, work }))
    if (ready) send('pet-menu:open', { seq: n, items })
    clearTimeout(waitTimer)
    // 页面一直没回话（第一次建窗要多等一会儿）：别让菜单算一直开着，任务窗会一直提不上来
    waitTimer = setTimeout(() => {
      if (pending?.seq !== n) return
      log('menu-stuck', { ready })
      pending = null
      onDismiss('stuck')
    }, ready ? 1000 : 5000)
  }

  // 置顶切了：页面就地改；任务窗跟着改了层级，菜单再提到最前
  function update(items) {
    send('pet-menu:items', items)
    if (alive() && win.isVisible()) win.moveTop()
  }

  function hide() {
    mark(false)
    clearTimeout(waitTimer)
    stopWatch()
    stopWatch = () => {}
    pending = null
    if (!alive() || !win.isVisible()) return
    const n = ++seq
    send('pet-menu:close', n)
    // 页面没回话也照样藏
    setTimeout(() => cleared(n), 150)
  }

  ipcMain.on('pet-menu:ready', (event) => {
    if (!mine(event)) return
    ready = true
    if (pending) send('pet-menu:open', { seq: pending.seq, items: pending.items })
  })
  ipcMain.on('pet-menu:painted', (event, n) => { if (mine(event)) reveal(n) })
  ipcMain.on('pet-menu:cleared', (event, n) => { if (mine(event)) cleared(n) })
  ipcMain.on('pet-menu:pick', (event, id) => { if (mine(event)) onPick(String(id ?? '')) })
  ipcMain.on('pet-menu:dismiss', (event, why) => { if (mine(event)) onDismiss(why === 'esc' ? 'esc' : 'outside') })
  // 字号档位变了：建好的窗跟着换 zoom（尺寸下次露脸时按新档位算）
  onDisplay(({ fontScale }) => { if (alive()) applyZoomFactor(win.webContents, fontScale) })

  return { show, update, hide }
}
