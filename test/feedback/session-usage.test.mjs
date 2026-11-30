// node --test test/feedback/session-usage.test.mjs
// 诊断要用的「每个任务的结果」：这一轮收场时，结果、出错类、状态码、用时记进用量记录
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { bindUsageStore } from '../../app/usage/index.mjs'
import { createSession } from '../../app/task/session.mjs'

const delay = (ms) => new Promise((done) => setTimeout(done, ms))

// 一个假的任务窗：runTask 按脚本发事件
function harness(script) {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-diag-'))
  const ws = join(root, 'ws')
  const deps = {
    model: () => ({
      ok: true,
      apiKey: 'k',
      env: {},
      patchTexts: [],
      model: { value: '["k1","m"]', effort: null },
      entry: 'k1',
      modelId: 'm',
      route: 'sidepass',
      vendor: '测试通道',
    }),
    prepareTask: () => ({ kind: 'files', workspace: ws, copied: [], skipped: [], snapshot: [] }),
    clearWorkspace: () => {},
    runTask: (options) => {
      let done
      const promise = new Promise((resolve) => { done = resolve })
      const handle = {
        sessionId: `s-${options.taskId}`,
        done: promise,
        cancel: () => done({ type: 'end', taskId: options.taskId, status: 'cancelled' }),
        steer: () => Promise.resolve({ ok: false, mode: 'none' }),
        answerPermission: () => Promise.resolve({ ok: false }),
      }
      queueMicrotask(() => {
        for (const event of script) options.onEvent(event)
        done({ type: 'end', taskId: options.taskId, status: script.at(-1).status || 'done' })
      })
      return handle
    },
  }
  const session = createSession({ deps, log: () => {}, newRunId: (() => { let n = 0; return () => `r${(n += 1)}` })() })
  return { session, root }
}


test('这一轮做完了：用量记录里记下这一轮的结果、用时、线路、本机任务编号', async () => {
  const { session, root } = harness([
    { type: 'usage', at: 1000, inputTokens: 100, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, searches: 0 },
    { type: 'end', status: 'done' },
  ])
  bindUsageStore(root)
  session.feed({ type: 'send', text: '做一份周报', runId: 'r1' })
  await delay(60)
  bindUsageStore(null)

  const file = JSON.parse(readFileSync(join(root, 'usage.json'), 'utf8'))
  assert.equal(file.records.length, 1)
  assert.equal(file.records[0].inputTokens, 100)
  assert.equal(file.rounds.length, 1)
  assert.equal(file.rounds[0].outcome, 'done')
  assert.equal(file.rounds[0].route, 'sidepass')
  assert.equal(typeof file.rounds[0].task, 'string')
  assert.equal(file.rounds[0].ms >= 0, true)
  assert.equal(file.rounds[0].errorKind, undefined)
})

test('dsh 意外退出（interrupted）：这一轮算中途停止，不算出错类', async () => {
  const { session, root } = harness([
    { type: 'end', status: 'interrupted' },
  ])
  bindUsageStore(root)
  session.feed({ type: 'send', text: '做一份周报', runId: 'r1' })
  await delay(60)
  bindUsageStore(null)

  const file = JSON.parse(readFileSync(join(root, 'usage.json'), 'utf8'))
  assert.equal(file.rounds.length, 1)
  assert.equal(file.rounds[0].outcome, 'stopped')
  assert.equal(file.rounds[0].errorKind, undefined, '不是出错，不记出错类')
})

test('出错类：先看 HTTP 状态码，再看 reason', async () => {
  const { session, root } = harness([
    { type: 'error', reason: 'other', status: 401 },
    { type: 'end', status: 'error' },
  ])
  bindUsageStore(root)
  session.feed({ type: 'send', text: '做一份周报', runId: 'r1' })
  await delay(60)
  bindUsageStore(null)

  const file = JSON.parse(readFileSync(join(root, 'usage.json'), 'utf8'))
  assert.equal(file.rounds[0].errorKind, 'key', '401 先按状态码分：密钥不对')
  assert.equal(file.rounds[0].status, 401)
})

test('这一轮出错了：结果、出错类、状态码都记上（token 那边照旧不记）', async () => {
  const { session, root } = harness([
    { type: 'error', reason: 'network', status: 503 },
    { type: 'end', status: 'error' },
  ])
  bindUsageStore(root)
  session.feed({ type: 'send', text: '做一份周报', runId: 'r1' })
  await delay(60)
  bindUsageStore(null)

  const file = JSON.parse(readFileSync(join(root, 'usage.json'), 'utf8'))
  assert.equal(file.records.length, 0, '出错的那轮没有用量，token 记录不写')
  assert.equal(file.rounds.length, 1)
  assert.equal(file.rounds[0].outcome, 'error')
  assert.equal(file.rounds[0].errorKind, 'server', '503 先按状态码分：模型服务出错')
  assert.equal(file.rounds[0].status, 503)
  assert.equal(file.rounds[0].route, 'sidepass')
})
