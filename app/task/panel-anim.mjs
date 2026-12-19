// 面板垂下来 / 往上收：页面第一帧是收起状态，壳说一声才垂下来。
// 动画本体是页面里的 CSS（win-drop / win-up），这里只管什么时候落定：
// 放完了（animationend 或 finish）就落定；
// 窗被别的窗压着时页面会被判成看不见，这段动画的时间线会停住，等不到 animationend ——
// 到点（ANIM_FALLBACK_MS）也当它放完了：面板照落定的样子摆好，
// 免得卡在 enter / leave（任务窗露着，页面一片空白）。
// 纯逻辑，不引 node:，页面和 node --test 都能用。

import { animStep } from './anim.mjs'

export const ANIM_FALLBACK_MS = 600

// 默认计时器包一层箭头函数（12-16 查出来的鬼窗根因）：页面里 window.setTimeout 不能挂在别的对象上调用
//（{ setTimeout }.setTimeout(…) 在 Chromium 里抛「Illegal invocation」，Node 里不抛，所以测试一直过）。
// 以前每次开合都在这儿抛：兜底的 600ms 从来没设上，任务窗开合时正好被压着，面板就卡在半截（系统窗露着、内容空白）
const PAGE_TIMERS = { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (id) => clearTimeout(id) }

export function createPanelAnim({ panel, reduce = () => false, timers = PAGE_TIMERS } = {}) {
  let anim = null // 现在这段动画
  let dir = '' // 这段动画的方向：'in' 往下拉开、'out' 往上收
  let fallback = null

  const clearFallback = () => {
    if (fallback !== null) timers.clearTimeout(fallback)
    fallback = null
  }

  // 停掉现在这段（不改落定的样子）
  const stop = () => {
    clearFallback()
    if (!anim) return
    const done = anim
    anim = null
    dir = ''
    try { done.cancel() } catch { /* 停不了就算了 */ }
  }

  // 落定：收起 = closed，展开 = 什么也不加
  const settle = (way) => {
    stop()
    panel.classList.remove('enter', 'leave')
    panel.classList.toggle('closed', way === 'out')
  }

  // 兜底：动画冻住了（页面被判成看不见）等不到放完，到点也落定
  const armFallback = (current) => {
    clearFallback()
    fallback = timers.setTimeout(() => {
      fallback = null
      if (anim === current) settle(dir)
    }, ANIM_FALLBACK_MS)
  }

  const play = (kind) => {
    const way = kind === 'in' ? 'in' : 'out'
    // 关了「显示动画」：直接出现 / 直接消失，不动
    if (reduce()) {
      settle(way)
      return
    }
    const step = animStep(anim ? { state: anim.playState, dir } : null, way)
    // 已经在走这个方向：不重放
    if (step === 'keep') return
    // 反方向：倒着走，从当前位置接着走
    if (step === 'reverse') {
      anim.reverse()
      dir = way
      armFallback(anim)
      return
    }
    // 新的一段：先摆好起点，再放
    stop()
    panel.classList.remove('enter', 'leave', 'closed')
    void panel.offsetHeight
    panel.classList.add(way === 'in' ? 'enter' : 'leave')
    const name = way === 'in' ? 'win-drop' : 'win-up'
    const running = panel.getAnimations
      ? panel.getAnimations().find((one) => one.animationName === name && one.playState === 'running')
      : null
    if (!running) { settle(way); return }
    anim = running
    dir = way
    running.addEventListener('finish', () => { if (anim === running) settle(dir) })
    armFallback(running)
  }

  // CSS 动画放完：落定
  panel.addEventListener('animationend', (event) => {
    if (event.target !== panel) return
    if (event.animationName !== 'win-drop' && event.animationName !== 'win-up') return
    if (!dir) return
    settle(dir)
  })

  return { play }
}
