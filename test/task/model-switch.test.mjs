// 横幅不带模型名：只说出了什么事，不接「（这一轮用的是 X）」（12-15 起）。
// 干活中在设置里换了默认模型说一句「这一轮还用旧的，下一轮换新的」那个功能 12-15 整个删了（runner.modelSwitch 没有了），测试跟着删。

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { createRunner } from '../../app/task/run.mjs'
import { createTask, reduceTask, toTaskView } from '../../app/task/state.mjs'
import { t } from '../../app/copy/copy.mjs'

const roots = []
const delay = (ms) => new Promise((done) => setTimeout(done, ms))
after(() => { for (const dir of roots) { try { rmSync(dir, { recursive: true, force: true }) } catch { /* 留给系统清 */ } } })
const feed = (state, event) => reduceTask(state, event).state
const working = () => feed(createTask(), { type: 'send', text: '你好', runId: 'r1' })
async function until(predicate) {
  for (let i = 0; i < 300 && !predicate(); i += 1) await delay(5)
  assert.ok(predicate(), 'condition not reached')
}

test('横幅只说出了什么事，不接「（这一轮用的是 X）」（12-15）', () => {
  const plain = feed(working(), { type: 'error', taskId: 'r1', reason: 'network' })
  assert.equal(toTaskView(plain).banner.text, t('stops.broken'))
  const named = feed(working(), { type: 'error', taskId: 'r1', reason: 'network', modelName: 'DeepSeek' })
  assert.equal(toTaskView(named).banner.text, t('stops.broken'))
  // 通行证的码停用了：横幅「体验码无效」（照服务器回的种类说），按钮「设置」，不带模型名；钥匙类的原话不接
  const raw = '403 {"type":"error","error":{"type":"code_disabled","message":"这个码已经停用了"}}'
  const key = toTaskView(feed(working(), { type: 'error', taskId: 'r1', reason: 'key', dshCode: 'AUTH', status: 403, raw, route: 'sidepass', modelName: '桌伴通行证' })).banner
  assert.equal(key.text, t('stops.passInvalid'))
  assert.equal(key.text, '体验码无效')
  assert.deepEqual(key.buttons, [{ action: 'pass', label: t('desk.goSettings') }])
  assert.equal(key.raw, '')
  // DeepSeek 的别的错：原话照接，JSON 的只摆服务器那句人话，不摆壳子；也不带模型名
  const other = toTaskView(feed(working(), { type: 'error', taskId: 'r1', reason: 'other', raw: '403 {"type":"error","error":{"message":"x"}}', route: 'deepseek', modelName: 'deepseek-chat' })).banner
  assert.equal(other.raw, 'x')
  assert.equal(/deepseek-chat|这一轮用的是/.test(other.text), false, other.text)
})

test('主进程那头：横幅不带模型名字', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-model-err-'))
  roots.push(root)
  const runner = createRunner({
    root: () => join(root, '桌伴'),
    model: () => ({ ok: true, apiKey: '', env: {}, patchTexts: [], model: { value: 'deepseek/flash', effort: null }, vendor: 'DeepSeek', route: 'deepseek' }),
    log: () => {},
    onPet: () => {},
    prepareTask: () => ({ kind: 'files', workspace: join(root, 'ws'), copied: [], skipped: [], snapshot: [] }),
    clearWorkspace: () => {},
    runTask: (options) => {
      options.onEvent({ type: 'error', taskId: options.taskId, reason: 'network', dshCode: 'TRANSPORT', raw: 'Connection error.: bad port' })
      return { sessionId: 's1', cancel() {}, done: Promise.resolve({ type: 'end', taskId: options.taskId, status: 'error' }) }
    },
  })
  runner.act({ type: 'send', text: '你好' })
  await until(() => runner.view().phase === 'error')
  assert.equal(runner.view().banner.text, t('stops.broken'))
})
