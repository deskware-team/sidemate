// 任务栏上的图标（11-28：首次运行、设置窗在任务栏上是 Electron 的图标）。
// 原因：Windows 按程序编号（AppUserModelID）认任务栏上的按钮、记它的图标；开发时跑的 electron.exe 用的也是同一个编号，
// 它的图标（Electron 的原子）就被记成了桌伴的。桌伴的快捷方式上又没写编号，Windows 找不到别的图标可用。
// 两手：开发版换一个编号，记不到正式版头上；每个会在任务栏露面的窗自己说一声用哪个图标（装好的 sidemate.exe 里的那个）。
import { app } from 'electron'
import { t } from '../copy/copy.mjs'

export const APP_ID = app.isPackaged ? 'cn.deskware.sidemate' : 'cn.deskware.sidemate.dev'

export function setAppId() {
  try { app.setAppUserModelId(APP_ID) } catch { /* Windows 通知、任务栏才用得到 */ }
}
// 设置窗、预览窗、首次运行窗：任务栏按钮的图标、右键「固定」以后再开的命令，都写在窗上
export function taskbarIcon(win) {
  if (process.platform !== 'win32' || !win || win.isDestroyed()) return
  try {
    win.setAppDetails({
      appId: APP_ID,
      appIconPath: process.execPath,
      appIconIndex: 0,
      relaunchCommand: app.isPackaged ? `"${process.execPath}"` : '',
      relaunchDisplayName: app.isPackaged ? t('sidemate') : '',
    })
  } catch { /* 设不上就照 Windows 自己找的 */ }
}
