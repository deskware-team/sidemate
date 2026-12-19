// 退出前问一声：还有伙伴在干活时，退出去之前先弹个问话框问用户。
// 框是桌伴自己画的（app/confirm，12-15 起不用系统灰框），形状跟 electron 的 dialog.showMessageBox 一样，由外面传进来。
// 只给主进程用；问什么、说什么在 ./quit-ask.mjs（纯函数，测得到）。
// 系统关机、注销不问：那时候也问不了，session-end 来了就当系统要收，直接退。
//
// 别的收尾（关常驻进程、收定时器、收托盘）都挂在 'will-quit' 上，不挂 'before-quit'：
// 'before-quit' 问话框还开着的时候别的监听照样跑，活先被收掉了，点了「先不退」也救不回来。
// 'will-quit' 只在真要退的时候才来（问话框被挡下的时候它不来）。
//
// app、dialog 由外面传进来（主进程那儿的 electron）：这里不引 electron，测得到。

import { t } from '../copy/copy.mjs'
import { quitAsk } from './quit-ask.mjs'

// busy：在干的对话（[{ name, text }]）；win：任务窗（不在了就把对话框挂在它上面）；onQuit：真的要退的时候收摊
export function guardQuit({ busy, win, onQuit, app, dialog }) {
  let quitting = false // 用户点了退出，或者系统要收（关机注销）：不再问
  let asked = false // 问过了，等用户答
  let closed = false // 收摊只做一次
  const finish = () => {
    if (closed) return
    closed = true
    onQuit()
  }
  app.on('session-end', () => { quitting = true })
  app.on('before-quit', (event) => {
    if (quitting) { finish(); return } // 真的要退了：收摊
    const ask = quitAsk(busy())
    if (!ask) { finish(); return } // 没有活：直接退
    event.preventDefault() // 问话框开着：这回不退
    if (asked) return
    asked = true
    const options = { type: 'warning', title: t('menu.quit'), message: ask.text, buttons: [ask.yes, ask.no], defaultId: 1, cancelId: 1, noLink: true }
    const one = typeof win === 'function' ? win() : win
    const parent = one && !one.isDestroyed() && one.isVisible() ? one : null
    void dialog.showMessageBox(...(parent ? [parent, options] : [options])).then(({ response }) => {
      asked = false
      if (response !== 0) return // 先不退：什么都没动过，活还在跑
      quitting = true
      app.quit() // 再走一次 before-quit：那时候才收摊
    }).catch(() => { asked = false })
  })
}
