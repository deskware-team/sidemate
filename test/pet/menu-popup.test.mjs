// 小岛右键菜单弹之前先把小岛叫到前台：Windows 上原生菜单归它所属的窗口管，
// 所属窗口不是前台时菜单弹不出来（pet.log 记了 menu-open，屏幕上却没有菜单）。
// 菜单收起来以后小岛把前台还给弹菜单前的那个程序（桌伴平时不占着前台）：
// Windows 上光 blur 还不回去（真机上收了菜单小岛一直是前台），要记下原来的窗口直接叫回来。
// 这里拿假的窗口、假的菜单、假的 user32，只记调用顺序。
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { popupPetMenu } from '../../app/pet/menu.mjs'

function fakeWindow(calls, focused = false) {
  const win = {
    focused,
    isFocused: () => win.focused,
    isDestroyed: () => false,
    focus: () => { calls.push('focus'); win.focused = true },
    blur: () => calls.push('blur'),
  }
  return win
}

// silent：Windows 不声不响地没弹出来（不抛错，也没有 menu-will-show）
function fakeMenu(calls, error = null, silent = false) {
  const menu = new EventEmitter()
  menu.popup = (options) => {
    calls.push(['popup', options])
    if (error) throw error
    if (!silent) menu.emit('menu-will-show')
  }
  return menu
}

// 原来在前台的是 hwnd 'cursor'；activate 记一笔，回 ok
function fakeUser32(calls, ok = true) {
  return { getForegroundWindow: () => 'cursor', activate: (h) => { calls.push(['activate', h]); return ok } }
}

const now = (fn) => fn()

test('弹菜单前先让小岛拿到前台；菜单收了把前台还给原来那个程序', () => {
  const calls = []
  const window = fakeWindow(calls)
  const menu = fakeMenu(calls)
  popupPetMenu({ window, menu, user32: fakeUser32(calls), later: now })
  assert.deepEqual(calls[0], 'focus', '弹菜单前没先把小岛叫到前台')
  assert.deepEqual(calls[1], ['popup', { window }], '菜单没挂在小岛这个窗口上')
  menu.emit('menu-will-close')
  assert.deepEqual(calls[2], ['activate', 'cursor'], '菜单收起来没把前台还给原来的程序')
  assert.equal(calls.length, 3, '还回去了就不用再 blur')
})

test('点的菜单项开了别的窗（设置、任务窗）：前台已经不在小岛上，别抢回去', () => {
  const calls = []
  const window = fakeWindow(calls)
  const menu = fakeMenu(calls)
  popupPetMenu({ window, menu, user32: fakeUser32(calls), later: now })
  window.focused = false
  menu.emit('menu-will-close')
  assert.deepEqual(calls, ['focus', ['popup', { window }]])
})

test('点的菜单项要开窗、窗还没露脸（小岛还是前台）：keep 说了就不还前台，免得新窗拿不到焦点', () => {
  const calls = []
  const window = fakeWindow(calls)
  const menu = fakeMenu(calls)
  let opened = false
  popupPetMenu({ window, menu, user32: fakeUser32(calls), later: now, keep: () => opened })
  opened = true // 菜单项的 click：开设置（窗是现建的，这时还没出来）
  menu.emit('menu-will-close')
  assert.deepEqual(calls, ['focus', ['popup', { window }]])
})

test('拿不到 user32 或叫不回原来的窗口：退回 blur', () => {
  const calls = []
  const window = fakeWindow(calls)
  const menu = fakeMenu(calls)
  popupPetMenu({ window, menu, later: now })
  menu.emit('menu-will-close')
  assert.deepEqual(calls, ['focus', ['popup', { window }], 'blur'])
  const calls2 = []
  const window2 = fakeWindow(calls2)
  const menu2 = fakeMenu(calls2)
  popupPetMenu({ window: window2, menu: menu2, user32: fakeUser32(calls2, false), later: now })
  menu2.emit('menu-will-close')
  assert.deepEqual(calls2.slice(2), [['activate', 'cursor'], 'blur'])
})

test('真鼠标右键：按下那一下小岛已经是前台了，菜单收了还给壳记着的那个窗口', () => {
  const calls = []
  const window = fakeWindow(calls, true)
  const menu = fakeMenu(calls)
  popupPetMenu({ window, menu, user32: fakeUser32(calls), before: 'editor', later: now })
  menu.emit('menu-will-close')
  assert.deepEqual(calls, [['popup', { window }], ['activate', 'editor']])
})

test('小岛本来就是前台、壳也没记着别的窗口：不抢也不还', () => {
  const calls = []
  const window = fakeWindow(calls, true)
  const menu = fakeMenu(calls)
  popupPetMenu({ window, menu, user32: fakeUser32(calls), later: now })
  menu.emit('menu-will-close')
  assert.deepEqual(calls, [['popup', { window }]], '本来就是前台，不该多动')
})

test('菜单不声不响地没弹出来（没抛错也没 menu-will-show）：过一会儿把前台还回去', () => {
  const calls = []
  const window = fakeWindow(calls)
  const menu = fakeMenu(calls, null, true)
  const timers = []
  popupPetMenu({ window, menu, user32: fakeUser32(calls), later: (fn, ms) => timers.push([fn, ms]) })
  assert.equal(calls.length, 2)
  for (const [fn, ms] of timers.filter((one) => one[1] === 500)) fn(ms)
  assert.deepEqual(calls[2], ['activate', 'cursor'])
})

test('菜单弹不出来的时候小岛也不占着前台', () => {
  const calls = []
  const window = fakeWindow(calls)
  const menu = fakeMenu(calls, new Error('boom'))
  assert.throws(() => popupPetMenu({ window, menu, user32: fakeUser32(calls), later: now }), /boom/)
  assert.deepEqual(calls, ['focus', ['popup', { window }], ['activate', 'cursor']])
})
