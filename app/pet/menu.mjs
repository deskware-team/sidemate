// 小岛右键菜单（不碰 Electron，好单测）。
// 设置 · 置顶 ·（分隔）· 退出。没有「最近」：以前的对话在任务窗的历史里找。
// 「新闻」12-11 去掉：新闻是左边头像栏里的一个伙伴，有新的小岛自己亮红点、点小岛就开到它，菜单里不再单列。
// 「新任务」12-11 去掉：0.5 伙伴的对话一直接着，它只是把任务窗打开（跟点小岛一样），叫「新任务」让人以为能另开一段（r10）。
// 0.5 起不用 Windows 原生菜单（「置顶」那个勾让整列字往右偏），自己画一个小窗：页面在 ./menu/，
// 窗口那一层在 ./menu/shell.mjs；这里放菜单里有什么、摆在哪、开收时前台怎么交接。
//
// 「置顶」是右边一个小开关：开着小岛一直压在别的窗口上面，关了就跟普通窗口一样会被盖住。

import { t } from '../copy/copy.mjs'

// 托盘右键菜单的模板（不碰 Electron，好单测）：设置 · 退出。托盘还是原生菜单
export function trayMenuTemplate(options = {}) {
  const {
    onSettings = () => {},
    onQuit = () => {},
  } = options
  return [{ label: t('menu.settings'), click: onSettings }, { label: t('menu.quit'), click: onQuit }]
}

// 菜单里的几项，交给页面去画。say 是读屏念的（置顶开没开）；空的就念 label
export function petMenuItems(options = {}) {
  const { onTop = true } = options
  const items = []
  items.push({ id: 'settings', label: t('menu.settings') })
  items.push({ id: 'onTop', label: t('menu.onTop'), toggle: true, on: !!onTop, say: t(onTop ? 'menu.onTopOn' : 'menu.onTopOff') })
  items.push({ id: 'sep' })
  items.push({ id: 'quit', label: t('menu.quit') })
  return items
}

// 尺寸（CSS 像素，字号标准档）：跟 ./menu/page.css 对上。
// 面板宽 148、上下各留 4、一行 32、分隔线那一格 9（线 1 + 上下各 4）；
// 窗比面板大一圈给阴影（--shadow-pop 往下偏 8、糊 24）：上 10、左右 18、下 28（再往外阴影淡到看不出，截掉不显边）
export const MENU = Object.freeze({ width: 148, pad: 4, row: 32, sep: 9, top: 10, side: 18, bottom: 28 })

// 面板多高（CSS 像素）
export function panelHeight(items) {
  const seps = items.filter((one) => one.id === 'sep').length
  return MENU.pad * 2 + (items.length - seps) * MENU.row + seps * MENU.sep
}

// 菜单窗摆在哪（都是屏幕的逻辑坐标，跟 screen.getCursorScreenPoint 一套）：
// 面板左上角贴着鼠标；右边放不下就翻到鼠标左边，下边放不下就翻到鼠标上面（跟原生菜单一样），
// 再不行就贴着鼠标那块屏的工作区边往里收，不出屏。scale 是字号档位（页面跟着 zoom 放大）。
// 窗口比面板大出来的那圈是透明的阴影余量，可以伸出屏外。
export function menuBounds({ cursor, items, scale = 1, work }) {
  const s = Number(scale) > 0 ? Number(scale) : 1
  const width = Math.round(MENU.width * s)
  const height = Math.round(panelHeight(items) * s)
  const right = work.x + work.width
  const bottom = work.y + work.height
  let x = Math.round(cursor.x)
  let y = Math.round(cursor.y)
  if (x + width > right) x -= width
  if (y + height > bottom) y -= height
  x = Math.max(work.x, Math.min(x, right - width))
  y = Math.max(work.y, Math.min(y, bottom - height))
  const top = Math.round(MENU.top * s)
  const side = Math.round(MENU.side * s)
  return { x: x - side, y: y - top, width: width + side * 2, height: height + top + Math.round(MENU.bottom * s) }
}

