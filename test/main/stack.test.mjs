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
