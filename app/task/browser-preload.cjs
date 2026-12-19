// bot 的浏览器窗口（./browser-window.mjs）的 preload：跟任务窗那份同几条通道，组件 ./side-browser.js 照旧用 window.task。
// browser:init 主进程告诉页面看哪个 bot（名字、颜色、文案）。
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('task', {
  browserView: (on, maxWidth, aspect, pageWidth) => ipcRenderer.send('task:browser-view', { on: Boolean(on), maxWidth, aspect, pageWidth }),
  browserTakeover: (on, hide = false) => ipcRenderer.send('task:browser-takeover', { on: Boolean(on), hide: hide === true }),
  browserInput: (event) => ipcRenderer.send('task:browser-input', { event }),
  browserText: (text) => ipcRenderer.send('task:browser-text', { text }),
  browserNavigate: (text) => ipcRenderer.send('task:browser-navigate', { text: String(text ?? '') }),
  browserActivate: (id) => ipcRenderer.send('task:browser-activate', { id }),
  browserNewTab: () => ipcRenderer.send('task:browser-newtab', {}),
  browserCloseTab: (id) => ipcRenderer.send('task:browser-close-tab', { id }),
  onBrowserFrame: (fn) => ipcRenderer.on('task:browser-frame', (_event, frame) => fn(frame)),
  onBrowserState: (fn) => ipcRenderer.on('task:browser-state', (_event, state) => fn(state)),
  onBrowserInit: (fn) => ipcRenderer.on('browser:init', (_event, info) => fn(info)),
})
