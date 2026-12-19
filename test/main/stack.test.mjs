// 窗口叠放（app/main/stack.mjs）：拿假的窗模拟 Windows 的 z 序，数一遍层级。
// 假窗：order 是从上到下的一条线，置顶窗在前面一段；moveTop 提到自己那一段最前，
// moveAbove(id) 插到那个窗紧上面（跟 Electron 在 Windows 上的做法一样）。

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createStack } from '../../app/main/stack.mjs'

function desk() {
  const order = []
  const byId = new Map()
  function fix() {
    // 置顶的一段永远在普通的一段上面
    const top = order.filter((w) => w.top)
    const rest = order.filter((w) => !w.top)
    order.splice(0, order.length, ...top, ...rest)
  }
  function make(name, { top = false, visible = true } = {}) {
    const handlers = {}
    const w = {
      name, top, visible,
      isDestroyed: () => false,
      isVisible: () => w.visible,
      isMinimized: () => false,
      isAlwaysOnTop: () => w.top,
      setAlwaysOnTop: (flag) => {
        w.top = !!flag
        order.splice(order.indexOf(w), 1)
        // 设成置顶 / 取消置顶：Windows 把它放到新那一段的最前
        const at = flag ? 0 : order.findIndex((x) => !x.top)
        order.splice(at < 0 ? order.length : at, 0, w)
        fix()
      },
      moveTop: () => {
        order.splice(order.indexOf(w), 1)
        const at = w.top ? 0 : order.findIndex((x) => !x.top)
        order.splice(at < 0 ? order.length : at, 0, w)
      },
      getMediaSourceId: () => `window:${name}:0`,
      moveAbove: (id) => {
        const other = byId.get(id)
        order.splice(order.indexOf(w), 1)
        order.splice(order.indexOf(other), 0, w)
        // 插到普通窗上面的置顶窗会丢掉置顶（Windows 的规矩）
        if (w.top && !other.top) w.top = false
        fix()
      },
      on: (event, fn) => { (handlers[event] ||= []).push(fn) },
      emit: (event) => { for (const fn of handlers[event] || []) fn() },
      // 用户点了这个窗：系统把它激活到自己那一段的最前
      click: () => { w.moveTop(); w.emit('focus') },
    }
    byId.set(w.getMediaSourceId(), w)
    order.push(w)
    fix()
    return w
  }
  return { make, names: () => order.map((w) => w.name) }
}

test('设置窗打开：压在置顶的任务窗上面，任务窗还在小岛上面', () => {
  const d = desk()
  const other = d.make('别的程序')
  const island = d.make('小岛', { top: true })
  const task = d.make('任务窗', { top: true })
  task.moveTop()
  const s = createStack()
  s.setTask(() => task)
  s.setIsland(() => island)
  const settings = d.make('设置')
  s.addFront(settings)
  settings.click()
  assert.deepEqual(d.names(), ['设置', '任务窗', '小岛', '别的程序'])
  assert.equal(settings.isAlwaysOnTop(), true)
  void other
})

test('任务窗定期抢层级：设置露着时只抢到小岛上面，不越过设置', () => {
  const d = desk()
  const island = d.make('小岛', { top: true })
  const task = d.make('任务窗', { top: true })
  const s = createStack()
  s.setTask(() => task)
  s.setIsland(() => island)
  const settings = d.make('设置')
  s.addFront(settings)
  settings.click()
  // 小岛自己说了一遍层级（提到最前）
  island.moveTop()
  assert.deepEqual(d.names(), ['小岛', '设置', '任务窗'])
  s.raiseTask(task)
  assert.deepEqual(d.names(), ['设置', '任务窗', '小岛'])
})

test('点聊天窗：聊天窗拿到焦点，设置和预览摆回它上面，最近点的在最上', () => {
  const d = desk()
  const island = d.make('小岛', { top: true })
  const task = d.make('任务窗', { top: true })
  const s = createStack()
  s.setTask(() => task)
  s.setIsland(() => island)
  task.on('focus', () => s.raiseTask(task))
  const settings = d.make('设置')
  const preview = d.make('预览')
  s.addFront(settings)
  s.addFront(preview)
  settings.click()
  preview.click()
  task.click()
  assert.deepEqual(d.names(), ['预览', '设置', '任务窗', '小岛'])
})

test('任务窗收起：设置退回普通窗，不压着别的程序', () => {
  const d = desk()
  const island = d.make('小岛', { top: true })
  const task = d.make('任务窗', { top: true })
  const s = createStack()
  s.setTask(() => task)
  s.setIsland(() => island)
  const settings = d.make('设置')
  s.addFront(settings)
  settings.click()
  task.visible = false
  s.liftFronts()
  assert.equal(settings.isAlwaysOnTop(), false)
  const browser = d.make('浏览器')
  browser.click()
  assert.deepEqual(d.names().slice(0, 2), ['小岛', '任务窗'])
  assert.ok(d.names().indexOf('浏览器') < d.names().indexOf('设置'))
})

