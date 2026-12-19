// 用户发出去的话不能凭空没了（0.5.2 ux x2e2 P2-5）：
// - 页面那头：主进程收下了这句话才清输入框；没收下就留着（发不出去就别清）
// - 主进程那头：页面看到的跟现在的状态差一步时（上一轮还在收尾），按现在实际的来，
//   不把那句话丢掉（原来：页面说开着新轮、主进程在忙，那句静悄悄没了，日志里一点记号都没有）

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createSender } from '../../app/task/send.mjs'
import { createRunner } from '../../app/task/run.mjs'
import { createHistory } from '../../app/task/history.mjs'

const roots = []
const delay = (ms) => new Promise((done) => setTimeout(done, ms))

test.after(() => {
  for (const dir of roots) { try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* Windows 上进程刚收掉还占着文件：删不掉就留给系统清 */ } }
})

// 假的壳：跑一轮，dsh 那边只给一个能插话的把手
function harness(over = {}) {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-send-run-'))
  roots.push(root)
  const history = createHistory({ tasksDir: root, newsDir: join(root, 'news') })
  const seen = { views: [], logs: [], runs: [] }
  let finish = null
  const runner = createRunner({
    root: () => join(root, '桌伴'),
    model: () => ({ ok: true, apiKey: 'k', env: {}, patchTexts: [], model: { value: 'm', effort: null }, vendor: 'v', free: false }),
    log: (event, data) => seen.logs.push([event, data]),
    onView: (view) => seen.views.push(view),
    onPet: () => {},
    onRecent: () => {},
    history,
    prepareTask: () => ({ kind: 'files', workspace: join(root, 'ws'), copied: [], skipped: [], snapshot: [] }),
    snapshotWorkspace: () => [],
    finishTask: () => ({ snapshot: [], outputs: [] }),
    deliverOutput: (input) => ({ to: input.name, name: input.name, locked: false }),
    clearWorkspace: () => {},
    runTask: (options) => {
      seen.runs.push(options)
      const handle = {
        sessionId: 's1',
        cancel() { this.cancelled = true },
        steer: (text) => (over.steer ? over.steer(text, seen) : Promise.resolve({ ok: true, mode: 'steer' })),
        done: new Promise((resolve) => { finish = resolve }),
      }
      return handle
    },
  })
  // 这一轮收场
  const settle = async (status = 'done') => {
    for (let i = 0; i < 200 && !finish; i += 1) await delay(5)
    assert.ok(finish, '这一轮没起来')
    finish({ type: 'end', taskId: seen.runs[seen.runs.length - 1].taskId, at: 9, status })
    for (let i = 0; i < 200 && runner.view().phase !== 'done'; i += 1) await delay(5)
  }
  return { runner, seen, settle }
}

async function until(predicate) {
  for (let i = 0; i < 300 && !predicate(); i += 1) await delay(5)
}

test('页面：主进程收下了那句话才清输入框', () => {
  const input = { value: '那句话' }
  const sent = []
  const view = { blocks: [] }
  const saved = []
  const sender = createSender({ input, drafts: { save: () => saved.push(input.value) }, act: (one) => sent.push(one), view: () => view })
  assert.equal(sender.send('那句话', 'send'), true)
  assert.deepEqual(sent, [{ type: 'send', text: '那句话' }])
  assert.equal(input.value, '那句话', '还没收下：输入框里的字留着，用户看得见')
  // 主进程把这句收下了：对话里多了一句「我说的」
  view.blocks = [{ kind: 'user', round: 1, text: '那句话' }]
  assert.equal(sender.confirm(), true)
  assert.equal(input.value, '', '收下了才清')
  assert.deepEqual(saved, [''], '草稿也跟着清')
})

test('页面：主进程没收下那句话：字留着，用户还能再发', () => {
  const input = { value: '那句话' }
  const view = { blocks: [] }
  const sender = createSender({ input, drafts: { save: () => {} }, act: () => {}, view: () => view })
  sender.send('那句话', 'send')
  // 别的消息进来了，这句没被收下
  view.blocks = [{ kind: 'reply', round: 1, text: '好的' }]
  assert.equal(sender.confirm(), false)
  assert.equal(input.value, '那句话', '没收下就别清')
  assert.equal(sender.pending(), '那句话')
})

test('页面：刚交出去的同一句别交两遍（回车按两下、钮点两下）', () => {
  const input = { value: '那句话' }
  const sent = []
  const sender = createSender({ input, drafts: { save: () => {} }, act: (one) => sent.push(one), view: () => ({ blocks: [] }) })
  assert.equal(sender.send('那句话', 'send'), true)
  assert.equal(sender.send('那句话', 'send'), false)
  assert.equal(sent.length, 1)
})

test('主进程：页面以为闲着、其实在忙：那句话插进这一轮，不丢', async () => {
  const h = harness()
  h.runner.act({ type: 'send', text: '第一句' })
  await until(() => h.seen.runs.length === 1)
  // 页面那头还当它闲着（差一步）：又发了一句
  h.runner.act({ type: 'send', text: '第二句' })
  await until(() => h.runner.view().blocks.some((one) => one.kind === 'steer' && one.text === '第二句'))
  const bubble = h.runner.view().blocks.find((one) => one.kind === 'steer' && one.text === '第二句')
  assert.ok(bubble, '那句话插进这一轮了，没丢')
  assert.equal(h.seen.runs.length, 1, '没另起一轮')
  assert.ok(h.seen.logs.some(([event]) => event === 'send-rerouted'), '记一行日志')
})

test('主进程：页面以为在忙、其实刚收完：那句话开新一轮，不丢', async () => {
  const h = harness()
  h.runner.act({ type: 'send', text: '第一句' })
  await until(() => h.seen.runs.length === 1)
  await h.settle()
  // 页面那头还当它在干活（差一步）：又发了一句
  h.runner.act({ type: 'steer', text: '第二句' })
  await until(() => h.seen.runs.length === 2)
  assert.equal(h.seen.runs.length, 2, '那句话开新一轮了，没丢')
  assert.equal(h.seen.runs[1].prompt, '第二句')
  assert.ok(h.seen.logs.some(([event]) => event === 'send-rerouted'), '记一行日志')
})
