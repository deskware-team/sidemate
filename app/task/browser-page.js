// bot 的浏览器窗口那一页（./browser-window.mjs 开的）：顶上一条是标题栏（它的小脑袋 + 页签 + 「＋」，空白处能拖窗），
// 下面是 ./side-browser.js 那个组件（地址栏，接管时右端「你在操作，它先等着 · 好了」，实时画面；
// 在画面上按下鼠标、滚滚轮、按键、打字，或在地址栏回车就算「你在操作」，点「好了」交还）。页面模块：不引 node: 和 electron。
// 12-16 P0「顶部别占这么宽」：页签挪进标题栏（跟 Chrome 一样），顶上从四行变两行
import { createSideBrowser } from './side-browser.js'

const view = createSideBrowser(window.task)
document.getElementById('bar').append(view.tabs)
document.getElementById('view').append(view.el)

window.task.onBrowserInit((info) => {
  // 名字不占标题栏（窗口标题里有）：停在小脑袋上能看到
  document.getElementById('head').title = info?.name || ''
  if (info?.color) document.body.style.setProperty('--bot-ink', info.color)
  view.show(true, { bot: info?.bot || '', labels: info?.labels || {} })
})
