// 对话记录里的「开工」记号：这一轮开工就有、收场就清；
// 桌伴退出时收手的那一轮不清（重开看得出是被关掉的）。

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { createSession } from '../../app/task/session.mjs'
import { createHistory } from '../../app/task/history.mjs'
import { waitFor } from './wait.mjs'

const roots = []

after(() => {
  for (const dir of roots) { try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* Windows 上删不掉就留给系统清 */ } }
})

// 一条对话：真的记对话记录，模型那头是假的（只管收不收场）
function harness() {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-mark-'))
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
        cancel: () => done({ type: 'end', taskId: options.taskId, status: 'cancelled' }),
        steer: async () => ({ ok: false, mode: 'none' }),
        answerPermission: async () => ({ ok: false }),
      }
      seen.handles.push(handle)
      return handle
    },
  }
  const session = createSession({ deps, log: () => {}, newRunId: (() => { let n = 0; return () => `r${(n += 1)}` })() })
  return { history, folder, seen, session }
}

// 这一轮起来了没有：假 runTask 被调过才算（机器忙的时候固定等几十毫秒会不够）
const started = (seen) => waitFor('这一轮起来了（假 runTask 被调过）', () => seen.handles.length >= 1)

test('这一轮开工：记录里留记号；这一轮收场了记号清掉', async () => {
  const { history, folder, seen, session } = harness()
  session.feed({ type: 'send', text: '写一份周报', runId: 'r1' })
  await started(seen)
  assert.ok(history.get(folder).open, '开工了有记号')

  seen.handles[0].finish('done')
  await waitFor('收场了记号清掉', () => history.get(folder).open === null)
  assert.equal(history.get(folder).open, null, '收场了记号清掉')
})

test('桌伴退出：那一轮收手了但记号留着（重开看得出是被关掉的）', async () => {
  const { history, folder, seen, session } = harness()
  session.feed({ type: 'send', text: '写一份周报', runId: 'r1' })
  await started(seen)
  session.quit()
  await waitFor('这一轮收手了', () => session.state().phase !== 'working')
  assert.ok(history.get(folder).open, '退出时收手的这一轮：记号留着')
})

test('报错收场：记号清掉（重开不算被打断）', async () => {
  const { history, folder, seen, session } = harness()
  session.feed({ type: 'send', text: '写一份周报', runId: 'r1' })
  await started(seen)
  seen.handles[0].finish('error')
  await waitFor('报错收场了记号清掉', () => history.get(folder).open === null)
  assert.equal(history.get(folder).open, null, '报错收场了：记号清掉')
})

test('用户点停下：这一轮收场了，记号清掉', async () => {
  const { history, folder, seen, session } = harness()
  session.feed({ type: 'send', text: '写一份周报', runId: 'r1' })
  await started(seen)
  session.stop()
  await waitFor('停下也收场了记号清掉', () => history.get(folder).open === null)
  assert.equal(history.get(folder).open, null, '停下也是收场：记号清掉')
})
