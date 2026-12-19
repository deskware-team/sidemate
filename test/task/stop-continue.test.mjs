// 停下以后接着说、点「重试」、停在这儿点「继续」：
// - 点「停止」后那一行「已手动中断响应」只给「重试」；直接打一句：接着同一个会话（模型记得前面聊过什么）；上一轮还没起 dsh 就停了的，照新开的走
// - 模型忙停在这儿点「继续」：发给模型的是「接着干」那句，对话里不出「继续」气泡、对话记录里也不记（12-15 ），用量的任务名还是用户原来那句

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createRunner } from '../../app/task/run.mjs'
import { createHistory } from '../../app/task/history.mjs'
import { bindUsageStore } from '../../app/usage/index.mjs'
import { t } from '../../app/copy/copy.mjs'

const roots = []
const delay = (ms) => new Promise((done) => setTimeout(done, ms))

test.after(() => {
  bindUsageStore(null)
  for (const dir of roots) { try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* Windows 上进程刚收掉还占着文件：删不掉就留给系统清 */ } }
})

async function until(predicate, what = 'condition not reached') {
  for (let i = 0; i < 300 && !predicate(); i += 1) await delay(5)
  assert.ok(predicate(), what)
}

// 假壳：dsh 的每一轮由测试自己收尾；over.gate 卡住建任务文件夹那一步（还在「准备文件中」）
function harness(over = {}) {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-stop-'))
  roots.push(root)
  const ws = join(root, 'ws')
  const history = createHistory({ tasksDir: root, newsDir: join(root, 'news') })
  const usage = join(root, 'userData')
  bindUsageStore(usage)
  const seen = { runs: [], handles: [], feed: [] }
  const runner = createRunner({
    root: () => join(root, '桌伴'),
    model: () => ({ ok: true, apiKey: 'k', env: {}, patchTexts: [], model: { value: 'm', effort: null }, vendor: 'v', free: false }),
    log: () => {},
    onPet: () => {},
    onRecent: () => {},
    history,
    prepareTask: async (input) => {
      if (over.gate) await over.gate
      mkdirSync(ws, { recursive: true })
      return { kind: 'files', workspace: ws, copied: input.paths.map((from) => ({ from, to: from })), skipped: [], snapshot: [] }
    },
    snapshotWorkspace: () => [],
    finishTask: () => ({ snapshot: [], outputs: [] }),
    deliverOutput: (input) => ({ to: input.name, name: input.name, locked: false }),
    clearWorkspace: () => {},
    runTask: (options) => {
      seen.runs.push(options)
      let finish = null
      const handle = {
        sessionId: 's1',
        cancel() { finish({ type: 'end', taskId: options.taskId, at: 9, status: 'cancelled' }) },
        say: (event) => options.onEvent({ taskId: options.taskId, at: 1, ...event }),
        finish: (status = 'done') => finish({ type: 'end', taskId: options.taskId, at: 9, status }),
        done: new Promise((resolve) => { finish = resolve }),
      }
      seen.handles.push(handle)
      return handle
    },
  })
  const phase = () => runner.view().phase
  return { runner, seen, history, root, usage, phase }
}

test('点「停止」后直接打一句：接着同一个会话，模型记得前面聊过什么', async () => {
  const h = harness()
  h.runner.act({ type: 'send', text: '写一份周报' })
  await until(() => h.seen.runs.length === 1)
  h.runner.act({ type: 'stop' })
  await until(() => h.phase() === 'stopped')
  // 停下那一行：「已手动中断响应」，只给「重试」
  const note = h.runner.view().blocks.filter((one) => one.kind === 'note').at(-1)
  assert.equal(note.text, t('St607'))
  assert.deepEqual(note.buttons.map((one) => one.action), ['retry'])
  h.runner.act({ type: 'send', text: '换个方向，只写前两段' })
  await until(() => h.seen.runs.length === 2)
  assert.equal(h.seen.runs[1].sessionId, 's1', '接着同一个会话')
  assert.equal(h.seen.runs[1].prompt, '换个方向，只写前两段')
  h.seen.handles[1].finish()
  await until(() => h.phase() === 'done')
})

test('还在准备文件就点了「停止」，再打一句：模型那边什么都没见过，照新开的走（文件照常备好）', async () => {
  let release = null
  const gate = new Promise((resolve) => { release = resolve })
  const h = harness({ gate })
  const file = join(h.root, '材料.md')
  writeFileSync(file, '材料')
  h.runner.drop([file])
  h.runner.act({ type: 'send', text: '整理这份材料' })
  await until(() => h.phase() === 'working')
  h.runner.act({ type: 'stop' })
  await until(() => h.phase() === 'stopped')
  release()
  await delay(20)
  assert.equal(h.seen.runs.length, 0, '停了就不起 dsh')
  h.runner.act({ type: 'send', text: '只要第一节' })
  await until(() => h.seen.runs.length === 1)
  assert.equal(h.seen.runs[0].sessionId, undefined)
  // 文件照常备好：话里只有用户那一句，文件当资源链接给模型
  assert.equal(h.seen.runs[0].prompt, '只要第一节')
  assert.deepEqual((h.seen.runs[0].files || []).map((one) => one.name), ['材料.md'])
  h.seen.handles[0].finish()
  await until(() => h.phase() === 'done')
})

