// 桌伴退出：正在跑的那一轮算「被打断」，不是用户停的——
// 记号留着，重开是「上次没做完（程序被关了）」，写出来的半成品挂「没做完」卡。
// 用户点「停下」那条路当场挂的半成品，也要写进记录，重开后还在。

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { createSession } from '../../app/task/session.mjs'
import { createHistory } from '../../app/task/history.mjs'
import { restoreState } from '../../app/task/history-open.mjs'
import { withPartial } from '../../app/task/outputs.mjs'
import { t } from '../../app/copy/copy.mjs'
import { waitFor } from './wait.mjs'

const roots = []

after(() => {
  for (const dir of roots) { try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* Windows 上删不掉就留给系统清 */ } }
})

// 一条对话：真的记对话记录，模型那头是假的（只管收不收场）
function harness() {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-quit-'))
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
      // 这一轮写了一半的文件（真退出时它就留在工作区里）
      const path = join(folder, '年度总结汇报.pptx')
      writeFileSync(path, 'half')
      const when = Date.now() / 1000 + 60 // 写在开工以后：重开时算这一轮写出来的
      utimesSync(path, when, when)
      seen.handles.push(handle)
      return handle
    },
  }
  const session = createSession({ deps, log: () => {}, newRunId: (() => { let n = 0; return () => `r${(n += 1)}` })() })
  return { history, folder, seen, session }
}

// 这一轮起来了没有：假 runTask 被调过才算
const started = (seen) => waitFor('这一轮起来了（假 runTask 被调过）', () => seen.handles.length >= 1)

test('真退出：记号留着，重开写「上次没做完」，半成品挂卡', async () => {
  const { history, folder, seen, session } = harness()
  session.feed({ type: 'send', text: '做一份汇报', runId: 'r1' })
  await started(seen)

  session.quit() // 桌伴退出：dsh 先死，这一轮收手
  await waitFor('这一轮收手了', () => session.state().phase !== 'working')

  const record = history.get(folder)
  assert.ok(record.open, '退出：记号留着（重开看得出是被关掉的）')
  assert.equal(record.notes.filter((one) => one.stop).length, 0, '退出：不是用户停的（那行「你让我停下了」不记）')

  const state = withPartial(restoreState(record), record, folder)
  assert.equal(state.interrupted, true, '重开：算被打断')
  const tail = state.flow[state.flow.length - 1]
  assert.equal(tail.text, t('interrupted.note'), '重开：写「上次没做完（程序被关了）」')
  assert.ok(tail.buttons.length, '重开：能点「继续」「重试」')
  assert.ok(state.cards.some((one) => one.kind === 'partial' && one.to.endsWith('年度总结汇报.pptx')), '重开：半成品挂「没做完」卡')
})

test('用户点停下：当场挂的「没做完」卡写进记录，重开还在', async () => {
  const { history, folder, seen, session } = harness()
  session.feed({ type: 'send', text: '做一份汇报', runId: 'r1' })
  await started(seen)

  session.stop()
  await waitFor('收场了', () => session.state().phase !== 'working')

  const record = history.get(folder)
  assert.equal(record.open, null, '停下：记号清掉（重开不算被打断）')
  assert.ok(record.cards.some((one) => one.kind === 'partial'), '停下：半成品记进记录了')

  const state = restoreState(record)
  assert.ok(state.cards.some((one) => one.kind === 'partial' && one.to.endsWith('年度总结汇报.pptx')), '重开：「没做完」卡还在')
  assert.equal(state.interrupted, false, '停下：重开不算被打断')
})
