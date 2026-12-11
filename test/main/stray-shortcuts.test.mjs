// 「开始」菜单里冒用桌伴编号的快捷方式（留着的话通知和任务栏会显示 Electron 图标）：起来时删掉
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { dropStrayShortcuts, startMenuDir } from '../../app/main/stray-shortcuts.mjs'

const DIR = 'C:\\Users\\a\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs'
const EXE = 'C:\\Users\\a\\AppData\\Local\\Programs\\sidemate\\sidemate.exe'

function stage(links) {
  const removed = []
  const fs = { readdirSync: () => Object.keys(links), unlinkSync: (f) => removed.push(f.split('\\').pop()) }
  const readLink = (f) => { const l = links[f.split('\\').pop()]; if (!l) throw new Error('not a link'); return l }
  return { fs, readLink, removed }
}

test('编号是桌伴的、却指着开发时的 electron.exe：删掉；桌伴自己的和别家的不动', () => {
  const s = stage({
    'Electron.lnk': { target: 'C:\\deskware\\work\\m04-writing\\node_modules\\electron\\dist\\electron.exe', appUserModelId: 'cn.deskware.sidemate' },
    '桌伴.lnk': { target: EXE.toUpperCase(), appUserModelId: 'cn.deskware.sidemate' },
    'Word.lnk': { target: 'C:\\Program Files\\Word.exe', appUserModelId: 'Microsoft.Office.WINWORD.EXE.15' },
    'notes.txt': {},
  })
  const dropped = dropStrayShortcuts({ readLink: s.readLink, fs: s.fs, dir: DIR, appId: 'cn.deskware.sidemate', exe: EXE })
  assert.deepEqual(dropped, ['Electron.lnk'])
  assert.deepEqual(s.removed, ['Electron.lnk'])
})

test('漫游目录拿不到（getPath 抛错）：回空串、跳过收拾，不让主进程弹报错框堵住', () => {
  assert.equal(startMenuDir(() => 'C:\\Users\\a\\AppData\\Roaming'), DIR)
  assert.equal(startMenuDir(() => { throw new Error("Failed to get 'appData' path") }), '')
  const s = stage({ 'Electron.lnk': { target: 'C:\\electron.exe', appUserModelId: 'x' } })
  assert.deepEqual(dropStrayShortcuts({ readLink: s.readLink, fs: s.fs, dir: startMenuDir(() => { throw new Error('no') }), appId: 'x', exe: EXE }), [])
  // 主进程那头：不再直接 join(app.getPath('appData'), …)，走上面这个
  const main = readFileSync(new URL('../../app/main/main.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(main, /getPath\('appData'\)/)
  assert.match(main, /dir: startMenuDir\(\(name\) => app\.getPath\(name\)\)/)
})

test('读不了的快捷方式、读不了的目录、缺参数：什么都不删，不抛错', () => {
  const s = stage({ 'broken.lnk': null })
  assert.deepEqual(dropStrayShortcuts({ readLink: s.readLink, fs: s.fs, dir: DIR, appId: 'cn.deskware.sidemate', exe: EXE }), [])
  assert.deepEqual(dropStrayShortcuts({ readLink: s.readLink, fs: { readdirSync: () => { throw new Error('EACCES') } }, dir: DIR, appId: 'x', exe: EXE }), [])
  assert.deepEqual(dropStrayShortcuts({ readLink: s.readLink, fs: s.fs, dir: '', appId: 'x', exe: EXE }), [])
  assert.deepEqual(s.removed, [])
})
