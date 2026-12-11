// 右键菜单开着没有：开着时任务窗、小岛不往最前面提（不然会盖住菜单）。
// 「思考」二级菜单是挂在外面的另一层：按下去不能当成点了外面把菜单收掉。
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { menuOpen, trackMenu } from '../../app/main/menu-state.mjs'

test('菜单弹出到收起之间算开着；两个菜单叠着开也数得对', () => {
  const a = trackMenu(new EventEmitter())
  const b = trackMenu(new EventEmitter())
  assert.equal(menuOpen(), false)
  a.emit('menu-will-show')
  assert.equal(menuOpen(), true)
  b.emit('menu-will-show')
  a.emit('menu-will-close')
  assert.equal(menuOpen(), true, '还有一个开着')
  b.emit('menu-will-close')
  assert.equal(menuOpen(), false)
  b.emit('menu-will-close')
  assert.equal(menuOpen(), false, '多收一次不会变成负数')
  a.emit('menu-will-show')
  assert.equal(menuOpen(), true, '多收那一次没把计数弄乱')
  a.emit('menu-will-close')
  // 不是菜单的东西：原样还回去，不炸
  assert.equal(trackMenu(null), null)
})

test('任务窗、小岛往前提之前先看菜单开没开；小岛菜单和编辑菜单都登记', () => {
  const task = readFileSync(new URL('../../app/task/shell.mjs', import.meta.url), 'utf8')
  assert.match(task, /function keepAbove\(\) \{[\s\S]*?if \(menuOpen\(\) \|\| composing\) return/)
  // 输入法组字时也不提：页面在整页上 compositionstart / compositionend 时说一声（输入框、历史里的搜索框都算），收起任务窗时复位
  assert.match(task, /ipcMain\.on\('task:composing', \(event, on\) => \{ if \(mine\(event\)\) composing = on === true \}\)/)
  assert.match(task, /win\.on\('hide', \(\) => \{ composing = false;/)
  const page = readFileSync(new URL('../../app/task/task.js', import.meta.url), 'utf8')
  assert.match(page, /document\.addEventListener\('compositionstart', \(\) => bridge\?\.composing\?\.\(true\)\)/)
  assert.match(page, /document\.addEventListener\('compositionend', \(\) => bridge\?\.composing\?\.\(false\)\)/)
  const preload = readFileSync(new URL('../../app/task/preload.cjs', import.meta.url), 'utf8')
  assert.match(preload, /composing: \(on\) => ipcRenderer\.send\('task:composing', Boolean\(on\)\)/)
  assert.match(task, /function raiseAbove\(\) \{\s*if \(!win \|\| win\.isDestroyed\(\) \|\| menuOpen\(\)\) return false/)
  const pet = readFileSync(new URL('../../app/pet/shell.mjs', import.meta.url), 'utf8')
  // 小岛的右键菜单是自己画的小窗（app/pet/menu/shell.mjs）：开、收也登记，开着时任务窗别往前提
  const petMenu = readFileSync(new URL('../../app/pet/menu/shell.mjs', import.meta.url), 'utf8')
  assert.match(petMenu, /const tracker = trackMenu\(new EventEmitter\(\)\)/)
  assert.match(petMenu, /tracker\.emit\(on \? 'menu-will-show' : 'menu-will-close'\)/)
  // 弹出来要拿焦点（接键盘），收起时前台交回原来那个窗口：壳把盯前台记下的那个交进去
  assert.match(pet, /user32: readyUser32,\s*before: lastFrontWindow,/)
  assert.match(pet, /raiseWindow: \(\) => \{ if \(!menuOpen\(\)\) pet\.moveTop\(\) \}/)
  const edit = readFileSync(new URL('../../app/main/edit-menu.mjs', import.meta.url), 'utf8')
  assert.match(edit, /trackMenu\(api\.Menu\.buildFromTemplate\(menu\)\)/)
  // 任务窗里成品卡、图、图片的右键菜单也登记：不然开着时任务窗每半秒往前提一次会盖住菜单
  assert.equal((task.match(/\.popup\(/g) || []).length, 3)
  assert.equal((task.match(/trackMenu\(Menu\.buildFromTemplate\(template\)\)\.popup\(\{ window: win \}\)/g) || []).length, 3)
  // 组字中途失焦、最小化也复位（页面不一定发 compositionend）
  assert.match(task, /win\.on\('blur', \(\) => \{ composing = false; startKeepAbove\(\) \}\)/)
  assert.match(task, /win\.on\('minimize', \(\) => \{ composing = false \}\)/)
  // 设置窗「导入技能」那个小菜单也登记
  const settings = readFileSync(new URL('../../app/settings/shell.mjs', import.meta.url), 'utf8')
  assert.equal((settings.match(/\.popup\(/g) || []).length, (settings.match(/trackMenu\(Menu\.buildFromTemplate/g) || []).length)
})

test('任务窗里没有换模型菜单（换模型只在设置里）', () => {
  const page = readFileSync(new URL('../../app/task/task.js', import.meta.url), 'utf8')
  assert.doesNotMatch(page, /modelsMenu|createModelsMenu/)
})
