// 任务窗侧栏那个位置的预览（0.5，12-08 定稿 ⑪）：伙伴的对话里点成品卡、点侧栏资料里的文件，
// 不另开窗，把预览页那块视图（app/preview/shell.mjs 的 embedPreview）贴在任务窗上，摆在侧栏那一块
// （对话面板右边，四周给阴影留的余量里面，左边让出 1 像素的分隔线）。窗变大小跟着摆；
// 任务窗往上收的时候先藏起来（视图不跟页面的动画走），垂下来动画放完再露。只给主进程用。

import { dropEmbeddedPreview, embedPreview } from '../preview/shell.mjs'
import { SHADOW_BOTTOM, SHADOW_TOP, SHADOW_X, WIDTH } from './window.mjs'

// 垂下来那段动画多长（task.css 的 win-drop），放完再露
const SHOW_AFTER_MS = 260
// 跟侧栏一样的圆角（task.css 的 --radius-win）
const RADIUS = 14

// win()：任务窗；scale()：字号档位；onClose()：预览页里点了 ×、按了 Esc
export function createSidePreview({ win, scale, onClose }) {
  let view = null
  let path = ''
  let timer = null

  function layout() {
    const w = win()
    if (!view || !w || w.isDestroyed()) return
    const s = scale()
    const [width, height] = w.getContentSize()
    const x = Math.round((SHADOW_X + WIDTH) * s) + 1
    view.setBounds({
      x,
      y: Math.round(SHADOW_TOP * s),
      width: Math.max(0, width - x - Math.round(SHADOW_X * s)),
      height: Math.max(0, height - Math.round((SHADOW_TOP + SHADOW_BOTTOM) * s)),
    })
  }

  function drop() {
    clearTimeout(timer)
    const w = win()
    if (view && w && !w.isDestroyed()) {
      try { w.contentView.removeChildView(view) } catch { /* 摘不下来就算了 */ }
    }
    view = null
    path = ''
    dropEmbeddedPreview()
  }

  return {
    // 看这一份（空串 = 收掉、回到侧栏）
    set(next) {
      const file = typeof next === 'string' ? next : ''
      if (!file) { if (view) drop(); return }
      if (file === path && view) return
      const w = win()
      if (!w || w.isDestroyed()) return
      const one = embedPreview(file, '', onClose)
      if (!one) return
      if (one !== view) {
        view = one
        if (typeof view.setBorderRadius === 'function') view.setBorderRadius(Math.round(RADIUS * scale()))
        w.contentView.addChildView(view)
      }
      path = file
      layout()
    },
    layout,
    // 任务窗收起 / 垂下来（task:anim 的 out / in）：收的时候马上藏，垂下来动画放完再露
    anim(kind) {
      clearTimeout(timer)
      if (!view) return
      if (kind === 'out') view.setVisible(false)
      else timer = setTimeout(() => { if (view) { layout(); view.setVisible(true) } }, SHOW_AFTER_MS)
    },
    drop,
  }
}
