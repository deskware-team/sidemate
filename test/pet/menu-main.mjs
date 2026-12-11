// 小岛右键菜单整窗测试的主进程入口：electron 直接跑这个文件（不跑 app/）。
// 托盘的 setContextMenu 记一份（托盘还是原生菜单），再挂 process.on('uncaughtException') 记异常；
// 然后照常起整个桌伴（app/main/main.mjs，userData 和 USERPROFILE 都在临时目录里隔离）。
// 等小岛窗口加载完，从小岛页面发一次右键：自己画的菜单窗（app/pet/menu/page.html）该露脸，
// 读它画出来的几行（字、角色、开关、字居不居中）；再往菜单里按键：下键走到「置顶」回车切掉（菜单不收）、Esc 收；
// 最后左键点一下小岛。记录写到 SIDEMATE_MENU_RESULT 指的文件，自己 app.quit()（不等人来收）。

// 默认导入再解构：纯 node 下 'electron' 只导出可执行文件路径（没有具名导出），
// 具名导入会在链接时就报错；这个文件会被 node --test 当测试扫到，纯 node 下不能炸。
import electron from 'electron'
const { app, BrowserWindow, Tray } = electron
import { mkdirSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'

const resultFile = process.env.SIDEMATE_MENU_RESULT
const state = { menus: [], afterToggle: null, afterEsc: null, tray: [], uncaught: [] }

// 只记 label 和类型
const pick = (items) => (items || []).map((item) => ({ label: item.label || '', type: item.type || 'normal' }))

// 菜单页面上读出来的样子
const READ = `(() => {
  const box = document.getElementById('menu').getBoundingClientRect()
  return [...document.querySelectorAll('#menu > *')].map((el) => {
    if (el.classList.contains('sep')) return { sep: true }
    const row = el.getBoundingClientRect()
    const label = el.querySelector('.label').getBoundingClientRect()
    return {
      id: el.dataset.id, text: el.querySelector('.label').textContent, role: el.getAttribute('role'),
      checked: el.getAttribute('aria-checked'), say: el.getAttribute('aria-label') || '', on: el.classList.contains('on'),
      height: Math.round(row.height), off: Math.abs((label.left + label.width / 2) - (row.left + row.width / 2)),
      inPanel: row.left >= box.left && row.right <= box.right,
    }
  })
})()`

async function main() {
  const originalSetTrayMenu = Tray.prototype.setContextMenu
  Tray.prototype.setContextMenu = function (menu) {
    try { state.tray.push(pick(menu.items)) } catch { /* 记不下来就拉倒 */ }
    return originalSetTrayMenu.call(this, menu)
  }
  process.on('uncaughtException', (error) => { state.uncaught.push(`${error?.name}: ${error?.message}`) })
  process.on('unhandledRejection', (reason) => { state.uncaught.push(`unhandledRejection: ${reason?.message || String(reason)}`) })

  const finish = () => {
    try { writeFileSync(resultFile, `${JSON.stringify(state)}\n`) } catch { /* 写不进就算了 */ }
    app.quit()
  }

  // 起整个桌伴
  await import(new URL('../../app/main/main.mjs', import.meta.url).href)

  // 等小岛窗口加载完（最多约 20 秒）
  const find = (part) => BrowserWindow.getAllWindows().find((one) => !one.isDestroyed() && one.webContents.getURL().includes(part) && !one.webContents.isLoading())
  let pet = null
  for (let i = 0; i < 100 && !pet; i++) {
    await sleep(200)
    pet = find('pet/pet.html')
  }
  if (!pet) {
    state.uncaught.push('没等到小岛窗口')
    return finish()
  }
  // 机器前要是有人在用鼠标：菜单开着时在外面一按就收（app/pet/menu.mjs 的 watchOutsidePress），这个测试就不稳了。
  // 这里只认测试自己发的事件：真鼠标按没按一律当没按
  const user32 = (await import(new URL('../../app/pet/foreground.mjs', import.meta.url).href)).readyUser32()
  if (user32) user32.mouseDown = () => false

  // 在小岛页面正中发右键：和真人按一下是同一条路
  const [width, height] = pet.getContentSize()
  const at = { x: Math.floor(width / 2), y: Math.floor(height / 2) }
  const tap = (button) => {
    pet.webContents.sendInputEvent({ type: 'mouseDown', ...at, button, clickCount: 1 })
    pet.webContents.sendInputEvent({ type: 'mouseUp', ...at, button, clickCount: 1 })
  }
  tap('right')
  let menu = null
  for (let i = 0; i < 40 && !(menu && menu.isVisible()); i++) {
    await sleep(100)
    menu = find('pet/menu/page.html')
  }
  if (!menu || !menu.isVisible()) {
    state.uncaught.push('右键以后菜单窗没露脸')
    return finish()
  }
  state.menus.push(await menu.webContents.executeJavaScript(READ))
  const key = async (keyCode) => {
    menu.webContents.sendInputEvent({ type: 'keyDown', keyCode })
    menu.webContents.sendInputEvent({ type: 'keyUp', keyCode })
    await sleep(80)
  }
  // 下键走到「置顶」（第一次下键到第一行）
  const rows = state.menus[0].filter((one) => !one.sep)
  for (let i = 0; i <= rows.findIndex((one) => one.id === 'onTop'); i++) await key('Down')
  await key('Enter')
  await sleep(300)
  state.afterToggle = { visible: menu.isVisible(), rows: await menu.webContents.executeJavaScript(READ) }
  await key('Escape')
  await sleep(500)
  state.afterEsc = { visible: menu.isVisible() }
  tap('left')
  await sleep(1500)
  finish()
}

// 只在 Electron 里起窗；纯 node（node --test 把本文件当测试扫）下什么都不做，退出码 0
if (process.versions.electron) {
  // userData 要在 ready 之前换到隔离目录
  if (process.env.SIDEMATE_MENU_USER_DATA) {
    app.setPath('userData', process.env.SIDEMATE_MENU_USER_DATA)
    mkdirSync(process.env.SIDEMATE_MENU_USER_DATA, { recursive: true })
  }
  app.whenReady().then(() => main().catch((error) => { console.error(error); app.exit(1) }))
}
