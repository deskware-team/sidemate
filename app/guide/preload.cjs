// 新手引导卡的桥：ready 页面好了，card 收主进程推来的这一步（字、箭头朝哪），size 报卡多高，
// next / skip 两个按钮（Esc 也算跳过）。

const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('guide', {
  ready: () => ipcRenderer.send('guide:ready'),
  onCard: (fn) => ipcRenderer.on('guide:card', (_event, card) => fn(card)),
  size: (height) => ipcRenderer.send('guide:size', height),
  next: () => ipcRenderer.send('guide:next'),
  skip: () => ipcRenderer.send('guide:skip'),
})
