const { contextBridge, ipcRenderer } = require('electron')

// 小岛右键菜单的页面（./page.js）跟主进程（./shell.mjs）说话的几条
const on = (name, fn) => ipcRenderer.on(`pet-menu:${name}`, (_event, payload) => fn(payload))

contextBridge.exposeInMainWorld('menu', {
  ready: () => ipcRenderer.send('pet-menu:ready'),
  painted: (seq) => ipcRenderer.send('pet-menu:painted', seq),
  cleared: (seq) => ipcRenderer.send('pet-menu:cleared', seq),
  pick: (id) => ipcRenderer.send('pet-menu:pick', String(id ?? '')),
  dismiss: (why) => ipcRenderer.send('pet-menu:dismiss', String(why ?? '')),
  onOpen: (fn) => on('open', fn),
  onItems: (fn) => on('items', fn),
  onClose: (fn) => on('close', fn),
})
