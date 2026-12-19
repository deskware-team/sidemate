// 窗口叠放（12-16 P0「任务窗和浏览器窗抢谁在前」重定的分层）：
//   最上：首次运行这类「前窗」（必须先回答的），压在任务窗上面；
//   平级：任务窗、浏览器窗、预览窗、设置窗——谁被点到（或刚被用户点「打开」）谁在前，程序不替人抢；
//         置顶跟着任务窗：任务窗露着且置顶，它们也置顶（同一级）；任务窗收起或不置顶，它们是普通窗；
//   小岛跟任务窗不重叠，照旧。后台的事（模型开网页、做完文件、来消息）不把窗往前提。
// 以前浏览器、预览、设置也算「前窗」：点任务窗时它们被摆回任务窗上面，任务窗永远上不去，两边来回闪。
// 下面是「前窗」原来那套说明：
// 从上往下：首次运行这些「前窗」→ 任务窗（聊天窗）→ 小岛 → 别的程序。
// Windows 上置顶窗永远压着普通窗：任务窗勾着「置顶」时，普通的设置窗再怎么激活也在它下面。
// 所以任务窗露着的时候，前窗跟着临时置顶，并且每次任务窗往前提之后，把前窗摆回它上面一层；
// 任务窗收起来，前窗退回普通窗，不压着用户别的程序。
// 任务窗往前提（露脸、被点到、小岛叫回）时，前窗露着就只提到小岛上面，不越过前窗。12-11 起不定期抢了。
// 这一层只碰传进来的窗对象（isVisible / setAlwaysOnTop / moveAbove…），拿假的窗就能测。

import { ON_TOP_LEVEL } from '../pet/on-top.mjs'

const alive = (w) => Boolean(w) && !(typeof w.isDestroyed === 'function' && w.isDestroyed())
const shown = (w) => alive(w) && w.isVisible() && !(typeof w.isMinimized === 'function' && w.isMinimized())

export function createStack() {
  let task = () => null
  let island = () => null
  // 最近激活的排最后：摆的时候先摆它，它就在最上面
  const fronts = []
  // 平级窗（浏览器、预览、设置）；lastActive：任务窗和平级窗里最后被激活 / 提前的那一扇
  const peers = []
  let lastActive = null

  function setTask(get) { task = get }
  function setIsland(get) { island = get }
  function visibleFronts() { return fronts.filter(shown) }

  // 平级窗的置顶跟着任务窗：任务窗露着且置顶 → 它们也置顶；不然普通窗。不动它们谁前谁后——
  // 只是 Windows 改置顶时会把窗挪到那一档最前，改过以后把最后被激活的那一扇再提回最前，顺序就不乱
  function syncPeers() {
    const t = task()
    const top = shown(t) && t.isAlwaysOnTop()
    let changed = false
    for (const p of peers) {
      if (!shown(p)) continue
      try {
        if (p.isAlwaysOnTop() === top) continue
        if (top) p.setAlwaysOnTop(true, ON_TOP_LEVEL)
        else p.setAlwaysOnTop(false)
        changed = true
      } catch { /* 摆不上下回再说 */ }
    }
    if (changed && shown(lastActive)) { try { lastActive.moveTop() } catch { /* 下回再说 */ } }
  }

  // 前窗摆到任务窗上面一层。任务窗没露着：前窗退回普通窗
  function liftFronts() {
    const t = task()
    const live = shown(t)
    const top = live && t.isAlwaysOnTop()
    for (const f of [...fronts].reverse()) {
      if (!shown(f)) continue
      try {
        if (f.isAlwaysOnTop() !== top) {
          if (top) f.setAlwaysOnTop(true, ON_TOP_LEVEL)
          else f.setAlwaysOnTop(false)
        }
        if (live) f.moveAbove(t.getMediaSourceId())
      } catch { /* 摆不上下回再说 */ }
    }
  }

  // 任务窗往前提：没有前窗露着照旧提到最前；有的话只提到小岛上面，再把前窗摆回去。
  // 小岛和任务窗置顶状态不一样时（任务窗临时置顶、小岛没勾）不用 moveAbove：
  // 摆到普通窗后面会让置顶窗丢掉置顶，任务窗本来就在小岛上面
  function raiseTask(win) {
    if (!alive(win)) return false
    // 任务窗被点到 / 被叫到前面：它是最后被激活的；平级窗的置顶先跟上（改过会把任务窗提回最前），不把它们摆回任务窗上面
    lastActive = win
    syncPeers()
    if (!visibleFronts().length) {
      win.moveTop()
      return true
    }
    // 前窗、平级窗都露着：任务窗先到最前（越过平级窗），再把前窗摆回它上面
    if (peers.some(shown)) {
      win.moveTop()
      liftFronts()
      return true
    }
    const isl = island()
    if (alive(isl) && isl.isAlwaysOnTop() === win.isAlwaysOnTop()) win.moveAbove(isl.getMediaSourceId())
    liftFronts()
    return true
  }

  function addFront(win) {
    if (!alive(win)) return
    const bump = () => {
      const at = fronts.indexOf(win)
      if (at >= 0) fronts.splice(at, 1)
      fronts.push(win)
      liftFronts()
    }
    fronts.push(win)
    win.on('show', bump)
    win.on('focus', bump)
    win.on('closed', () => {
      const at = fronts.indexOf(win)
      if (at >= 0) fronts.splice(at, 1)
    })
  }

  // 平级窗：露脸、被点到就是最后被激活的（系统已经把它放到最前），置顶跟着任务窗
  function addPeer(win) {
    if (!alive(win)) return
    peers.push(win)
    const bump = () => { lastActive = win; syncPeers() }
    win.on('show', bump)
    win.on('focus', bump)
    win.on('closed', () => {
      const at = peers.indexOf(win)
      if (at >= 0) peers.splice(at, 1)
      if (lastActive === win) lastActive = null
    })
  }

  // 任务窗收起、临时置顶过了：前窗摆回去，平级窗的置顶跟上
  function sync() {
    liftFronts()
    syncPeers()
  }

  return { setTask, setIsland, addFront, addPeer, liftFronts: sync, raiseTask, visibleFronts }
}

// 主进程一份：小岛、任务窗、设置、预览、首次运行都往这儿登记
export const stack = createStack()
