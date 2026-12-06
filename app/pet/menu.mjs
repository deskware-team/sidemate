// 小岛右键菜单的模板（不碰 Electron，好单测）。
// 新闻订阅 › · 新任务 · 设置 · 置顶 ·（分隔）· 退出。没有「最近」：以前的对话在任务窗的历史里找
// 「新闻订阅」排最前，模板由壳现算传进来。
//
// 「置顶」是勾选项：勾上小岛一直压在别的窗口上面，不勾就跟普通窗口一样会被盖住。

import { t } from '../copy/copy.mjs'

// 托盘右键菜单的模板（不碰 Electron，好单测）：设置 · 退出
export function trayMenuTemplate(options = {}) {
  const {
    onSettings = () => {},
    onQuit = () => {},
  } = options
  return [{ label: t('menu.settings'), click: onSettings }, { label: t('menu.quit'), click: onQuit }]
}

// 弹小岛的右键菜单。
// Windows 上原生菜单归它所属的窗口管：所属窗口不是前台时菜单弹不出来
// （pet.log 记了 menu-open，屏幕上却没有菜单就是这个）。小岛平时是不抢焦点的
// （showInactive 起来的），所以弹之前先把它叫到前台，菜单收起来再把前台还回去。
// 菜单弹在鼠标那儿。
// user32：./foreground.mjs 装好的那份（getForegroundWindow / activate），没有就退回 blur。
// before：弹菜单前在前台的窗口。真鼠标右键按下那一下 Windows 就把小岛叫到前台了，这时再问是小岛
// 自己，所以壳传进来盯前台时记下的那个（./foreground.mjs 的 lastFrontWindow）；没传就现问。
// keep：点的菜单项开了窗（任务窗、设置）就回 true——那种窗是现建的，150ms 里多半还没露脸，
// 这时把前台还回去，新窗就拿不到焦点了
export function popupPetMenu(options = {}) {
  const { window, menu, user32 = null, later = setTimeout, keep = () => false } = options
  if (!window || !menu) return
  const wasFocused = typeof window.isFocused === 'function' ? window.isFocused() : false
  // 收菜单时把前台还给它（Windows 上 blur 不会把前台交回去，小岛会一直占着）
  let before = options.before ?? null
  try { if (!before && !wasFocused && user32) before = user32.getForegroundWindow() } catch { before = null }
  if (!wasFocused && typeof window.focus === 'function') window.focus()
  const giveBack = () => {
    let back = false
    try { back = Boolean(before) && user32.activate(before) } catch { back = false }
    if (!back && !wasFocused && typeof window.blur === 'function') window.blur()
  }
  // 菜单真弹出来了没有（先挂上再弹，弹出来那一下可能是同步的）
  let shown = false
  if (typeof menu.on === 'function') menu.on('menu-will-show', () => { shown = true })
  try {
    menu.popup({ window })
  } catch (error) {
    // 菜单没弹出来，小岛也别占着前台
    giveBack()
    throw error
  }
  if (typeof menu.on !== 'function' || (wasFocused && !before)) return
  // Windows 不声不响地没弹出来（不抛错、也不会有 menu-will-close）：过一会儿还没弹出来就把前台还回去
  later(() => { if (!shown && !window.isDestroyed?.() && window.isFocused?.()) giveBack() }, 500)
  // 菜单收起来：小岛把前台还回去（桌伴平时不占着前台）。等一会儿再看：点的菜单项要是开了
  // 设置、任务窗，前台就是那个窗，别动；还停在小岛上（按了 Esc、点了外面、点了「置顶」）才还
  menu.on('menu-will-close', () => {
    later(() => {
      if (keep() || window.isDestroyed?.() || !window.isFocused?.()) return
      giveBack()
    }, 150)
  })
}

export function petMenuTemplate(options = {}) {
  const {
    news = null,
    onTop = true,
    onToggleOnTop = () => {},
    onNewTask = () => {},
    onSettings = () => {},
    onQuit = () => {},
  } = options
  const items = []
  if (news) items.push(news)
  items.push({ label: t('menu.newTask'), click: onNewTask })
  items.push(
    { label: t('menu.settings'), click: onSettings },
    { type: 'checkbox', label: t('menu.onTop'), checked: !!onTop, click: (item) => onToggleOnTop(item && typeof item.checked === 'boolean' ? item.checked : !onTop) },
    { type: 'separator' },
    { label: t('menu.quit'), click: onQuit },
  )
  return items
}
