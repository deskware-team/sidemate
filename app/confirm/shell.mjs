// 桌伴自己画的问话框（12-15）：退出前问一声、另存为没成说一声，都用它，不用系统那个灰框（用户：要跟桌伴一个样子）。
// 样子跟卸载前那一问（app/uninstall）一套：纸色底、没有系统标题栏、右上角圆形关闭、按钮靠右。
// 接口照 electron dialog.showMessageBox 的一小块：showMessageBox([parent,] { type, title, message, detail, buttons, defaultId, cancelId })
// → Promise<{ response }>。调用处（app/task/quit-guard.mjs 这些）照旧拿一个 dialog 对象，测试照旧塞假的。
// 摆什么在 ./spec.mjs（纯函数）；页面量好自己多高再显示，不留空白、不切字。

import { BrowserWindow, ipcMain, screen } from 'electron'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { iconPath } from '../assets/icon.mjs'
import { specOf } from './spec.mjs'

const dir = dirname(fileURLToPath(import.meta.url))
const WIDTH = 420
const MIN_HEIGHT = 120
const MAX_HEIGHT = 480

const open = new Map() // 页面（webContents 编号）→ { spec, finish, fit }
let wired = false

function wire() {
  if (wired) return
  wired = true
  ipcMain.handle('confirm:spec', (event) => open.get(event.sender.id)?.spec || null)
  ipcMain.handle('confirm:size', (event, height) => { open.get(event.sender.id)?.fit(height) })
  ipcMain.handle('confirm:answer', (event, index) => { open.get(event.sender.id)?.finish(index) })
}

// 挂在哪个窗口上：给了、还在、看得见才挂（模态、摆在它正中）；不然自己居中、压在最上面
const ownerOf = (parent) => (parent && typeof parent.isDestroyed === 'function' && !parent.isDestroyed() && parent.isVisible() ? parent : null)

function placeOver(win, owner, height) {
  if (!owner) { win.center(); return }
  const box = owner.getBounds()
  const area = screen.getDisplayMatching(box).workArea
  const x = Math.round(box.x + (box.width - WIDTH) / 2)
  const y = Math.round(box.y + (box.height - height) / 3)
  win.setPosition(Math.min(Math.max(x, area.x), area.x + area.width - WIDTH), Math.min(Math.max(y, area.y), area.y + area.height - height))
}

export function showMessageBox(...args) {
  const [parent, options] = args.length > 1 ? args : [null, args[0]]
  wire()
  const spec = specOf(options)
  const owner = ownerOf(parent)
  return new Promise((resolve) => {
    const win = new BrowserWindow({
      width: WIDTH,
      height: MIN_HEIGHT,
      useContentSize: true,
      show: false,
      frame: false,
      // 12-15 用户：窗外不要阴影（无边框窗默认带系统阴影，hasShadow 管不了，只有 thickFrame: false 去得掉）。
      // 12-16 用户：又要圆角。系统画的圆角会把阴影带回来（实测，DWM 圆角偏好怎么配都带），所以窗口透明、圆角页面自己画（page.css 末尾，跟任务窗一样）
      transparent: true,
      hasShadow: false,
      thickFrame: false,
      resizable: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      ...(owner ? { parent: owner, modal: true, skipTaskbar: true } : { alwaysOnTop: true, center: true }),
      autoHideMenuBar: true,
      backgroundColor: '#00000000',
      title: spec.title || spec.message,
      icon: iconPath,
      webPreferences: {
        preload: join(dir, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    })
    const id = win.webContents.id
    let settled = false
    const reveal = () => {
      if (settled || win.isDestroyed() || win.isVisible()) return
      win.show()
      win.focus()
    }
    const finish = (index) => {
      if (settled) return
      settled = true
      open.delete(id)
      const picked = spec.buttons.some((one) => one.index === index) ? index : spec.cancel
      resolve({ response: picked })
      if (!win.isDestroyed()) win.close()
    }
    const fit = (height) => {
      if (settled || win.isDestroyed()) return
      const h = Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.ceil(Number(height) || MIN_HEIGHT)))
      win.setContentSize(WIDTH, h)
      placeOver(win, owner, h)
      reveal()
    }
    open.set(id, { spec, finish, fit })
    // 关掉（右上角 ×、Alt+F4、主窗口带着关了）：算点了「不」的那个
    win.on('closed', () => finish(spec.cancel))
    win.webContents.on('will-navigate', (event) => event.preventDefault())
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.loadFile(join(dir, 'page.html'))
    // 页面一直没报高度（出了岔子）：一秒后照默认高度摆出来，别让人干等一个看不见的框
    setTimeout(() => { if (!settled && !win.isDestroyed() && !win.isVisible()) { placeOver(win, owner, MIN_HEIGHT); reveal() } }, 1000)
  })
}

// 跟 electron 的 dialog 同一个形状：只有 showMessageBox
export const inAppDialog = Object.freeze({ showMessageBox })
