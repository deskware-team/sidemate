// bot 的浏览器窗口那一页（./browser-window.mjs 开的）：顶上一条（它的小脑袋和名字，能拖窗），下面是 ./side-browser.js 那个组件
// （页签、地址栏、实时画面；在画面上按下鼠标、滚滚轮、按键、打字，或在地址栏回车就算「你在操作」，点「好了」交还）。页面模块：不引 node: 和 electron。
import { createSideBrowser } from './side-browser.js'

const view = createSideBrowser(window.task)
document.getElementById('view').append(view.el)

window.task.onBrowserInit((info) => {
  document.getElementById('name').textContent = info?.name || ''
  if (info?.color) document.body.style.setProperty('--bot-ink', info.color)
  view.show(true, { bot: info?.bot || '', labels: info?.labels || {} })
})
