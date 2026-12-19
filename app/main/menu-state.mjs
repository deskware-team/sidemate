// 右键菜单开着没有：开着的时候，任务窗、小岛那些「自己往最前面提」的动作都先停一停，
// 不然会把刚弹出来的右键菜单盖住。
// 小岛的右键菜单、各窗口里的编辑菜单弹出来时都过一下 trackMenu。

let open = 0
// 菜单开着时要做、等收起再做的（afterMenu）
const waiting = []

// 记下这个菜单开、关：菜单弹出前（menu-will-show）加一，收起时（menu-will-close）减一
export function trackMenu(menu) {
  if (!menu || typeof menu.on !== 'function') return menu
  menu.on('menu-will-show', () => { open += 1 })
  menu.on('menu-will-close', () => {
    open = Math.max(0, open - 1)
    if (open) return
    // 收起以后下一拍再做（这一拍菜单还在屏幕上）
    for (const fn of waiting.splice(0)) setTimeout(() => { try { fn() } catch { /* 做不了算了 */ } }, 0)
  })
  return menu
}

// 现在有没有右键菜单开着
export function menuOpen() {
  return open > 0
}

// 没菜单开着就马上做；开着就等收起再做（12-16 x17 P2：小岛菜单里勾「置顶」时菜单还开着，
// 任务窗提层直接跳过，浏览器 / 预览 / 设置窗就没跟着置顶）
export function afterMenu(fn) {
  if (typeof fn !== 'function') return
  if (!open) { fn(); return }
  waiting.push(fn)
}
