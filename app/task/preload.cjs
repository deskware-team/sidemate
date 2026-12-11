// 任务窗的桥，下面这些通道：task:ready 拿当前视图，task:view 收主进程推来的新视图，
// task:act 发用户的动作，task:drop 发拖进来的文件（路径用 webUtils 取，Electron 32 起没有 File.path），
// task:paste 发贴进来的图片 / 长文字，task:restore 改回文字（取回存下来的那一段），
// task:thumb 拿小签缩略图，task:open-chip 点气泡里的小块（开工作区里的那份拷贝，主进程核路径；拷贝清掉了、原件还在的开原件），
// task:chip-origin 问灰着的那块原件还在不在，
// task:drag-out 从产出卡里把文件拖出去（主进程起系统拖拽），task:drag-prep 按下产出卡时先问好这种文件的图标，
// task:drag-end 拖完了主进程说一声，
// task:height 发拖底边把手的指针（高度怎么算在主进程），
// task:link 让主进程用系统浏览器开回话里的链接（主进程再核一遍协议），
// task:history-list 拿历史对话的列表（能搜能筛，按天分好组），task:history-open 打开一条历史对话，
// task:history-page 主进程叫页面打开「全部对话」整页（右键新闻订阅里「更多」，带着筛哪个主题），
// task:hide 收起任务窗（页面里按 Esc，弹层都没开的时候），
// task:card-menu 成品卡上点右键，弹系统原生菜单（主进程弹，页面只发路径），
// task:chart-menu 图上点右键，弹系统原生菜单（另存为图片 / 复制图片），
// task:chart-export 主进程让页面把那张图导成 PNG，task:chart-image 页面把导好的 PNG 交回来。
// task:image 核对话里图片的地址（本地文件得在工作区里），task:image-menu 图上点右键弹菜单。
// task:composing 输入框里正在用输入法组字（开始、结束各说一声）：这段时间主进程不把任务窗往最前面提，免得盖住候选框。
// task:browser-view / -takeover / -input / -text 右边面板「浏览器」页：要画面、人接管、接管时的输入；
// task:browser-frame / -state 主进程推过来的一帧画面、现在的状态（地址、宿主起着没有、接管没有）。

const { contextBridge, ipcRenderer, webUtils } = require('electron')

contextBridge.exposeInMainWorld('task', {
  ready: () => ipcRenderer.invoke('task:ready'),
  onView: (fn) => ipcRenderer.on('task:view', (_event, view) => fn(view)),
  onAnim: (fn) => ipcRenderer.on('task:anim', (_event, kind) => fn(kind)),
  act: (action) => ipcRenderer.send('task:act', action),
  height: (payload) => ipcRenderer.send('task:height', payload),
  pathOf: (file) => webUtils.getPathForFile(file),
  drop: (paths) => ipcRenderer.send('task:drop', { paths }),
  pasteImages: (list) => ipcRenderer.send('task:paste', { images: list }),
  pasteText: (text) => ipcRenderer.send('task:paste', { text }),
  restore: (path) => ipcRenderer.invoke('task:restore', { path }),
  thumb: (path) => ipcRenderer.invoke('task:thumb', { path }),
  openChip: (path) => ipcRenderer.invoke('task:open-chip', { path }),
  chipOrigin: (path) => ipcRenderer.invoke('task:chip-origin', { path }),
  dragOut: (path) => ipcRenderer.send('task:drag-out', { path }),
  dragPrep: (path) => ipcRenderer.send('task:drag-prep', { path }),
  onDragEnd: (fn) => ipcRenderer.on('task:drag-end', () => fn()),
  openLink: (url) => ipcRenderer.send('task:link', url),
  historyList: (payload) => ipcRenderer.invoke('task:history-list', payload),
  historyOpen: (id) => ipcRenderer.invoke('task:history-open', { id }),
  onHistoryPage: (fn) => ipcRenderer.on('task:history-page', (_event, page) => fn(page)),
  hide: () => ipcRenderer.send('task:hide'),
  cardMenu: (path) => ipcRenderer.send('task:card-menu', { path }),
  chartMenu: (payload) => ipcRenderer.send('task:chart-menu', { kind: payload?.kind, title: payload?.title }),
  onChartExport: (fn) => ipcRenderer.on('task:chart-export', (_event, payload) => fn(payload)),
  chartImage: (payload) => ipcRenderer.invoke('task:chart-image', { action: payload?.action, dataUrl: payload?.dataUrl }),
  image: (url) => ipcRenderer.invoke('task:image', { url }),
  imageMenu: (payload) => ipcRenderer.send('task:image-menu', payload),
  composing: (on) => ipcRenderer.send('task:composing', Boolean(on)),
  // 右边面板「浏览器」那一页：要不要画面、接管、接管时的鼠标键盘和打的字；主进程推画面和状态（地址、起着没有、接管没有）
  browserView: (on, maxWidth) => ipcRenderer.send('task:browser-view', { on: Boolean(on), maxWidth }),
  // hide：不是点了「交还」，是面板收了、换页签了（不算登好了）
  browserTakeover: (on, hide = false) => ipcRenderer.send('task:browser-takeover', { on: Boolean(on), hide: hide === true }),
  browserInput: (event) => ipcRenderer.send('task:browser-input', { event }),
  browserText: (text) => ipcRenderer.send('task:browser-text', { text }),
  onBrowserFrame: (fn) => ipcRenderer.on('task:browser-frame', (_event, frame) => fn(frame)),
  onBrowserState: (fn) => ipcRenderer.on('task:browser-state', (_event, state) => fn(state)),
  // 右边面板里预览一份文件时，留给预览页的那块在哪、多大（CSS 像素；主进程把预览页贴上去）
})
