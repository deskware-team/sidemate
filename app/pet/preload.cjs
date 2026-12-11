// Electron 32 起没有 File.path。完整路径在这里用 webUtils.getPathForFile 拿。

const { contextBridge, ipcRenderer, webUtils } = require('electron')
const send = (name) => (...args) => ipcRenderer.send(`pet:${name}`, ...args)
const on = (name, fn) => ipcRenderer.on(`pet:${name}`, (_event, payload) => fn(payload))

contextBridge.exposeInMainWorld('pet', {
  ready: () => ipcRenderer.invoke('pet:ready'),
  dragStart: send('drag-start'),
  dragEnd: send('drag-end'),
  dragEnter: send('drag-enter'),
  dragLeave: send('drag-leave'),
  pathOf: (file) => webUtils.getPathForFile(file),
  drop: ({ paths, images }, at) => ipcRenderer.send('pet:drop', { paths, images, at }),
  click: send('click'),
  menu: send('menu'),
  action: send('action'),
  measure: send('measure'),
  jank: send('jank'),
  hover: send('hover'),
  leave: send('leave'),
  introLine: send('intro-line'),
  onState: (fn) => on('state', fn),
  onScene: (fn) => on('scene', fn),
  onBubble: (fn) => on('bubble', fn),
  onNews: (fn) => on('news', fn),
  onIntro: (fn) => on('intro', (payload) => fn(payload)),
  onPress: (fn) => on('press', (payload) => fn(payload)),
  onNear: (fn) => on('near', (payload) => fn(payload)),
  onBusy: (fn) => on('busy', (payload) => fn(payload)),
  onExpect: (fn) => on('expect', (payload) => fn(payload)),
  onShown: (fn) => on('shown', (payload) => fn(payload)),
  onLayout: (fn) => on('layout', (payload) => fn(payload)),
  // 小岛换颜色（跟着你最后跟哪个 bot 说话）
  onColor: (fn) => on('color', (payload) => fn(payload)),
})
