const { contextBridge, ipcRenderer } = require('electron')

// 桌伴自己画的问话框（./shell.mjs）：要摆什么、量好的高度、点了哪个
contextBridge.exposeInMainWorld('confirmBox', {
  spec: () => ipcRenderer.invoke('confirm:spec'),
  size: (height) => ipcRenderer.invoke('confirm:size', height),
  answer: (index) => ipcRenderer.invoke('confirm:answer', index),
})