test('没勾置顶：任务窗、设置都是普通窗，设置照样在任务窗上面', () => {
  const d = desk()
  const island = d.make('小岛')
  const task = d.make('任务窗')
  const s = createStack()
  s.setTask(() => task)
  s.setIsland(() => island)
  task.on('focus', () => s.raiseTask(task))
  const settings = d.make('设置')
  s.addFront(settings)
  settings.click()
  task.click()
  assert.deepEqual(d.names().slice(0, 3), ['设置', '任务窗', '小岛'])
  assert.equal(settings.isAlwaysOnTop(), false)
})

test('任务窗临时置顶（托盘叫回、小岛没勾置顶）：不往小岛后面插，免得丢了置顶', () => {
  const d = desk()
  const island = d.make('小岛')
  const task = d.make('任务窗', { top: true })
  const s = createStack()
  s.setTask(() => task)
  s.setIsland(() => island)
  const settings = d.make('设置')
  s.addFront(settings)
  settings.click()
  s.raiseTask(task)
  assert.equal(task.isAlwaysOnTop(), true)
  assert.deepEqual(d.names().slice(0, 2), ['设置', '任务窗'])
})

test('平级窗（12-16 P0「任务窗和浏览器窗抢谁在前」）：谁被点到谁在前，点任务窗不会被浏览器窗摆回去', () => {
  const d = desk()
  const island = d.make('小岛', { top: true })
  const task = d.make('任务窗', { top: true })
  task.moveTop()
  const s = createStack()
  s.setTask(() => task)
  s.setIsland(() => island)
  task.on('focus', () => s.raiseTask(task))
  const browser = d.make('浏览器')
  s.addPeer(browser)
  browser.click()
  assert.deepEqual(d.names(), ['浏览器', '任务窗', '小岛'], '点浏览器：它在前，并且跟任务窗一起置顶')
  assert.equal(browser.isAlwaysOnTop(), true)
  task.click()
  assert.deepEqual(d.names(), ['任务窗', '浏览器', '小岛'], '点任务窗：任务窗在前，浏览器不被摆回去')
  task.click()
  assert.deepEqual(d.names(), ['任务窗', '浏览器', '小岛'], '再点一次也不闪')
  browser.click()
  assert.deepEqual(d.names(), ['浏览器', '任务窗', '小岛'])
})

test('平级窗：任务窗收起退回普通窗；任务窗没勾置顶时也是普通窗，照样谁点谁在前', () => {
  const d = desk()
  const other = d.make('别的程序')
  const island = d.make('小岛')
  const task = d.make('任务窗')
  const s = createStack()
  s.setTask(() => task)
  s.setIsland(() => island)
  task.on('focus', () => s.raiseTask(task))
  const browser = d.make('浏览器')
  const preview = d.make('预览')
  s.addPeer(browser)
  s.addPeer(preview)
  browser.click()
  preview.click()
  task.click()
  assert.deepEqual(d.names().slice(0, 3), ['任务窗', '预览', '浏览器'])
  assert.equal(browser.isAlwaysOnTop(), false)
  // 小岛叫回：任务窗临时置顶一下，平级窗跟着置顶，任务窗还在最前
  task.setAlwaysOnTop(true)
  s.raiseTask(task)
  assert.deepEqual(d.names().slice(0, 3), ['任务窗', '预览', '浏览器'], '临时置顶也不让平级窗跳到任务窗前面')
  // 临时置顶过了：任务窗退回普通窗，平级窗跟着退回，最后被提前的还是任务窗
  task.setAlwaysOnTop(false)
  s.liftFronts()
  assert.deepEqual(d.names().slice(0, 3), ['任务窗', '预览', '浏览器'])
  assert.equal(preview.isAlwaysOnTop(), false)
  // 任务窗收起：平级窗是普通窗，别的程序点了能盖住它们
  task.visible = false
  s.liftFronts()
  other.click()
  assert.equal(d.names()[0], '别的程序')
})

test('首次运行这类前窗照旧压在任务窗上面；平级窗不压', () => {
  const d = desk()
  const island = d.make('小岛', { top: true })
  const task = d.make('任务窗', { top: true })
  const s = createStack()
  s.setTask(() => task)
  s.setIsland(() => island)
  task.on('focus', () => s.raiseTask(task))
  const first = d.make('首次运行')
  const browser = d.make('浏览器')
  s.addFront(first)
  s.addPeer(browser)
  first.click()
  browser.click()
  task.click()
  assert.deepEqual(d.names().slice(0, 2), ['首次运行', '任务窗'], '前窗照旧在任务窗上面')
  assert.ok(d.names().indexOf('浏览器') > d.names().indexOf('任务窗'), '浏览器在任务窗下面（刚点的是任务窗）')
})

test('没有前窗露着：任务窗照旧提到最前', () => {
  const d = desk()
  const island = d.make('小岛', { top: true })
  const task = d.make('任务窗', { top: true })
  island.moveTop()
  const s = createStack()
  s.setTask(() => task)
  s.setIsland(() => island)
  s.raiseTask(task)
  assert.deepEqual(d.names(), ['任务窗', '小岛'])
})
