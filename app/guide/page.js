// 新手引导的卡：主进程推来这一步写什么、箭头朝哪；两个按钮和 Esc 交回主进程
const $ = (id) => document.getElementById(id)
// 不能叫 guide：桥挂在 window.guide 上，顶层再声明同名的会整个脚本报错不跑
const bridge = window.guide

function render(card) {
  $('title').textContent = card.title
  $('body').textContent = card.body
  $('next').textContent = card.next
  $('skip').textContent = card.skip
  $('skip').hidden = !card.skip
  document.body.dataset.arrow = card.arrow
  document.body.style.setProperty('--arrow-at', `${card.arrowAt}px`)
  // 字数不同卡就不一样高：量好告诉主进程，窗口跟着改高
  requestAnimationFrame(() => bridge.size(Math.ceil($('wrap').getBoundingClientRect().height)))
}

$('next').addEventListener('click', () => bridge.next())
$('skip').addEventListener('click', () => bridge.skip())
addEventListener('keydown', (event) => { if (event.key === 'Escape') bridge.skip() })
bridge.onCard(render)
bridge.ready()
