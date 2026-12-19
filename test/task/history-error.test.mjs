// 出错收场以后重开这段对话：横幅还在、那句话还在、「重试」钮还在（不出错时那行不进对话记录，
// 以前重开就什么都不剩了）。重试同一句：对话记录里不叠成两条气泡。

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { createSession } from '../../app/task/session.mjs'
import { createHistory } from '../../app/task/history.mjs'
import { restoreState } from '../../app/task/history-open.mjs'
import { reduceTask, toTaskView } from '../../app/task/state.mjs'
import { waitFor } from './wait.mjs'

const roots = []

after(() => {
  for (const dir of roots) { try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* Windows 上删不掉就留给系统清 */ } }
})

// 一条对话：真的记对话记录，模型那头是假的（只管收不收场）
function harness() {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-error-'))
  roots.push(root)
  const tasksDir = join(root, 'tasks')
  const folder = join(tasksDir, '20261214000000')
  mkdirSync(folder, { recursive: true })
  const history = createHistory({ tasksDir, newsDir: join(root, 'news'), now: () => Date.now() })
  const seen = { handles: [] }
  const deps = {
    history,
    model: () => ({
      ok: true, apiKey: 'k', env: {}, patchTexts: [],
      model: { value: '["k1","m"]', effort: null }, entry: 'k1', modelId: 'm', vendor: '测试通道',
    }),
    prepareTask: () => ({ kind: 'files', workspace: folder, copied: [], skipped: [], snapshot: [] }),
    clearWorkspace: () => {},
    runTask: (options) => {
      let done
      const promise = new Promise((resolve) => { done = resolve })
      const handle = {
        sessionId: 's1',
        done: promise,
        finish: (status) => done({ type: 'end', taskId: options.taskId, status }),
        // 这一轮出错：dsh 那边报了错
        fail: (info) => {
          options.onEvent({ type: 'error', taskId: options.taskId, ...info })
          done({ type: 'end', taskId: options.taskId, status: 'error' })
        },
        cancel: () => done({ type: 'end', taskId: options.taskId, status: 'cancelled' }),
        steer: async () => ({ ok: false, mode: 'none' }),
        answerPermission: async () => ({ ok: false }),
        // dsh 那边来一个事件（权限卡这些）
        emit: (event) => options.onEvent({ taskId: options.taskId, ...event }),
      }
      seen.handles.push(handle)
      return handle
    },
  }
  const session = createSession({ deps, log: () => {}, newRunId: (() => { let n = 0; return () => `r${(n += 1)}` })() })
  return { history, folder, seen, session }
}

const started = (seen) => waitFor('这一轮起来了（假 runTask 被调过）', () => seen.handles.length >= 1)

test('出错收场 → 存记录 → 重开：横幅是那句人话，「重试」钮还在', async () => {
  const { history, folder, seen, session } = harness()
  session.feed({ type: 'send', text: '写一份周报', runId: 'r1' })
  await started(seen)
  seen.handles[0].fail({ reason: 'network', raw: 'connect ECONNREFUSED' })
  await waitFor('这一轮收场了', () => session.state().phase === 'error')

  // 记录里记下了这一轮错在哪、那句人话、横幅给哪些钮
  const record = history.get(folder)
  assert.equal(record.errors.length, 1)
  assert.equal(record.errors[0].reason, 'network')
  assert.ok(record.errors[0].text, '那句人话记下来了')
  assert.deepEqual(record.errors[0].buttons.map((one) => one.action), ['retry'])

  // 重开：还是那个错，横幅和「重试」钮都在
  const state = restoreState(record)
  assert.equal(state.phase, 'error')
  const banner = toTaskView(state).banner
  assert.equal(banner.level, 'block')
  assert.equal(banner.text, record.errors[0].text)
  assert.deepEqual(banner.buttons.map((one) => one.action), ['retry'])
  // 重试要那一轮的要求：最后一句我说的话
  assert.equal(state.prompt, '写一份周报')
  // 点「重试」能开下一轮
  assert.equal(reduceTask(state, { type: 'retry', runId: 'r9' }).state.phase, 'working')
})

test('出错 → 重试 → 存记录 → 重开：用户那句只有一条', async () => {
  const { history, folder, seen, session } = harness()
  session.feed({ type: 'send', text: '写一份周报', runId: 'r1' })
  await started(seen)
  seen.handles[0].fail({ reason: 'network', raw: 'connect ECONNREFUSED' })
  await waitFor('这一轮收场了', () => session.state().phase === 'error')

  // 点「重试」：同一句重发
  session.feed({ type: 'retry', runId: 'r2' })
  await waitFor('重试这一轮起来了', () => seen.handles.length >= 2)
  seen.handles[1].finish('done')
  await waitFor('重试这一轮收场了', () => session.state().phase === 'done')

  // 记录里那一句标着是重试
  const record = history.get(folder)
  assert.deepEqual(record.messages.map((one) => [one.role, one.text]), [['me', '写一份周报'], ['me', '写一份周报']])
  assert.equal(record.messages[1].retry, true)

  // 重开：用户那句只有一条（重试不叠气泡）
  const state = restoreState(record)
  assert.deepEqual(state.flow.filter((one) => one.kind === 'user').map((one) => one.text), ['写一份周报'])
  assert.equal(state.phase, 'done', '重试做完了：不再摆出错横幅')
  assert.equal(toTaskView(state).banner, null)
})

