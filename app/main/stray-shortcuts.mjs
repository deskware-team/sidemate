// 「开始」菜单里冒名的快捷方式（不删的话装好的桌伴显示成 Electron 的图标）：开发时跑的 electron.exe 给自己建过一个
// Electron.lnk，写的也是正式版的程序编号。两个快捷方式同一个编号，Windows 认了 Electron 那个，通知和固定到任务栏的按钮就是原子图标。
// 装好的桌伴起来时看一眼「开始」菜单程序那一层：编号是我们的、指的却不是这个 sidemate.exe 的，删掉。
// 纯 node 模块：读快捷方式（Electron 的 shell.readShortcutLink）和文件操作都从外面传进来，node --test 直接测。

// 「开始」菜单程序那一层（漫游目录下）。漫游目录拿不到时 app.getPath('appData') 会抛错，
// 不接住的话主进程弹英文报错框、整个桌伴堵住：拿不到回空串，下面就不收拾
export function startMenuDir(getPath) {
  try { return `${getPath('appData')}\\Microsoft\\Windows\\Start Menu\\Programs` } catch { return '' }
}

export function dropStrayShortcuts({ readLink, fs, dir, appId, exe }) {
  const dropped = []
  if (!dir || !appId || !exe) return dropped
  let names = []
  try { names = fs.readdirSync(dir).filter((n) => n.toLowerCase().endsWith('.lnk')) } catch { return dropped }
  for (const name of names) {
    const file = `${dir}\\${name}`
    try {
      const link = readLink(file)
      if (link.appUserModelId !== appId || String(link.target || '').toLowerCase() === exe.toLowerCase()) continue
      fs.unlinkSync(file)
      dropped.push(name)
    } catch { /* 读不了、删不了的不管 */ }
  }
  return dropped
}
