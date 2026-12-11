// 窗口叠放：设置、预览要在聊天窗上一层。
// 从上往下：设置 / 预览 / 首次运行这些「前窗」→ 任务窗（聊天窗）→ 小岛 → 别的程序。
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

  function setTask(get) { task = get }
  function setIsland(get) { island = get }
  function visibleFronts() { return fronts.filter(shown) }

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
    if (!visibleFronts().length) {
      win.moveTop()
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

  return { setTask, setIsland, addFront, liftFronts, raiseTask, visibleFronts }
}

// 主进程一份：小岛、任务窗、设置、预览、首次运行都往这儿登记
export const stack = createStack()
