// 用户正看着这条对话时（任务窗开着、在前台、看着的就是它）：做完不弹系统通知，小岛照常换个样子。
// 其余情况照旧弹：任务窗收起来了、失焦了、在看别的对话。
// 「要你确认」（权限卡）、「等你回答」（问句收尾）也照同一条规则。

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createRunner } from '../../app/task/run.mjs'
import { createHistory } from '../../app/task/history.mjs'
import { clearWorkspace, copyMaterials, prepareTask } from '../../app/workspace/index.mjs'
import { reduce } from '../../app/pet/state.mjs'

const roots = []
const delay = (ms) => new Promise((done) => setTimeout(done, ms))

test.after(() => {
  for (const dir of roots) { try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* Windows 上进程刚收掉还占着文件：删不掉就留给系统清 */ } }
})

async function until(predicate, what = 'condition not reached') {
  for (let i = 0; i < 400 && !predicate(); i += 1) await delay(5)
  assert.ok(predicate(), what)
}

// 假壳：工作区用真的 prepareTask，dsh 是假的，每一轮由测试自己收尾
function harness(over = {}) {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-notify-'))
  roots.push(root)
  const desk = join(root, '桌伴')
  const history = createHistory({ tasksDir: join(desk, 'tasks'), newsDir: join(desk, 'news') })
  const seen = { handles: [], pet: [] }
  const runner = createRunner({
    root: () => desk,
    model: () => ({ ok: true, apiKey: 'k', env: {}, patchTexts: [], model: { value: 'm', effort: null }, vendor: 'v' }),
    extensions: ['.md'],
    copyMaterials,
    log: () => {},
    onPet: (event) => seen.pet.push(event),
    onView: () => {},
    onRecent: () => {},
    history,
    prepareTask: (input) => prepareTask({ ...input, root: desk }),
    snapshotWorkspace: () => [],
    finishTask: () => ({ snapshot: [], outputs: [] }),
    deliverOutput: () => ({ to: 'a', name: 'a', locked: false }),
    clearWorkspace: (dir) => clearWorkspace(dir, desk),
    runTask: (options) => {
      let finish = null
      const handle = {
        options,
        sessionId: `s-${seen.handles.length + 1}`,
        cancelled: false,
        cancel() {
          if (this.cancelled) return
          this.cancelled = true
          finish({ type: 'end', taskId: options.taskId, at: 9, status: 'cancelled' })
        },
        steer: () => Promise.resolve({ ok: true, mode: 'steer' }),
        done: new Promise((resolve) => { finish = resolve }),
        say: (event) => options.onEvent({ taskId: options.taskId, at: 1, ...event }),
        finish: (status = 'done') => finish({ type: 'end', taskId: options.taskId, at: 9, status }),
      }
      seen.handles.push(handle)
      return handle
    },
    ...over,
  })
  return { runner, seen, desk }
}

// 小岛那头收到这个事件以后会不会弹系统通知：走小岛自己的状态机算一遍
function wouldNotify(event) {
  const step = reduce({ mode: 'idle', taskId: null, message: '', artifact: '', notice: '', phase: '' }, event)
  return step.notify === true
}

const last = (seen, type) => seen.pet.filter((one) => one.type === type).at(-1)

test('正看着这条对话：做完不弹系统通知，小岛照常变成做完的样子', async () => {
  const h = harness()
  h.runner.feed({ type: 'window', foreground: true })
  h.runner.act({ type: 'send', text: '写周报' })
  await until(() => h.seen.handles.length === 1)
  h.seen.handles[0].say({ type: 'reply', text: '周报写好了' })
  h.seen.handles[0].finish()
  await until(() => h.runner.view().phase === 'done')
  const done = last(h.seen, 'end')
  assert.equal(done.status, 'done', '小岛收到做完了')
  assert.equal(done.notify, false, '不用弹系统通知')
  assert.equal(wouldNotify(done), false, '小岛那头真的不弹')
})

test('任务窗收起来了（失焦）：做完照旧弹系统通知', async () => {
  const h = harness()
  h.runner.feed({ type: 'window', foreground: false })
  h.runner.act({ type: 'send', text: '写周报' })
  await until(() => h.seen.handles.length === 1)
  h.seen.handles[0].finish()
  await until(() => h.runner.view().phase === 'done')
  const done = last(h.seen, 'end')
  assert.equal(done.status, 'done')
  assert.equal(done.notify, undefined, '照旧弹通知')
  assert.equal(wouldNotify(done), true, '小岛那头照旧弹')
})

test('在看别的对话：后台那条做完照旧弹系统通知', async () => {
  const h = harness()
  h.runner.feed({ type: 'window', foreground: true })
  h.runner.act({ type: 'send', text: '写周报' })
  await until(() => h.seen.handles.length === 1)
  const first = h.seen.handles[0]
  // 切去看别的对话：正看着的那条变成后台那条
  h.runner.feed({ type: 'new' })
  first.finish()
  await until(() => h.seen.pet.some((one) => one.type === 'end' && one.status === 'done'))
  const done = last(h.seen, 'end')
  assert.equal(done.notify, undefined, '看的不是它，照旧弹通知')
  assert.equal(wouldNotify(done), true)
})

test('要你确认（权限卡）：正看着时不弹系统通知', async () => {
  const h = harness()
  h.runner.feed({ type: 'window', foreground: true })
  h.runner.act({ type: 'send', text: '写周报' })
  await until(() => h.seen.handles.length === 1)
  h.seen.handles[0].say({ type: 'permission', id: 'p1', tool: 'write', target: 'a.md' })
  await until(() => h.seen.pet.some((one) => one.type === 'confirm'))
  const ask = last(h.seen, 'confirm')
  assert.equal(ask.notify, false, '不用弹系统通知')
  assert.equal(wouldNotify(ask), false)
})

test('等你回答（问句收尾）：正看着时不弹系统通知', async () => {
  const h = harness()
  h.runner.feed({ type: 'window', foreground: true })
  h.runner.act({ type: 'send', text: '写周报' })
  await until(() => h.seen.handles.length === 1)
  h.seen.handles[0].say({ type: 'reply', text: '要哪一份材料？' })
  h.seen.handles[0].finish()
  await until(() => h.runner.view().phase === 'asking')
  const ask = last(h.seen, 'ask')
  assert.equal(ask.notify, false, '不用弹系统通知')
  assert.equal(wouldNotify(ask), false)
})
