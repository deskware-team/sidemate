// 滚动该往哪去：纯函数，页面照着做，好测。
// 离底不超过 GAP：滚到底；超过 GAP：用户自己在往上翻着看，别硬拽。
// force 是「刚发完消息」这种一定要到底的情形。

export const GAP = 80

export function scrollDecision({ distance = 0, force = false } = {}) {
  if (force) return 'bottom'
  const gap = Number(distance) || 0
  return gap > GAP ? 'keep' : 'bottom'
}

// 对话区自己变矮（出错横幅冒出来、一轮收尾时输入框长高、小签多一行）：滚动位置没动，浏览器不发 scroll 事件，
// 最后几行就被盖住了（12-09 测试：回答最后 74-78px 看不见，「回到最新」也不露）。
// 盯着对话区的高：原本贴着底的（stuck() 为真）接着贴底；用户往上翻着看的不动。返回停止盯的函数
export function keepAtBottom(el, stuck) {
  if (typeof ResizeObserver !== 'function' || !el) return () => {}
  const watch = new ResizeObserver(() => { if (stuck()) el.scrollTop = el.scrollHeight })
  watch.observe(el)
  return () => watch.disconnect()
}
