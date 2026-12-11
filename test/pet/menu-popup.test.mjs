// 小岛右键菜单开收时前台怎么交接（app/pet/menu.mjs 的 createPetMenu）。
// 0.5 起菜单是自己画的小窗：弹出来拿焦点（好接键盘），收起来把前台还给弹菜单前那个程序（桌伴平时不占着前台）；
// Windows 上光 blur 还不回去，要记下原来的窗口直接叫回来。点了开窗的项（设置）别把新窗的焦点抢回去。
// 这里拿假的菜单窗（view）、假的小岛、假的 user32，只记调用顺序。
import assert from 'node:assert/strict'
import test from 'node:test'
import { createPetMenu, watchOutsidePress } from '../../app/pet/menu.mjs'

function fakeIsland(calls, focused = false) {
  const win = {
    focused,
    isFocused: () => win.focused,
    isDestroyed: () => false,
    blur: () => { calls.push('blur'); win.focused = false },
  }
  return win
}

// onHide：藏窗那一下 Windows 把前台交给了谁（测「交给了小岛」）
function fakeView(calls, error = null, onHide = () => {}) {
  return {
    show: (items, cursor) => { calls.push(['show', items.map((one) => one.id), cursor]); if (error) throw error },
    update: (items) => calls.push(['update', items.find((one) => one.id === 'onTop')?.on]),
    hide: () => { calls.push('hide'); onHide() },
  }
}

// 原来在前台的是 hwnd 'cursor'；activate 记一笔，回 ok
function fakeUser32(calls, ok = true) {
  return { getForegroundWindow: () => 'cursor', activate: (h) => { calls.push(['activate', h]); return ok } }
}

const now = (fn) => fn()
const at = { x: 500, y: 20 }

function setup(options = {}) {
  const calls = []
  const island = fakeIsland(calls, options.focused === true)
  let onTop = true
  const user32 = options.user32 === null ? null : fakeUser32(calls, options.ok !== false)
  const menu = createPetMenu({
    view: fakeView(calls, options.error ?? null, () => { if (options.hideFocus) island.focused = true }),
    items: () => [{ id: 'newTask' }, { id: 'onTop', on: onTop }, { id: 'sep' }, { id: 'quit' }],
    act: (id) => { calls.push(['act', id]); if (id === 'onTop') onTop = !onTop },
    island: () => island,
    user32: () => user32,
    before: () => options.before ?? null,
    keep: options.keep ?? (() => false),
    later: options.later ?? now,
    now: options.now ?? (() => 1000),
  })
  return { calls, island, menu }
}

test('右键：菜单窗弹在鼠标那儿；按 Esc 收，先把前台还给原来那个程序再藏窗', () => {
  const { calls, menu } = setup()
  menu.show(at)
  assert.deepEqual(calls[0], ['show', ['newTask', 'onTop', 'sep', 'quit'], at])
  assert.equal(menu.isOpen(), true)
  assert.equal(menu.close('esc'), true)
  assert.deepEqual(calls.slice(1), [['activate', 'cursor'], 'hide'], '藏有焦点的窗之前要先还前台')
  assert.equal(menu.isOpen(), false)
  assert.equal(menu.close('esc'), false, '收过了再收不动')
})

test('点了菜单窗四周透明那圈：跟 Esc 一样收、还前台', () => {
  const { calls, menu } = setup()
  menu.show(at)
  menu.close('outside')
  assert.deepEqual(calls.slice(1), [['activate', 'cursor'], 'hide'])
})

test('真鼠标右键：按下那一下小岛已经是前台了，收了还给壳记着的那个窗口', () => {
  const { calls, island, menu } = setup({ focused: true, before: 'editor' })
  menu.show(at)
  menu.close('esc')
  assert.deepEqual(calls.slice(1), [['activate', 'editor'], 'hide'])
  assert.equal(island.focused, true, '还回去了就不用再让小岛 blur')
})

test('小岛本来就是前台、壳也没记着别的窗口：不抢也不还', () => {
  const { calls, menu } = setup({ focused: true })
  menu.show(at)
  menu.close('esc')
  menu.close('blur')
  assert.deepEqual(calls.slice(1), ['hide'], '本来就是前台，不该多动')
})

test('点了别的窗口（菜单失焦）：前台已经跟着那一下走了，不抢回来', () => {
  const { calls, island, menu } = setup({ before: 'editor' })
  menu.show(at)
  island.focused = false
  menu.close('blur')
  assert.deepEqual(calls.slice(1), ['hide'])
})

test('按在小岛上把菜单收了：过一会儿前台还停在小岛上就还回去；松手那一下不算点小岛', () => {
  let clock = 1000
  const timers = []
  const { calls, island, menu } = setup({ before: 'editor', later: (fn, ms) => timers.push([fn, ms]), now: () => clock })
  menu.show(at)
  island.focused = true // 按下那一下 Windows 把小岛叫到前台
  menu.close('blur')
  assert.deepEqual(calls.slice(1), ['hide'])
  assert.equal(menu.justDismissed(), true, '紧跟着的「点小岛」要吃掉')
  clock += 1000
  assert.equal(menu.justDismissed(), false, '过一会儿再点小岛照常')
  assert.deepEqual(timers.map((one) => one[1]), [150])
  timers[0][0]()
  assert.deepEqual(calls.slice(2), [['activate', 'editor']])
})

test('Esc 收的不算按在小岛上：紧跟着点小岛照常开关任务窗', () => {
  const { menu } = setup()
  menu.show(at)
  menu.close('esc')
  assert.equal(menu.justDismissed(), false)
})

