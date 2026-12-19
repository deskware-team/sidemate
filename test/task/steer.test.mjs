// 干活中途插一句：任务窗这一层。
// - 插进去的话立刻冒成「我说的」气泡，还没回音时气泡左边一个小转圈（插进去了、排队都一样；
//   12-15 审：原来下面那行灰字「已发送，正在等待模型响应」（St502）去掉了，换成转圈）
// - 插的话进对话历史，重新打开还看得到
// - 插不进去就排队：这一轮干完把那句发出去
// - 干活中输入框不锁

import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { createRunner } from '../../app/task/run.mjs'
import { createHistory } from '../../app/task/history.mjs'
import { enqueueSteer, flushQueued, lateQueued } from '../../app/task/steer-queue.mjs'
import { t } from '../../app/copy/copy.mjs'

const page = readFileSync(join(dirname(new URL(import.meta.url).pathname.replace(/^\//, '')), '../../app/task/task.js'), 'utf8')
const roots = []
const delay = (ms) => new Promise((done) => setTimeout(done, ms))

test.after(() => {
  for (const dir of roots) { try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* Windows 上进程刚收掉还占着文件：删不掉就留给系统清 */ } }
})

// 假的壳：dsh 那边只给一个能插话的把手，插话走哪条路由 mode 说了算
function harness(over = {}) {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-steer-run-'))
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
    prepareTask: () => ({
      kind: 'files', workspace: join(root, 'ws'),
      copied: [], skipped: [], snapshot: [],
    }),
    snapshotWorkspace: () => [],
    finishTask: () => ({ snapshot: [], outputs: [] }),
    deliverOutput: (input) => ({ to: input.name, name: input.name, locked: false }),
    clearWorkspace: () => {},
    runTask: (options) => {
      seen.runs.push(options)
      const handle = {
        sessionId: 's1',
        cancel() { this.cancelled = true },
        steer: (text) => over.steer ? over.steer(text, seen) : Promise.resolve({ ok: true, mode: 'steer' }),
        done: new Promise((resolve) => { finish = resolve }),
      }
      return handle
    },
  })
  // 这轮干完了（收尾那一段由 runner 自己走）
  const settle = async (status = 'done') => {
    for (let i = 0; i < 200 && !finish; i += 1) await delay(5)
    assert.ok(finish, '这一轮没起来')
    finish({ type: 'end', taskId: seen.runs[seen.runs.length - 1].taskId, at: 9, status })
    for (let i = 0; i < 200 && runner.view().phase !== 'done'; i += 1) await delay(5)
  }
  return { runner, seen, settle, history, root }
}

async function until(predicate) {
  for (let i = 0; i < 300 && !predicate(); i += 1) await delay(5)
}

test('插进去：气泡立刻冒出来，还没回音时左边一个转圈，下面不再写灰字', async () => {
  const h = harness()
  h.runner.act({ type: 'send', text: '照范本，用这些材料写一份本周周报。' })
  await until(() => h.seen.runs.length === 1)
  h.runner.act({ type: 'steer', text: '只写销售和库存两块就行' })
  await until(() => h.runner.view().blocks.some((one) => one.kind === 'steer' && one.status === 'steer'))
  const view = h.runner.view()
  const bubble = view.blocks.find((one) => one.kind === 'steer')
  assert.ok(bubble, JSON.stringify(view.blocks))
  assert.equal(bubble.text, '只写销售和库存两块就行')
  assert.equal(bubble.status, 'steer')
  // 灰字那行没了：labels 里不再有 steer，页面上没有 .snote 那一行
  assert.equal(view.labels.steer, undefined)
  assert.equal(page.includes('labels.steer'), false)
  assert.equal(page.includes("'snote'"), false)
  // 还没回音（status 有值）：气泡左边一个转圈
  assert.match(page, /if \(block\.status\) \{[\s\S]*?spin\.className = 'sspin'/)
  // 插进去了：这一轮照常干完，不另起一轮
  await h.settle()
  await delay(20)
  assert.equal(h.seen.runs.length, 1)
  // 这一轮干完了：转圈收起来
  assert.equal(h.runner.view().blocks.find((one) => one.kind === 'steer').status, '')
})

test('插进去以后模型说了话：转圈收起来', async () => {
  const h = harness()
  h.runner.act({ type: 'send', text: '写周报' })
  await until(() => h.seen.runs.length === 1)
  h.runner.act({ type: 'steer', text: '怎么样了？' })
  await until(() => h.runner.view().blocks.some((one) => one.kind === 'steer' && one.status === 'steer'))
  h.seen.runs[0].onEvent({ type: 'reply', taskId: h.seen.runs[0].taskId, text: '快好了，正在排版。' })
  await until(() => h.runner.view().blocks.some((one) => one.kind === 'reply'))
  const steer = h.runner.view().blocks.find((one) => one.kind === 'steer')
  assert.equal(steer.status, '', '模型已经回了话，不再转圈')
  await h.settle()
})

test('插不进去：排队等这一轮干完就发（不停下这一步重发）', async () => {
  const h = harness({ steer: () => Promise.resolve({ ok: false, mode: 'queue' }) })
  h.runner.act({ type: 'send', text: '照范本，用这些材料写一份本周周报。' })
  await until(() => h.seen.runs.length === 1)
  h.runner.act({ type: 'steer', text: '只写销售和库存两块就行' })
  await until(() => h.runner.view().blocks.some((one) => one.kind === 'steer' && one.status === 'queue'))
  // 排着队也是转圈（status 有值），不另写一行
  assert.equal(h.runner.view().labels.steer, undefined)
  assert.equal(h.seen.runs.length, 1, '这一轮没被停下重发')
  // 这一轮干完了，那句就发出去（接着同一个会话说）
  await h.settle()
  await until(() => h.seen.runs.length === 2)
  assert.equal(h.seen.runs[1].prompt, '只写销售和库存两块就行')
  assert.equal(h.seen.runs[1].sessionId, 's1', '接着同一个会话')
  // 第二轮也干完了：排队那句只发一次（干完那条路和停下那条路不双发）
  await h.settle()
  await delay(20)
  assert.equal(h.seen.runs.length, 2, '排队那句只发一次')
})

test('插话排了队：后面的几句跟着排，不超车；这一轮做完合成一轮发出去，不多一个气泡', async () => {
  const calls = []
  // 第一句插不进去（排队），后面的本来是插得进去的：不能超车
  const h = harness({ steer: (text) => { calls.push(text); return Promise.resolve({ ok: false, mode: calls.length === 1 ? 'queue' : 'steer' }) } })
  h.runner.act({ type: 'send', text: '写一段 300 字左右的短文。' })
  await until(() => h.seen.runs.length === 1)
  h.runner.act({ type: 'steer', text: '插话一：里面要写到雪。' })
  h.runner.act({ type: 'steer', text: '插话二：里面要写到梅花。' })
  h.runner.act({ type: 'steer', text: '插话三：最后一句写春天快来了。' })
  await until(() => h.runner.view().blocks.filter((one) => one.kind === 'steer' && one.status).length === 3)
  // 第一句排着队，后面的几句跟着排：模型那头只挨了第一句
  assert.deepEqual(calls, ['插话一：里面要写到雪。'])
  // 三个插话气泡，顺序照说的
  assert.deepEqual(h.runner.view().blocks.filter((one) => one.kind === 'steer').map((one) => one.text), ['插话一：里面要写到雪。', '插话二：里面要写到梅花。', '插话三：最后一句写春天快来了。'])
  // 这一轮干完了：排队的三句合成一轮发出去，顺序照说的
  await h.settle()
  await until(() => h.seen.runs.length === 2)
  assert.equal(h.seen.runs[1].prompt, '插话一：里面要写到雪。\n插话二：里面要写到梅花。\n插话三：最后一句写春天快来了。')
  // 气泡不重复：用户气泡还是原来那一句（插话的气泡已经画过了），插话气泡还是三个
  const blocks = h.runner.view().blocks
  assert.deepEqual(blocks.filter((one) => one.kind === 'user').map((one) => one.text), ['写一段 300 字左右的短文。'])
  assert.equal(blocks.filter((one) => one.kind === 'steer').length, 3)
})

test('插话都插进去了：按说的顺序送到模型，不另起一轮', async () => {
  const calls = []
  const h = harness({ steer: (text) => { calls.push(text); return Promise.resolve({ ok: true, mode: 'steer' }) } })
  h.runner.act({ type: 'send', text: '写一段 300 字左右的短文。' })
  await until(() => h.seen.runs.length === 1)
  h.runner.act({ type: 'steer', text: '插话一：里面要写到雪。' })
  h.runner.act({ type: 'steer', text: '插话二：里面要写到梅花。' })
  h.runner.act({ type: 'steer', text: '插话三：最后一句写春天快来了。' })
  await until(() => h.runner.view().blocks.filter((one) => one.kind === 'steer' && one.status).length === 3)
  assert.deepEqual(calls, ['插话一：里面要写到雪。', '插话二：里面要写到梅花。', '插话三：最后一句写春天快来了。'])
  assert.equal(h.seen.runs.length, 1, '都插进这一轮了，不另起一轮')
  await h.settle()
})

test('插的话进对话历史：重新打开还看得到，顺序在原来那句后面', async () => {
  const h = harness()
  h.runner.act({ type: 'send', text: '照范本，用这些材料写一份本周周报。' })
  await until(() => h.seen.runs.length === 1)
  h.runner.act({ type: 'steer', text: '只写销售和库存两块就行' })
  await until(() => h.runner.view().blocks.some((one) => one.kind === 'steer'))
  const list = h.history.list({})
  assert.equal(list.length, 1)
  const record = h.history.get(list[0].id)
  const mine = record.messages.filter((one) => one.role === 'me').map((one) => one.text)
  assert.deepEqual(mine, ['照范本，用这些材料写一份本周周报。', '只写销售和库存两块就行'])
  await h.settle()
})

test('干活中输入框不锁：能打字能发，占位字还是那一句', async () => {
  const h = harness()
  h.runner.act({ type: 'send', text: '照范本，用这些材料写一份本周周报。' })
  await until(() => h.seen.runs.length === 1)
  const view = h.runner.view()
  assert.equal(view.phase, 'working')
  assert.equal(view.input.canSend, true)
  assert.equal(view.input.hint, t('input.hint'))
  // 插的那句下面不再有灰字（St502 删了，换成气泡左边的转圈）
  assert.equal(view.labels.steer, undefined)
  // 页面在干活中发出去的是插话，不是新开一轮
  assert.match(page, /view\.phase === 'working' \? 'steer' : 'send'/)
  // 干活中直接走 send：不另起一轮（页面上干活中发的是插话；拖进来的文件见 attach.test.mjs）
  h.runner.act({ type: 'send', text: '再开一轮' })
  await delay(30)
  assert.equal(h.seen.runs.length, 1, '干活中不该起第二轮')
  await h.settle()
})

//：点了停下、旧轮还没退完（dsh 还没回 end cancelled）就发下一句：路由成插话、dsh 回「排队」。
// 原来这一轮以 cancelled 收场时提前 return，排队的那句永远发不出去（气泡画了、输入框清了，伙伴回到空闲）。
// 现在：收场后那句另起一轮发出去，对话里只有一个气泡、历史里只记一次，拿到回复。时序用手控的 finish，不靠真等
test('停下后旧轮还没退完就发下一句：排着队的那句在停下收场后另起一轮发出去，只一个气泡、只记一次', async () => {
  const h = harness({ steer: () => Promise.resolve({ ok: false, mode: 'queue' }) })
  h.runner.act({ type: 'send', text: '写一段 200 行的说明' })
  await until(() => h.seen.runs.length === 1)
  h.runner.act({ type: 'stop' })
  assert.equal(h.runner.view().phase, 'working', '旧轮还没退完：主进程还当它在跑')
  h.runner.act({ type: 'send', text: '改成写 20 行就行' })
  assert.ok(h.seen.logs.some(([event, data]) => event === 'send-rerouted' && data.to === 'steer'), '这句被当成插话')
  await until(() => h.runner.view().blocks.some((one) => one.kind === 'steer' && one.status === 'queue'))
  assert.equal(h.seen.runs.length, 1, '还没收场：不抢着开第二轮')
  // dsh 这时才回 end cancelled
  await h.settle('cancelled')
  await until(() => h.seen.runs.length === 2)
  assert.equal(h.seen.runs.length, 2, '排着队的那句另起了一轮')
  assert.equal(h.seen.runs[1].prompt, '改成写 20 行就行')
  assert.equal(h.seen.runs[1].sessionId, 's1', '接着同一个会话')
  assert.equal(h.runner.view().phase, 'working', '新的一轮在跑，不是回到空闲')
  // 新一轮拿到回复
  h.seen.runs[1].onEvent({ type: 'reply', taskId: h.seen.runs[1].taskId, text: '好的，改成 20 行。' })
  await h.settle()
  await delay(20)
  assert.equal(h.seen.runs.length, 2, '只发一次，不重复开轮')
  const blocks = h.runner.view().blocks
  assert.deepEqual(blocks.filter((one) => one.kind === 'user').map((one) => one.text), ['写一段 200 行的说明'], '不多画一个用户气泡')
  assert.deepEqual(blocks.filter((one) => one.kind === 'steer').map((one) => one.text), ['改成写 20 行就行'], '新那句只一个气泡')
  assert.ok(blocks.some((one) => one.kind === 'reply' && one.text === '好的，改成 20 行。'), '拿到了回复')
  const record = h.history.get(h.history.list({})[0].id)
  assert.deepEqual(record.messages.filter((one) => one.role === 'me').map((one) => one.text), ['写一段 200 行的说明', '改成写 20 行就行'], '历史里那句只记一次')
})

// 插话那头回「排队」回得比 end cancelled 还晚：这一轮已经收过场了，那句也照样另起一轮发出去
test('停下后插话那头回得比收场晚：那句照样另起一轮发出去，只发一次', async () => {
  let answer = null
  const h = harness({ steer: () => new Promise((resolve) => { answer = resolve }) })
  h.runner.act({ type: 'send', text: '写一段 200 行的说明' })
  await until(() => h.seen.runs.length === 1)
  h.runner.act({ type: 'stop' })
  h.runner.act({ type: 'send', text: '改成写 20 行就行' })
  await until(() => answer)
  await h.settle('cancelled')
  await until(() => h.runner.view().phase !== 'working')
  assert.equal(h.seen.runs.length, 1, '插话那头还没回：还不知道收没收下')
  answer({ ok: false, mode: 'queue' })
  await until(() => h.seen.runs.length === 2)
  assert.equal(h.seen.runs[1].prompt, '改成写 20 行就行')
  await h.settle()
  await delay(20)
  assert.equal(h.seen.runs.length, 2, '只发一次')
  assert.equal(h.runner.view().blocks.filter((one) => one.kind === 'steer').length, 1)
})

// 排队的那几句：收场时只发一次；桌伴正在退出（abandoned）不发
test('排队的插话收场时只发一次，桌伴退出时不发', () => {
  const sent = []
  const feed = (event) => sent.push(event)
  let n = 0
  const round = { queued: '', queuedTail: '', queuedUnnoted: false }
  enqueueSteer(round, '一', '', true)
  enqueueSteer(round, '二', '', true)
  flushQueued(round, feed, () => `r${(n += 1)}`)
  flushQueued(round, feed, () => `r${(n += 1)}`)
  assert.deepEqual(sent, [{ type: 'send', text: '一\n二', tail: '', runId: 'r1', noted: true, steered: true }])
  const gone = { queued: '', queuedTail: '', queuedUnnoted: false, abandoned: true }
  enqueueSteer(gone, '三', '', true)
  flushQueued(gone, feed, () => 'x')
  assert.equal(sent.length, 1, '桌伴退出：不另起一轮')
})

// 插话那头回「排队」时这一轮已经收过场：还没收场的不动；后面已经开了一轮就排到那一轮里（不超车、不抢着开轮）
test('收场后才排上的插话：没收场不动，后面开了新一轮就跟着那一轮排', () => {
  const sent = []
  const feed = (event) => sent.push(event)
  const old = { queued: '', queuedTail: '', queuedUnnoted: false }
  enqueueSteer(old, '早', '', true)
  lateQueued(old, old, feed, () => 'r0')
  assert.equal(sent.length, 0, '这一轮还没收场：等收场时再发')
  flushQueued(old, feed, () => 'r1')
  assert.equal(sent.length, 1)
  const next = { queued: '', queuedTail: '', queuedUnnoted: false }
  enqueueSteer(old, '晚', '', true)
  lateQueued(old, next, feed, () => 'r2')
  assert.equal(sent.length, 1, '新一轮在跑：不另起一轮')
  assert.equal(old.queued, '', '从收过场的那一轮挪走了')
  assert.equal(next.queued, '晚', '排到新一轮里，等它收场一起发')
  flushQueued(next, feed, () => 'r3')
  assert.deepEqual(sent.map((one) => [one.text, one.runId]), [['早', 'r1'], ['晚', 'r3']])
})
