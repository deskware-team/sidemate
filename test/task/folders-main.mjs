// 资料页「它能看的文件夹」整窗核对（0.5.1）：electron 直接跑这个文件，做法照 ./gap-main.mjs。
// 起整个桌伴（隔离的数据目录）→ 存一把假 DeepSeek 密钥（算配好了）→ 给桌伴加一个文件夹 → 真鼠标点小岛开任务窗 →
// 打开右边「资料」页，量那一块（小标、文件夹名、悬停全路径、收回钮、加一个文件夹）→ 点「收回」→ 那一行没了、FOLDERS.md 删了。
// 结果写到 SIDEMATE_FOLDERS_RESULT 指的文件，截一张任务窗的图到 SIDEMATE_SHOTS，自己 app.quit()。

import electron from 'electron'
const { app, BrowserWindow, screen } = electron
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const resultFile = process.env.SIDEMATE_FOLDERS_RESULT
const shots = process.env.SIDEMATE_SHOTS || ''
const state = { uncaught: [] }
process.on('uncaughtException', (error) => state.uncaught.push(`${error?.name}: ${error?.message}`))

const realClick = (x, y) => {
  const scale = screen.getPrimaryDisplay().scaleFactor || 1
  const script = [
    "Add-Type @'", 'using System;', 'using System.Runtime.InteropServices;', 'public class FolderMouse {',
    '  [DllImport("user32.dll")] public static extern bool SetThreadDpiAwarenessContext(IntPtr v);',
    '  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);',
    '  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, IntPtr e);', '}', "'@",
    '[FolderMouse]::SetThreadDpiAwarenessContext([IntPtr](-4)) | Out-Null',
    `[FolderMouse]::SetCursorPos(${Math.round(x * scale)}, ${Math.round(y * scale)}) | Out-Null`,
    'Start-Sleep -Milliseconds 200', '[FolderMouse]::mouse_event(2, 0, 0, 0, [IntPtr]::Zero)', '[FolderMouse]::mouse_event(4, 0, 0, 0, [IntPtr]::Zero)',
  ].join('\n')
  return spawnSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8' }).status === 0
}

function finish() {
  if (resultFile) writeFileSync(resultFile, JSON.stringify(state, null, 1))
  app.quit()
}

async function main() {
  await import(new URL('../../app/main/main.mjs', import.meta.url).href)
  let pet = null
  for (let i = 0; i < 100 && !pet; i++) {
    await sleep(200)
    pet = BrowserWindow.getAllWindows().find((one) => !one.isDestroyed() && one.webContents.getURL().includes('pet.html') && !one.webContents.isLoading())
  }
  if (!pet) { state.uncaught.push('没等到小岛'); return finish() }
  const { openKeyring } = await import(new URL('../../app/models/system-crypto.mjs', import.meta.url).href)
  openKeyring().save('deepseek', 'sk-folders-test-00000000000000000')
  for (const one of BrowserWindow.getAllWindows()) if (one !== pet && !one.isDestroyed() && !one.webContents.getURL().includes('task.html')) one.close()
  // 给桌伴加一个文件夹（跟用户在框里选好一样走 addFolder）
  const { appRoot } = await import(new URL('../../app/paths.mjs', import.meta.url).href)
  const { addFolder } = await import(new URL('../../app/bots/folders.mjs', import.meta.url).href)
  const ref = join(process.env.USERPROFILE, '材料', '2026 范文')
  mkdirSync(ref, { recursive: true })
  const botDir = join(appRoot(), 'bots', 'desk')
  state.added = addFolder(botDir, ref, { root: appRoot() }).ok
  await sleep(2500)
  const box = pet.getContentBounds()
  state.open = realClick(box.x + Math.floor(box.width / 2), box.y + 12)
  let task = null
  for (let i = 0; i < 50 && !task; i++) {
    await sleep(200)
    task = BrowserWindow.getAllWindows().find((one) => !one.isDestroyed() && one.isVisible() && one.webContents.getURL().includes('task.html'))
  }
  if (!task) { state.uncaught.push('任务窗没露脸'); return finish() }
  await sleep(1500)
  await task.webContents.executeJavaScript(`window.task.act({ type: 'side', open: true, tab: 'files' })`)
  await sleep(1500)
  const read = () => task.webContents.executeJavaScript(`JSON.stringify((() => {
    const box = document.querySelector('#side .sfolderbox')
    if (!box) return null
    return {
      label: box.querySelector('.slabel')?.textContent || '',
      rows: [...box.querySelectorAll('.sfolder')].map((row) => ({ name: row.querySelector('.sname')?.textContent || '', title: row.querySelector('.sname')?.title || '', btn: row.querySelector('button')?.textContent || '' })),
      add: box.querySelector('.sadd')?.textContent || '',
      hint: box.querySelector('.sempty')?.textContent || '',
      first: document.querySelector('#side .spane, #side [class*=pane]')?.firstElementChild?.className || '',
    }
  })())`).then((text) => JSON.parse(text))
  state.before = await read()
  if (shots) {
    mkdirSync(shots, { recursive: true })
    const img = await task.webContents.capturePage()
    state.shot = join(shots, 'folders-side.png')
    writeFileSync(state.shot, img.toPNG())
  }
  await task.webContents.executeJavaScript(`document.querySelector('#side .sfolder button')?.click()`)
  await sleep(1200)
  state.after = await read()
  state.noteGone = !existsSync(join(botDir, 'FOLDERS.md'))
  finish()
}

// 纯 node 下（npm test 扫到这个文件）什么都不做
if (process.versions.electron) {
  // userData 要在 ready 之前换到隔离目录（ready 以后再换 Electron 会直接崩）
  if (process.env.SIDEMATE_USER_DATA) {
    mkdirSync(process.env.SIDEMATE_USER_DATA, { recursive: true })
    app.setPath('userData', process.env.SIDEMATE_USER_DATA)
  }
  app.whenReady().then(() => main().catch((error) => { state.uncaught.push(String(error?.stack || error)); finish() }))
}