test('点了开窗的项（设置）：先收再开窗，前台不还（新窗要拿焦点）', () => {
  const timers = []
  const { calls, island, menu } = setup({ before: 'editor', later: (fn, ms) => timers.push([fn, ms]) })
  menu.show(at)
  island.focused = true // 窗是现建的，这时还没露脸，小岛还是前台
  menu.pick('newTask')
  assert.deepEqual(calls.slice(1), ['hide', ['act', 'newTask']], '任务窗露脸时菜单已经不算开着，才提得上来')
  assert.deepEqual(timers, [], '不排还前台那一下')
  assert.equal(menu.isOpen(), false)
})

test('点「置顶」：切过去，菜单不收，开关跟着变', () => {
  const { calls, menu } = setup()
  menu.show(at)
  menu.pick('onTop')
  assert.deepEqual(calls.slice(1), [['act', 'onTop'], ['update', false]])
  assert.equal(menu.isOpen(), true)
  menu.pick('onTop')
  assert.deepEqual(calls.slice(3), [['act', 'onTop'], ['update', true]])
})

test('菜单收着时页面晚到的点选不算数', () => {
  const { calls, menu } = setup()
  menu.pick('quit')
  assert.deepEqual(calls, [])
})

test('任务窗弹出来、小岛被拖走：菜单收了，前台不动', () => {
  const timers = []
  const one = setup({ before: 'editor', later: (fn, ms) => timers.push([fn, ms]) })
  one.menu.show(at)
  one.menu.close('task')
  assert.deepEqual(one.calls.slice(1), ['hide'])
  const two = setup({ before: 'editor', later: (fn, ms) => timers.push([fn, ms]) })
  two.menu.show(at)
  two.menu.close('drag')
  assert.deepEqual(two.calls.slice(1), ['hide'])
  assert.deepEqual(timers, [])
})

test('拖着小岛（keep）：点外面收起后也别还前台', () => {
  const timers = []
  const { calls, island, menu } = setup({ before: 'editor', keep: () => true, later: (fn, ms) => timers.push([fn, ms]) })
  menu.show(at)
  island.focused = true
  menu.close('blur')
  timers[0][0]()
  assert.deepEqual(calls.slice(1), ['hide'])
})

test('收了马上又右键（菜单又开着）：上一回排着的还前台不动', () => {
  const timers = []
  const { calls, island, menu } = setup({ before: 'editor', later: (fn, ms) => timers.push([fn, ms]) })
  menu.show(at)
  island.focused = true
  menu.close('blur')
  menu.show({ x: 600, y: 20 })
  timers[0][0]()
  assert.deepEqual(calls.slice(1), ['hide', ['show', ['newTask', 'onTop', 'sep', 'quit'], { x: 600, y: 20 }]])
})

test('开着又右键：只挪位置，原来在前台的那个不重记', () => {
  let front = 'editor'
  const calls = []
  const menu = createPetMenu({
    view: fakeView(calls), items: () => [], island: () => fakeIsland(calls), user32: () => fakeUser32(calls),
    before: () => front, later: now,
  })
  menu.show(at)
  front = 'something-else'
  menu.show({ x: 1, y: 2 })
  menu.close('esc')
  assert.deepEqual(calls.slice(-2), [['activate', 'editor'], 'hide'])
})

test('拿不到 user32 或叫不回原来的窗口：藏窗时前台落到了小岛上、小岛本来又不在前台，让它 blur 让开', () => {
  const one = setup({ user32: null, hideFocus: true })
  one.menu.show(at)
  one.menu.close('esc')
  assert.deepEqual(one.calls.slice(1), ['hide', 'blur'])
  const two = setup({ ok: false, hideFocus: true })
  two.menu.show(at)
  two.menu.close('esc')
  assert.deepEqual(two.calls.slice(1), [['activate', 'cursor'], 'hide', ['activate', 'cursor'], 'blur'])
})

test('菜单窗弹不出来：不算开着，前台还回去，错照样抛给壳记日志', () => {
  const { calls, menu } = setup({ error: new Error('boom') })
  assert.throws(() => menu.show(at), /boom/)
  assert.equal(menu.isOpen(), false)
  assert.deepEqual(calls.slice(1), [['activate', 'cursor'], 'hide'])
})

test('页面一直没画出来（stuck）：跟 Esc 一样还前台', () => {
  const { calls, menu } = setup({ before: 'editor' })
  menu.show(at)
  menu.close('stuck')
  assert.deepEqual(calls.slice(1), [['activate', 'editor'], 'hide'])
})

test('菜单窗没拿到前台时兜底：在菜单外面新按下一键就收；按在菜单窗里、开盯时已经按着的不算', () => {
  let down = true // 开盯那一下右键还没松
  let inside = false
  let tick = null
  const outside = []
  const stop = watchOutsidePress({
    down: () => down,
    inside: () => inside,
    onOutside: () => outside.push('outside'),
    timer: { set: (fn) => { tick = fn; return 1 }, clear: () => { tick = null } },
  })
  tick()
  assert.deepEqual(outside, [], '开盯时已经按着的不算')
  down = false; tick()
  inside = true; down = true; tick()
  assert.deepEqual(outside, [], '按在菜单窗里，页面自己管')
  down = false; tick()
  inside = false; down = true; tick()
  tick()
  assert.deepEqual(outside, ['outside'], '按一下只算一次')
  down = false; tick(); down = true; tick()
  assert.equal(outside.length, 2)
  stop()
  assert.equal(tick, null, '收了就不盯了')
  // 问不到（koffi 出错）当没按
  const quiet = []
  let t2 = null
  watchOutsidePress({ down: () => { throw new Error('boom') }, inside: () => false, onOutside: () => quiet.push(1), timer: { set: (fn) => { t2 = fn; return 1 }, clear: () => {} } })
  t2(); t2()
  assert.deepEqual(quiet, [])
})
