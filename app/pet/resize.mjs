// 小岛窗口的开合。以前壳里用一个 8ms 的定时器一步步 setBounds 改窗口大小
//（tween.mjs 的 mix），Windows 上偶尔整条岛错位一帧：窗口那一帧还没跟上，
// 页面里的眼睛已经动了。现在窗口大小只在开合那一瞬改一次——
// 长开一次开到展开后的大小；收窄先等页面里的动画（pet.js 用 CSS 过渡把看得见的岛
// 收窄、在窗里居中）演完再一次缩回去。错位那一帧只在逐帧改大小时出，
// 所以出场那一下（只挪位置不改大小）照老办法逐帧挪。

import { mix } from './tween.mjs'

// getWindow：拿小岛那个窗（拿不到或已销毁就什么都不做）
// still：关了「显示动画」吗（关了就不等页面，立刻落位）
// 钟和表从外面注入：测试里塞假的，不用真等
export function createResize({ getWindow, still = () => false, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, setLoop = setInterval, clearLoop = clearInterval }) {
  let shrinkTimer = null // 收窄等页面演完的那个钟
  let slideLoop = null // 出场滑动的那串帧
  const pet = () => {
    const win = getWindow()
    return win && !win.isDestroyed() ? win : null
  }
  const stopShrink = () => {
    if (!shrinkTimer) return
    clearTimer(shrinkTimer)
    shrinkTimer = null
  }
  const stopSlide = () => {
    if (!slideLoop) return
    clearLoop(slideLoop)
    slideLoop = null
  }

  // 摆窗口：比现在宽（长开）一次开到位；比现在窄先等页面里的动画演完再一次缩。
  // 等多久由调用方给（跟页面里那条 CSS 过渡同一个时长）；still 不等。
  function fit(bounds, waitMs, done) {
    stopShrink()
    const win = pet()
    if (!win) return
    const hold = Math.max(0, Number(waitMs) || 0)
    const grow = (bounds.width || 0) >= (win.getBounds().width || 0)
    if (grow || !hold || still()) {
      win.setBounds(bounds)
      done?.()
      return
    }
    shrinkTimer = setTimer(() => {
      shrinkTimer = null
      const win = pet()
      if (win) win.setBounds(bounds)
      done?.()
    }, hold)
  }

  // 一次摆到位，不看宽窄也不等：拖着跟手、量完宽重来、换小岛大小那档都走它
  //（那几下页面里的条也一落到位，见 pet.js 的 setStripWidth）
  function set(bounds) {
    stopShrink()
    const win = pet()
    if (win) win.setBounds(bounds)
  }

  // 出场：从顶边上方滑到贴顶。只挪位置不改大小，一帧一帧挪。
  function slide(to, ms, easing) {
    stopSlide()
    const win = pet()
    if (!win || !ms) return
    const from = win.getBounds()
    const started = now()
    slideLoop = setLoop(() => {
      const win = pet()
      if (!win) {
        stopSlide()
        return
      }
      const t = Math.min(1, (now() - started) / ms)
      win.setBounds(mix(from, to, easing(t)))
      if (t < 1) return
      stopSlide()
      win.setBounds(to)
    }, 8) // Windows 计时器一格 15.6ms：写 16 会隔两格才改一次窗口，写 8 每格都改
  }

  return { fit, set, slide, stop: () => { stopShrink(); stopSlide() } }
}