// 菜单开着时盯鼠标：在菜单窗外面新按下一键就算点了外面（onOutside）。
// 平时菜单窗失焦（blur）就收了；可万一菜单窗没拿到前台（Windows 不让后台程序抢前台，比如不是真鼠标弹的），
// 点外面它收不到 blur、会一直挂着，这里兜底。down()：现在有没有键按着（../foreground.mjs 的 mouseDown），
// inside()：鼠标在不在菜单窗里（窗里的按键页面自己管）。开盯时已经按着的不算，松开再按才算
export function watchOutsidePress({ down, inside, onOutside, every = 30, timer = { set: setInterval, clear: clearInterval } }) {
  let was = true
  const tick = () => {
    let now = false
    try { now = down() === true } catch { now = false }
    if (now && !was && !inside()) onOutside()
    was = now
  }
  tick()
  const id = timer.set(tick, every)
  id?.unref?.()
  return () => timer.clear(id)
}

// 开收这一摊，前台交接照原生菜单那时候的意思：
// 小岛平时不占着前台。真鼠标右键按下那一下 Windows 把小岛叫到了前台，菜单窗弹出来拿走焦点（好接键盘）；
// 收起来要把前台还给弹菜单前那个程序（user32 直接叫回来，Windows 上光 blur 还不回去）。
// before：弹之前在前台的窗口——壳传 ./foreground.mjs 的 lastFrontWindow（右键那一下再问前台问到的是小岛自己）；
// 没有就现问（小岛不在前台时）。
// 怎么收的（close 的 why）：
//   esc / outside（Esc、点了菜单窗四周透明的那圈）：先把前台还回去再藏窗——藏一个有焦点的窗，Windows 会把前台随手交给别人
//   blur（点了别的窗口、小岛）：前台已经跟着那一下走了；停在小岛上（点的是小岛）过一会儿才还
//   pick（点了开窗的那一项：设置）：新窗要拿焦点，不还；task（任务窗弹出来了）、drag（拖小岛）也不还
// keep：这会儿别还（拖着小岛）。点外面收起时按在小岛上的那一下不算点小岛（justDismissed，跟原生菜单一样被吃掉）。
// view：{ show(items, cursor), update(items), hide() }（./menu/shell.mjs）；act(id)：点了哪项去做（壳里接）
export function createPetMenu(options = {}) {
  const {
    view, act = () => {}, items = () => [],
    island = () => null, user32 = () => null, before = () => null,
    keep = () => false, later = setTimeout, now = Date.now,
  } = options
  let open = false
  let front = null
  let hadFocus = false
  let dismissedAt = -Infinity

  const focused = (win) => Boolean(win) && !win.isDestroyed?.() && win.isFocused?.() === true

  // 把前台交回弹菜单前那个窗口；交不回去、小岛又本来不在前台，就让小岛自己让开
  function giveBack() {
    let back = false
    try { back = Boolean(front) && user32()?.activate(front) === true } catch { back = false }
    const pet = island()
    if (!back && !hadFocus && focused(pet)) pet.blur()
    return back
  }

  // 收了以后再看一眼：前台还停在小岛上（点的是小岛、或者藏窗时 Windows 交给了小岛）才还
  function settle() {
    if (open || keep() || (hadFocus && !front)) return
    if (focused(island())) giveBack()
  }

  function show(cursor) {
    if (!open) {
      const pet = island()
      hadFocus = focused(pet)
      front = before() ?? null
      try { if (!front && !hadFocus) front = user32()?.getForegroundWindow() ?? null } catch { front = null }
    }
    open = true
    try {
      view.show(items(), cursor)
    } catch (error) {
      // 菜单没弹出来：别算开着，小岛也别占着前台
      close('stuck')
      throw error
    }
  }

  function close(why = 'blur') {
    if (!open) return false
    open = false
    // stuck：菜单窗一直没画出来（../menu/shell.mjs），跟 Esc 一样把前台还回去
    if (why === 'esc' || why === 'outside' || why === 'stuck') {
      const back = !(hadFocus && !front) && giveBack()
      view.hide()
      if (!back) later(settle, 150)
      return true
    }
    view.hide()
    if (why === 'blur') {
      dismissedAt = now()
      later(settle, 150)
    }
    return true
  }

  // 点了一项：置顶切了菜单不收（看得到切过去了），别的先收再做（任务窗露脸时菜单已经不算开着，提得上来）
  function pick(id) {
    if (!open) return
    if (id === 'onTop') {
      act(id)
      view.update(items())
      return
    }
    close('pick')
    act(id)
  }

  return {
    show,
    close,
    pick,
    isOpen: () => open,
    // 点外面把菜单收了的那一下按在小岛上：松手的「点小岛」别再开关任务窗
    justDismissed: (ms = 400) => now() - dismissedAt < ms,
  }
}
