const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('byok', {
  boot: () => ipcRenderer.invoke('byok:boot'),
  saveDeepseek: (key) => ipcRenderer.invoke('byok:save-deepseek', key),
  saveZhipu: (key) => ipcRenderer.invoke('byok:save-zhipu', key),
  passTerms: () => ipcRenderer.invoke('byok:pass-terms'),
  openPrivacy: () => ipcRenderer.invoke('byok:open-privacy'),
  findScopes: () => ipcRenderer.invoke('byok:find-scopes'),
  findScopeSet: (place, on) => ipcRenderer.invoke('byok:find-scope-set', place, on),
  passLogin: (code) => ipcRenderer.invoke('byok:pass-login', code),
  passConfig: () => ipcRenderer.invoke('byok:pass-config'),
  wechatStart: () => ipcRenderer.invoke('byok:wechat-start'),
  wechatPoll: (poll) => ipcRenderer.invoke('byok:wechat-poll', poll),
  onWechatDone: (fn) => ipcRenderer.on('byok:wechat-done', () => fn()),
  checkCustom: () => ipcRenderer.invoke('byok:check-custom'),
  probeCustom: (input) => ipcRenderer.invoke('byok:probe-custom', input),
  saveCustom: (input, tested) => ipcRenderer.invoke('byok:save-custom', input, tested),
  guide: (which) => ipcRenderer.invoke('byok:guide', which),
  openUrl: (url) => ipcRenderer.invoke('byok:open-url', url),
  openSettings: () => ipcRenderer.invoke('byok:open-settings'),
  playIntro: () => ipcRenderer.invoke('byok:intro'),
  close: () => ipcRenderer.invoke('byok:close'),
})
