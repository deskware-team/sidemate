// 退出前问一声：还有伙伴在干活时，退出去之前先弹个系统确认框。
// 问话框开着的时候别的收尾一样都不跑：点了「先不退」活还在跑，常驻进程也还在。

import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { guardQuit } from '../../app/task/quit-guard.mjs'

// 假的 app：跟 electron 的顺序一样——quit() 走一遍 before-quit，没被挡下才走 will-quit
function fakeApp() {
  const app = new EventEmitter()
  app.quit = () => {
    const event = quitEvent()
    app.emit('before-quit', event)
    if (!event.prevented) app.emit('will-quit')
  }
  return app
}

function quitEvent() {
  return { prevented: false, preventDefault() { this.prevented = true } }
}

// 假的问话框：answer 是用户点了哪个（0 是「退出」，1 是「先不退」）
function fakeDialog(answer) {
  const dialog = { calls: 0 }
  dialog.showMessageBox = async () => { dialog.calls += 1; return { response: answer } }
  return dialog
}

const tick = () => new Promise((done) => setImmediate(done))

// 有一个伙伴在干活
const busy = [{ name: '公文', text: '把年度工作总结做成一份 10 页的汇报' }]

test('有活时点退出：问话框弹着，别的收尾一样都不跑', async () => {
  const app = fakeApp()
  const dialog = fakeDialog(1)
  let closed = 0
  let cleaned = 0
  app.on('will-quit', () => { cleaned += 1 })
  guardQuit({ busy: () => busy, win: null, onQuit: () => { closed += 1 }, app, dialog })

  app.quit() // 用户点了「退出」
  await tick()
  assert.equal(dialog.calls, 1, '有活：问话框弹出来了')
  assert.equal(closed, 0, '还没答：不能收摊')
  assert.equal(cleaned, 0, '还没答：常驻进程不能关')
})

test('有活时点退出：用户点了「先不退」，活还在跑', async () => {
  const app = fakeApp()
  const dialog = fakeDialog(1)
  let closed = 0
  let cleaned = 0
  app.on('will-quit', () => { cleaned += 1 })
  guardQuit({ busy: () => busy, win: null, onQuit: () => { closed += 1 }, app, dialog })

  app.quit()
  await tick()
  await tick()
  assert.equal(dialog.calls, 1, '问了一次')
  assert.equal(closed, 0, '先不退：不收摊')
  assert.equal(cleaned, 0, '先不退：常驻进程还在')
  // 再点一次「退出」：还要问一遍（不能问过一次就再也退不出去）
  app.quit()
  await tick()
  assert.equal(dialog.calls, 2, '再点一次：再问一遍')
  assert.equal(cleaned, 0, '还没答：常驻进程还在')
})

test('有活时点退出：用户点了「退出」，收尾都跑了', async () => {
  const app = fakeApp()
  const dialog = fakeDialog(0)
  let closed = 0
  let cleaned = 0
  app.on('will-quit', () => { cleaned += 1 })
  guardQuit({ busy: () => busy, win: null, onQuit: () => { closed += 1 }, app, dialog })

  app.quit()
  await tick()
  await tick()
  assert.equal(dialog.calls, 1, '问过了')
  assert.equal(closed, 1, '点了退出：收摊')
  assert.equal(cleaned, 1, '点了退出：常驻进程收掉了')
})

test('没有活：直接退，收尾都跑了', async () => {
  const app = fakeApp()
  const dialog = fakeDialog(0)
  let closed = 0
  let cleaned = 0
  app.on('will-quit', () => { cleaned += 1 })
  guardQuit({ busy: () => [], win: null, onQuit: () => { closed += 1 }, app, dialog })

  app.quit()
  await tick()
  assert.equal(dialog.calls, 0, '没有活：不问')
  assert.equal(closed, 1, '直接退：收摊')
  assert.equal(cleaned, 1, '直接退：常驻进程收掉了')
})

test('关机注销：不问，直接退', async () => {
  const app = fakeApp()
  const dialog = fakeDialog(0)
  let closed = 0
  let cleaned = 0
  app.on('will-quit', () => { cleaned += 1 })
  guardQuit({ busy: () => busy, win: null, onQuit: () => { closed += 1 }, app, dialog })

  app.emit('session-end') // 系统要收了
  app.quit()
  await tick()
  assert.equal(dialog.calls, 0, '关机注销：不问')
  assert.equal(closed, 1, '关机注销：收摊')
  assert.equal(cleaned, 1, '关机注销：常驻进程收掉了')
})