test('自动重试了几次都没成功：重开只有横幅那一句，不多一行「自动重试了」', async () => {
  const { history, folder, seen, session } = harness()
  session.feed({ type: 'send', text: '写一份周报', runId: 'r1' })
  await started(seen)
  // dsh 自己重试了几次
  session.feed({ type: 'wait', taskId: 'r1', text: '重新连接中（第 5 次，最多 5 次）', retry: 5, max: 5 })
  seen.handles[0].fail({ reason: 'network', raw: 'connect ECONNREFUSED' })
  await waitFor('这一轮收场了', () => session.state().phase === 'error')

  const record = history.get(folder)
  assert.equal((record.notes || []).some((one) => one.text.includes('自动重试了')), false)

  const state = restoreState(record)
  assert.equal(state.phase, 'error')
  assert.equal(toTaskView(state).banner.text, record.errors[0].text)
  assert.equal(state.flow.some((one) => one.kind === 'note' || one.kind === 'wait'), false, '重开只有横幅')
})

test('权限卡点过的、没点就收场的：记进对话记录，重开还在原处，记着点了什么（12-15）', async () => {
  const { history, folder, seen, session } = harness()
  session.feed({ type: 'send', text: '把草稿清空', runId: 'r1' })
  await started(seen)
  const ask = (id) => seen.handles[0].emit({ type: 'permission', id, tool: 'pwsh', target: "Set-Content -LiteralPath 'C:\\x\\草稿.txt' -Value ''", act: 'change', files: ['C:\\x\\草稿.txt'], justification: '清空草稿' })
  ask('p1')
  await waitFor('卡出来了', () => session.state().flow.some((one) => one.kind === 'permission'))
  session.answerPermission('p1', 'reject')
  ask('p2')
  await waitFor('第二张卡出来了', () => session.state().flow.some((one) => one.permission?.id === 'p2'))
  // 第二张没点，这一轮就停了
  seen.handles[0].finish('cancelled')
  await waitFor('这一轮收场了', () => session.state().phase === 'stopped')

  const live = toTaskView(session.state()).blocks.filter((one) => one.kind === 'permission').map((one) => [one.permission.id, one.permission.answer])
  assert.deepEqual(live, [['p1', 'reject'], ['p2', 'skip']])

  const record = history.get(folder)
  assert.deepEqual(record.notes.filter((one) => one.perm).map((one) => [one.perm.id, one.perm.answer]), [['p1', 'reject'], ['p2', 'skip']])
  const back = toTaskView(restoreState(record)).blocks.filter((one) => one.kind === 'permission').map((one) => one.permission)
  assert.deepEqual(back.map((one) => [one.id, one.answer, one.skipped]), [['p1', 'reject', ''], ['p2', 'skip', '没有回答，已跳过']])
  assert.ok(back[0].text.includes('C:\\x\\草稿.txt'), `卡上那句话照旧：${back[0].text}`)
})

test('点了停下 → 重开：最后那行「已手动中断响应」照旧带「重试」，停在 stopped（12-15：那行只有「重试」，靠 stop 标记认）', async () => {
  const { history, folder, seen, session } = harness()
  session.feed({ type: 'send', text: '写一份周报', runId: 'r1' })
  await started(seen)
  seen.handles[0].finish('cancelled')
  await waitFor('停下了', () => session.state().phase === 'stopped')
  const record = history.get(folder)
  assert.ok(record.notes.some((one) => one.stop === true), '停下那行记成 stop')
  const state = restoreState(record)
  assert.equal(state.phase, 'stopped')
  const tail = toTaskView(state).blocks.filter((one) => one.kind === 'note').at(-1)
  assert.deepEqual(tail.buttons.map((one) => one.action), ['retry'])
})

test('出错以后又说了新的一句：重开是最后那句话的样子，不是上一轮的错', async () => {
  const { history, folder, seen, session } = harness()
  session.feed({ type: 'send', text: '写一份周报', runId: 'r1' })
  await started(seen)
  seen.handles[0].fail({ reason: 'network', raw: 'connect ECONNREFUSED' })
  await waitFor('这一轮收场了', () => session.state().phase === 'error')

  session.feed({ type: 'send', text: '换个法子再来', runId: 'r2' })
  await waitFor('下一轮起来了', () => seen.handles.length >= 2)
  seen.handles[1].finish('done')
  await waitFor('这一轮收场了', () => session.state().phase === 'done')

  const state = restoreState(history.get(folder))
  assert.equal(state.phase, 'done')
  assert.equal(toTaskView(state).banner, null)
  assert.deepEqual(state.flow.filter((one) => one.kind === 'user').map((one) => one.text), ['写一份周报', '换个法子再来'])
})
