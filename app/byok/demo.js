// 首次运行第三屏「快速使用」的小动画：照官网 /sidemate 那套演示播放器（WEB-100）改成模块，
// 画面在 page.html 里写好，这里只管一步一步播。官网以后换成 0.5 的演示，也用这一份。
//
// 画面（.dm）里每个元素上可以写：
//   data-in / data-out   从第几步露出来、到第几步为止（不写 data-out 就一直在）
//   data-delay           这一步里晚多少毫秒再露
//   data-cls="a:3-5"     第 3 到第 5 步挂上 class a（「a:3-」表示一直挂着），几条用分号隔开
//   data-type / data-clear   第几步把它的字一个个打出来、第几步清掉（字是 paint() 填进去的那句）
//   data-k               鼠标要去的地方（步里写 cur / carry 指它）
// data-steps 一项一步：{g: 第几个步骤, ms: 这一步多长, cur: 鼠标去哪, carry: 带着谁走, click: 到了点一下}。
// 一个步骤（g）对着页面上一个小圆点，「下一步」播下一个步骤。系统开了「减少动态效果」：不播，直接摆成这一步做完的样子。

function all(sel, root) { return Array.from(root.querySelectorAll(sel)) }
function num(el, name, dflt) { return el.hasAttribute(name) ? Number(el.getAttribute(name)) : dflt }

export function createDemo(box, { reduced = false, onEnd = () => {} } = {}) {
  const stage = box.querySelector('.dm')
  const steps = JSON.parse(box.getAttribute('data-steps') || '[]')
  const groups = steps.reduce((n, s) => Math.max(n, s.g + 1), 0)
  const ins = all('[data-in]', stage).map((el) => ({ el, a: num(el, 'data-in', 0), b: num(el, 'data-out', Infinity), d: num(el, 'data-delay', 0) }))
  const cls = all('[data-cls]', stage).map((el) => ({
    el,
    r: el.getAttribute('data-cls').split(';').filter(Boolean).map((part) => {
      const [c, span] = part.split(':')
      const [a, b] = span.split('-')
      return { c, a: Number(a), b: b === '' ? Infinity : Number(b) }
    }),
  }))
  // 要打的字：paint() 已经把那句填进去了，先收起来、清空，播到那一步再一个个打
  const types = all('[data-type]', stage).map((el) => {
    const one = { el, k: num(el, 'data-type', 0), c: num(el, 'data-clear', Infinity), text: el.textContent }
    el.textContent = ''
    return one
  })
  const cursor = stage.querySelector('.dm-cursor')
  let timers = []

  const later = (ms, fn) => { timers.push(setTimeout(fn, ms)) }
  const stop = () => {
    timers.forEach(clearTimeout)
    timers = []
    for (const el of all('.is-typing', stage)) el.classList.remove('is-typing')
  }
  const pick = (name) => (name ? stage.querySelector(`[data-k="${name}"]`) : null)
  const range = (g) => steps.flatMap((s, i) => (s.g === g ? [i] : []))

  // 鼠标尖要去的地方：画面整块缩放过，量出来的屏幕坐标除回画面自己的坐标
  function point(name) {
    const el = pick(name)
    if (!el) return null
    const s = stage.getBoundingClientRect()
    const scale = s.width / stage.offsetWidth || 1
    const r = el.getBoundingClientRect()
    return { x: (r.left - s.left + Math.min(r.width / 2, 40 * scale)) / scale, y: (r.top - s.top + r.height / 2) / scale }
  }

  function moveCursor(step, animate) {
    if (!cursor) return
    for (const el of all('[data-carry]', stage)) { el.style.transform = ''; el.classList.remove('lift') }
    const to = step && step.cur ? point(step.cur) : null
    if (!to) { cursor.classList.remove('on'); return }
    if (!cursor.classList.contains('on') || !animate) {
      // 第一次出来：从右下一点的地方滑过去
      cursor.style.transition = 'none'
      cursor.style.transform = `translate(${to.x + (animate ? 46 : 0)}px,${to.y + (animate ? 58 : 0)}px)`
      void cursor.offsetWidth
      cursor.style.transition = ''
      cursor.classList.add('on')
    }
    cursor.style.transform = `translate(${to.x}px,${to.y}px)`
    if (animate && step.click) {
      later(720, () => { cursor.classList.remove('press'); void cursor.offsetWidth; cursor.classList.add('press') })
    }
    // 带着走的东西（拖文件）跟着鼠标尖；offsetLeft/Top 不受 transform 影响，按原位算该挪多少
    const el = step.carry ? pick(step.carry) : null
    if (el) {
      el.style.transform = `translate(${to.x - el.offsetLeft - 34}px,${to.y - el.offsetTop - 22}px)`
      el.classList.add('lift')
    }
  }

  // 摆成第 p 步做完的样子；animate 时新露出来的带进场动画，这一步要打的字一个个打
  function apply(p, animate) {
    if (!animate) stage.classList.add('is-instant')
    for (const x of ins) {
      const on = p >= x.a && p <= x.b
      const was = x.el.classList.contains('is-on')
      if (on && !was) {
        if (animate && x.a === p && x.d) later(x.d, () => x.el.classList.add('is-on'))
        else x.el.classList.add('is-on')
      } else if (!on && was) {
        x.el.classList.remove('is-on')
      }
    }
    for (const x of cls) for (const r of x.r) x.el.classList.toggle(r.c, p >= r.a && p <= r.b)
    const typing = []
    for (const x of types) {
      x.el.classList.remove('is-typing')
      if (p < x.k || p >= x.c) x.el.textContent = ''
      else if (p > x.k || !animate) x.el.textContent = x.text
      else { x.el.textContent = ''; typing.push(x) }
    }
    if (typing.length) {
      const total = typing.reduce((n, x) => n + x.text.length, 0)
      const per = Math.max(400, (steps[p].ms || 1500) * 0.82) / Math.max(1, total)
      let at = 120
      for (const x of typing) {
        later(at, () => x.el.classList.add('is-typing'))
        for (let i = 1; i <= x.text.length; i++) later(at + i * per, () => { x.el.textContent = x.text.slice(0, i) })
        at += x.text.length * per
        later(at + 60, () => x.el.classList.remove('is-typing'))
      }
    }
    moveCursor(p >= 0 ? steps[p] : null, animate)
    if (!animate) {
      void stage.offsetWidth
      requestAnimationFrame(() => stage.classList.remove('is-instant'))
    }
  }

  // 播第 g 个步骤：先摆成上一个步骤做完的样子，再一步步往下播；播完回调一次
  function play(g) {
    stop()
    const idx = range(g)
    if (!idx.length) return
    if (reduced) { apply(idx[idx.length - 1], false); onEnd(g); return }
    apply(idx[0] - 1, false)
    let at = 80
    for (const i of idx) {
      later(at, () => apply(i, true))
      at += steps[i].ms
    }
    later(at, () => onEnd(g))
  }

  apply(-1, false)
  return { groups, play, stop }
}
