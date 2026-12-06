// 预览窗的桥：list 拿左栏的两组，show 拿这份文件怎么显示，pages 再要几页（一页一张图的文档），
// sheet 再要大表的一段（哪张表、哪几行），open 用系统程序打开，save-as 另存为，close 关窗（Esc 和右上角那个按钮都走它），
// max 最大化 / 还原（双击顶上那一条）。
// md 里的：image 核一张本地图片（主进程看它在不在任务文件夹里，在才给地址），
// openLink 让主进程用系统浏览器开链接（主进程再核一遍只认 http(s)）。
// onScale：设置里的字号档位变了（页面 zoom 主进程已经放好，页面只管把图折回去不跟字号）。
// find / onFound：Ctrl+F 查找（交给 Chromium 自己的页内查找，结果是第几个、一共几个）。

const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('preview', {
  list: () => ipcRenderer.invoke('preview:list'),
  show: (path) => ipcRenderer.invoke('preview:show', path),
  pages: (path, pages, dpi) => ipcRenderer.invoke('preview:pages', path, pages, dpi),
  sheet: (path, sheet, range) => ipcRenderer.invoke('preview:sheet', path, String(sheet ?? ''), String(range ?? '')),
  open: (path) => ipcRenderer.invoke('preview:open', path),
  reveal: (path) => ipcRenderer.invoke('preview:reveal', path),
  saveAs: (path) => ipcRenderer.invoke('preview:save-as', path),
  image: (doc, url) => ipcRenderer.invoke('preview:image', String(doc ?? ''), String(url ?? '')),
  openLink: (url) => ipcRenderer.send('preview:link', String(url ?? '')),
  find: (text, options) => ipcRenderer.send('preview:find', String(text ?? ''), { forward: options?.forward !== false, findNext: options?.findNext === true }),
  onFound: (fn) => ipcRenderer.on('preview:found', (_event, result) => fn(result)),
  max: () => ipcRenderer.send('preview:max'),
  close: () => ipcRenderer.send('preview:close'),
  onPick: (fn) => ipcRenderer.on('preview:pick', (_event, path) => fn(path)),
  onScale: (fn) => ipcRenderer.on('preview:scale', (_event, scale) => fn(scale)),
})