test('点「继续」：对话里不出「继续」气泡、对话记录里也不记，发给模型的是「接着干」那句，用量的任务名是用户原来那句', async () => {
  const h = harness()
  h.runner.act({ type: 'send', text: '写一份本周销售周报' })
  await until(() => h.seen.runs.length === 1)
  // 模型动过了（它说过话），后来一直忙：停在这儿，横幅上只有「继续」
  h.seen.handles[0].say({ type: 'reply', text: '我先写着' })
  h.seen.handles[0].say({ type: 'error', reason: 'busy', raw: '429' })
  h.seen.handles[0].finish('error')
  await until(() => h.phase() === 'paused')
  assert.deepEqual(h.runner.view().banner.buttons.map((one) => one.action), ['continue'])
  h.runner.act({ type: 'continue' })
  await until(() => h.seen.runs.length === 2)
  assert.equal(h.seen.runs[1].prompt, t('continue'))
  assert.equal(h.seen.runs[1].sessionId, 's1')
  // 气泡只有用户原来那句：点「继续」不添一个「继续」气泡
  const mine = h.runner.view().blocks.filter((one) => one.kind === 'user').map((one) => one.text)
  assert.deepEqual(mine, ['写一份本周销售周报'])
  // 用量：这一轮的任务名是用户原来那句
  h.seen.handles[1].say({ type: 'usage', inputTokens: 10, outputTokens: 5 })
  h.seen.handles[1].finish()
  await until(() => h.phase() === 'done')
  const rows = JSON.parse(readFileSync(join(h.usage, 'usage.json'), 'utf8')).records
  assert.deepEqual(rows.map((one) => one.name), ['写一份本周销售周报'])
  // 对话记录：重新打开也没有「继续」那一条
  const record = h.history.get(h.history.list({})[0].id)
  assert.deepEqual(record.messages.filter((one) => one.role === 'me').map((one) => one.text), ['写一份本周销售周报'])
  // 点「重来」还发用户原来那句
  h.runner.act({ type: 'retry' })
  await until(() => h.seen.runs.length === 3)
  assert.equal(h.seen.runs[2].prompt, '写一份本周销售周报')
  h.seen.handles[2].finish()
  await until(() => h.phase() === 'done')
})

test('一轮一上来就失败（这句压根没到模型那儿）：点「继续」重发用户原来那句和这一轮带的文件', async () => {
  const h = harness()
  const file = join(h.root, '材料.md')
  writeFileSync(file, '材料')
  h.runner.drop([file])
  h.runner.act({ type: 'send', text: '把这份材料整理一下' })
  await until(() => h.seen.runs.length === 1)
  // 服务端没接这一句（拒了图、网断了）：模型一个字都没说
  h.seen.handles[0].say({ type: 'error', reason: 'busy', raw: '429' })
  h.seen.handles[0].finish('error')
  await until(() => h.phase() === 'paused')
  h.runner.act({ type: 'continue' })
  await until(() => h.seen.runs.length === 2)
  // 不再只发「接着干」：模型压根没收到用户那句，得重发原来那句
  assert.ok(h.seen.runs[1].prompt.endsWith('把这份材料整理一下'), h.seen.runs[1].prompt)
  assert.deepEqual((h.seen.runs[1].files || []).map((one) => one.name), ['材料.md'], '这一轮带的文件也重发')
  assert.equal(h.seen.runs[1].sessionId, 's1', '会话没坏，接着原来的会话')
  h.seen.handles[1].finish()
  await until(() => h.phase() === 'done')
})

test('程序意外停了（任务进程错误）：只给「重试」，点了在同一个会话上重发用户原来那句', async () => {
  const h = harness()
  h.runner.act({ type: 'send', text: '写一份周报' })
  await until(() => h.seen.runs.length === 1)
  // dsh 崩了：这一轮标成已中断，不报错
  h.seen.handles[0].finish('interrupted')
  await until(() => h.phase() === 'stopped')
  const note = h.runner.view().blocks.filter((one) => one.kind === 'note').at(-1)
  assert.equal(note.text, t('St608'))
  assert.equal(note.text, t('stops.crash'))
  assert.deepEqual(note.buttons.map((one) => one.action), ['retry'])
  h.runner.act({ type: 'retry' })
  await until(() => h.seen.runs.length === 2)
  assert.equal(h.seen.runs[1].sessionId, 's1', '接着同一个会话')
  // 模型一个字都没说（这一句压根没到它那儿）：重发用户原来那句，不然它不知道说的是哪件事
  // 12-15 x8c：程序意外停了也算做到一半被打断，前面带那一句，后面还是用户原来那句
  assert.equal(h.seen.runs[1].prompt, `${t('deskHint')}${t('retryCut')}\n写一份周报`)
  h.seen.handles[1].finish()
  await until(() => h.phase() === 'done')
})
