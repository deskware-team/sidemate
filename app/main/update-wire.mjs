// 自动更新接到桌伴上（逻辑在 ./updater.mjs）：一个下载器，主进程的每天同步、「关于」页、退出都用它。
// 安装包放 <数据根>\updates\；下载走 electron 的 net.fetch（跟着系统代理）；下好了弹一次系统通知，点了打开「设置 · 关于」。
import { app, net, Notification } from 'electron'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { iconPath } from '../assets/icon.mjs'
import { t } from '../copy/copy.mjs'
import { appRoot } from '../paths.mjs'
import { createUpdater } from './updater.mjs'

let one = null
const listeners = new Set()
// 外面（main.mjs）交进来的：点通知打开「设置 · 关于」、记日志
const hooks = { openAbout: () => {}, log: () => {} }
export function setUpdaterHooks(next = {}) { Object.assign(hooks, next) }

// 「关于」页开着时跟着重画（settings/shell.mjs 订）
export function onUpdaterChange(fn) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export function updater() {
  if (one) return one
  let last = 'idle'
  one = createUpdater({
    dir: join(appRoot(), 'updates'),
    version: app.getVersion(),
    fetchImpl: (url, options) => net.fetch(url, options),
    spawn,
    quit: () => app.quit(),
    log: (event, data) => { try { hooks.log(event, data) } catch { /* 记不了不管 */ } },
    onChange: (state) => {
      for (const fn of listeners) { try { fn(state) } catch { /* 画不了不管 */ } }
      // 这一回刚下好（起来时就已经下好的不弹）：弹一次
      if (state.phase === 'ready' && last === 'downloading' && Notification.isSupported()) {
        const note = new Notification({ title: t('sidemate'), body: t('aboutPage.updateReadyNotice', { version: state.version }), icon: iconPath })
        note.on('click', () => { try { hooks.openAbout() } catch { /* 开不了不管 */ } })
        note.show()
      }
      last = state.phase
    },
  })
  return one
}
