// 状态行只有一种状态，不带计时。0.5 起只说四类（12-08）：思考中、搜索中、读文件中、写文件中。
// 等回话、在想、在写、调了认不出的工具、静了好一会儿都是「思考中」；调工具和壳的步骤照它在干什么归类。
// 等重试的那行在的时候只有它。

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createTask, reduceTask, toTaskView } from '../../app/task/state.mjs'
import { kindText } from '../../app/task/status-kind.mjs'
import { QUIET_MS } from '../../app/dsh/pulse.mjs'
import { createRunner } from '../../app/task/run.mjs'
import { t } from '../../app/copy/copy.mjs'

const working = (runId = 'p1') => reduceTask(createTask(), { type: 'send', text: '把发票汇成表', runId }).state
const feed = (state, event) => reduceTask(state, { taskId: 'p1', ...event }).state
const row = (state) => toTaskView(state).blocks.find((one) => one.kind === 'working') || null
const label = (state) => row(state)?.text || ''

test('四类状态归得对：细的说法都并进这四句里，认不出的原样留着', () => {
  const think = t('St102'), search = t('St204'), read = t('St209'), write = t('St208')
  assert.deepEqual([think, search, read, write], ['思考中', '搜索中', '读文件中', '写文件中'])
  for (const code of ['St101', 'St102', 'St103', 'St104', 'St211']) assert.equal(kindText(t(code)), think, code)
  for (const code of ['St204', 'St205']) assert.equal(kindText(t(code)), search, code)
  for (const code of ['St201', 'St209', 'St210', 'St212']) assert.equal(kindText(t(code)), read, code)
  assert.equal(kindText(t('St207', { name: '市场.pdf' })), read)
  for (const code of ['St206', 'St208', 'St213', 'St214', 'St215', 'St216']) assert.equal(kindText(t(code)), write, code)
  assert.equal(kindText('已发送，正在等待模型响应'), '已发送，正在等待模型响应')
  assert.equal(kindText(''), '')
})

test('一行一种状态：思考中 → 读文件中 → 思考中；计时是这一轮的总时长', () => {
  // 只说了一句话、没带文件：壳那一步（准备中）没有文件可拷，还是「思考中」，不先闪「读文件中」
  const said = feed(working(), { type: 'step', step: 'copy', at: 1_000 })
  assert.equal(label(said), '思考中', '没带文件：不闪读文件中')
  let s = reduceTask(reduceTask(createTask(), { type: 'drop', files: ['C:/票/发票照片1.jpg'] }).state, { type: 'send', text: '把发票汇成表', runId: 'p1' }).state
  assert.equal(label(s), '思考中')
  s = feed(s, { type: 'step', step: 'copy', at: 1_000 })
  assert.equal(label(s), '读文件中', '带了文件：拷文件（准备中）归到读文件中')
  // 请求发出去了，还没回一个字：上一步不留
  s = feed(s, { type: 'pulse', phase: 'wait', quietSince: 0 })
  assert.equal(label(s), '思考中')
  s = feed(s, { type: 'pulse', phase: 'think', quietSince: 0 })
  assert.equal(label(s), '思考中')
  // 调工具：照它在干什么归类
  s = feed(s, { type: 'pulse', phase: 'tool', quietSince: 0 })
  s = feed(s, { type: 'progress', text: 'read 发票照片1.jpg', at: 9_000 })
  assert.equal(label(s), '读文件中')
  s = feed(s, { type: 'pulse', phase: 'tool', quietSince: 0 })
  // 调了个认不出的工具：思考中
  const unknown = feed(feed(working(), { type: 'pulse', phase: 'tool', quietSince: 0 }), { type: 'progress', text: 'bash -c x', at: 1 })
  assert.equal(label(unknown), '思考中')
  // 工具跑完又等回话、在写回答：思考中
  s = feed(s, { type: 'pulse', phase: 'wait', quietSince: 0 })
  assert.equal(label(s), '思考中')
  s = feed(s, { type: 'pulse', phase: 'write', quietSince: 0 })
  assert.equal(label(s), '思考中')
  // 状态行不带计时
  assert.equal('since' in row(s), false)
  // 别的轮的、不在干活的：不收
  assert.equal(reduceTask(s, { type: 'pulse', taskId: '别的', phase: 'think', quietSince: 0 }).state, s)
  const done = reduceTask(s, { type: 'end', taskId: 'p1', status: 'done' }).state
  assert.equal(reduceTask(done, { type: 'pulse', taskId: 'p1', phase: 'think', quietSince: 0 }).state, done)
  assert.equal(row(done), null)
  const again = reduceTask(done, { type: 'send', text: '再加一列', runId: 'p2' }).state
  assert.equal(again.pulse, '')
  assert.equal(again.quietSince, 0)
})

test('超过 20 秒没动静：还是「思考中」，不再两句轮换', () => {
  let s = feed(working(), { type: 'pulse', phase: 'think', quietSince: 0 })
  s = feed(s, { type: 'pulse', phase: 'think', quietSince: 1_000_000 })
  assert.equal(row(s).text, '思考中')
  assert.equal('quiet' in row(s), false)
  // 调工具时静下来也一样，不留在读什么
  let tool = feed(working(), { type: 'pulse', phase: 'tool', quietSince: 0 })
  tool = feed(tool, { type: 'progress', text: 'read 市场.pdf', at: 9_000 })
  tool = feed(tool, { type: 'pulse', phase: 'tool', quietSince: 5_000 })
  assert.equal(label(tool), '思考中')
  // 又动起来了：回到那一种状态
  s = feed(s, { type: 'pulse', phase: 'write', quietSince: 0 })
  assert.equal(label(s), '思考中')
})

test('权限卡挂着：状态行写「等你确认」，点完回到原来的说法（12-10 王老板 P1-5）', () => {
  let s = feed(working(), { type: 'progress', text: 'read 市场.pdf', at: 9_000 })
  s = feed(s, { type: 'permission', id: 'p1', tool: 'shell', target: 'copy 纪要.docx', justification: '放到桌面' })
  assert.equal(row(s).text, t('perm.wait'))
  s = feed(s, { type: 'permission-answered', id: 'p1' })
  assert.notEqual(row(s).text, t('perm.wait'))
})

test('90 秒那句「还在等它回话」没有了：后台不再报，状态行上也不冒', () => {
  const s = feed(working(), { type: 'progress', hint: true, text: '还在等它回话；不想等可以点停下。' })
  assert.equal(label(s), '思考中')
  assert.equal(JSON.stringify(toTaskView(s)).includes('还在等它回话'), false)
})

test('等重试的时候：只有等待那一行；模型出声了等待那行才收，回到一种状态', () => {
  let s = feed(working(), { type: 'pulse', phase: 'wait', quietSince: 0 })
  s = feed(s, { type: 'wait', vendor: '智谱', text: '模型忙，60 秒后自动重试（第 1 次，最多 10 次）', until: 1, retry: 1, max: 10 })
  // 等的时候静下来了：还是只有等待那一行
  s = feed(s, { type: 'pulse', phase: 'wait', quietSince: 5_000 })
  let blocks = toTaskView(s).blocks
  assert.equal(blocks.some((one) => one.kind === 'working'), false)
  assert.equal(blocks.filter((one) => one.kind === 'wait').length, 1)
  // 重试起来了、模型开始想：等待那行收掉，只剩「思考中」
  s = feed(s, { type: 'pulse', phase: 'think', quietSince: 0 })
  blocks = toTaskView(s).blocks
  assert.equal(blocks.some((one) => one.kind === 'wait'), false)
  assert.equal(label(s), '思考中')
})

test('壳那头：dsh 报的状态原样进那一行，不进日志', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-pulse-'))
  const ws = join(root, '工作区')
  mkdirSync(ws, { recursive: true })
  const logs = []
  let onEvent = null
  let finish = null
  const runner = createRunner({
    root: () => join(root, '桌伴'),
    model: () => ({ ok: true, apiKey: 'k', env: {}, patchTexts: [], model: { value: 'x/y', effort: null }, vendor: '测试', free: false }),
    extensions: ['.md'],
    log: (event, data) => logs.push([event, data]),
    prepareTask: () => ({ kind: 'files', workspace: ws, copied: [], skipped: [], snapshot: [] }),
    runTask: (options) => {
      onEvent = options.onEvent
      return { sessionId: 's1', cancel() {}, done: new Promise((done) => { finish = () => done({ type: 'end', taskId: options.taskId, status: 'done' }) }) }
    },
    finishTask: () => ({ snapshot: [], outputs: [] }),
    deliverOutput: (input) => ({ to: join(root, '产出', input.name), name: input.name, locked: false }),
    clearWorkspace: () => {},
    snapshotWorkspace: () => [],
  })
  runner.act({ type: 'send', text: '说一句' })
  for (let i = 0; i < 400 && !onEvent; i += 1) await new Promise((done) => setTimeout(done, 5))
  assert.ok(onEvent, 'runTask 应当起了')
  const now = () => runner.view().blocks.find((one) => one.kind === 'working')
  onEvent({ type: 'pulse', phase: 'think', quietSince: 0 })
  assert.equal(now().text, '思考中')
  onEvent({ type: 'pulse', phase: 'think', quietSince: 42 })
  assert.equal(now().text, '思考中')
  assert.equal(logs.some(([event]) => event === 'pulse'), false)
  finish()
  for (let i = 0; i < 400 && runner.view().phase === 'working'; i += 1) await new Promise((done) => setTimeout(done, 5))
  assert.equal(runner.view().phase, 'done')
})

test('已经出字了也一直有字：等回话、在想、在写、静了都是「思考中」；去调工具时照样写在干什么', () => {
  // 原来出过字以后只留小脑袋，一轮里 75-80% 的时间状态行没字（12-09 测试）
  let s = working()
  s = feed(s, { type: 'pulse', phase: 'think', quietSince: 0 })
  assert.equal(label(s), '思考中', '还没出字：照旧')
  s = feed(s, { type: 'reply', text: '好的，我先看一下' })
  assert.ok(row(s), '还在干活：那一行还在')
  assert.equal(label(s), '思考中')
  s = feed(s, { type: 'pulse', phase: 'write', quietSince: 0 })
  assert.equal(label(s), '思考中', '在写回答：思考中')
  s = feed(s, { type: 'pulse', phase: 'wait', quietSince: 0 })
  assert.equal(label(s), '思考中', '工具间隙等回话：思考中')
  s = feed(s, { type: 'pulse', phase: 'tool', quietSince: 0 })
  s = feed(s, { type: 'progress', text: 'read 发票照片1.jpg', at: 9_000 })
  assert.equal(label(s), '读文件中', '调工具照样说')
  s = feed(s, { type: 'pulse', phase: 'think', quietSince: Date.now() - QUIET_MS - 1000 })
  assert.equal(label(s), '思考中', '出过字以后静了也是思考中')
  // 状态行上只出四类：认不出的说法（以后新加的）一律思考中，不原样摆出来
  const odd = { ...feed(working(), { type: 'pulse', phase: 'tool', quietSince: 0 }), step: '页面转图中' }
  assert.equal(label(odd), '思考中')
})

test('权限卡挂着：心跳、读文件不把小岛的「等你确认」盖回「执行中」；点完了照常（12-10 老赵：看着「执行中 · N 分」干等 25 分钟）', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-pulse-perm-'))
  const ws = join(root, '工作区')
  mkdirSync(ws, { recursive: true })
  const pets = []
  let onEvent = null
  let finish = null
  const runner = createRunner({
    root: () => join(root, '桌伴'),
    model: () => ({ ok: true, apiKey: 'k', env: {}, patchTexts: [], model: { value: 'x/y', effort: null }, vendor: '测试', free: false }),
    extensions: ['.md'],
    log: () => {},
    onPet: (event) => pets.push(event.type),
    prepareTask: () => ({ kind: 'files', workspace: ws, copied: [], skipped: [], snapshot: [] }),
    runTask: (options) => {
      onEvent = options.onEvent
      return { sessionId: 's1', cancel() {}, done: new Promise((done) => { finish = () => done({ type: 'end', taskId: options.taskId, status: 'done' }) }) }
    },
    finishTask: () => ({ snapshot: [], outputs: [] }),
    deliverOutput: (input) => ({ to: join(root, '产出', input.name), name: input.name, locked: false }),
    clearWorkspace: () => {},
    snapshotWorkspace: () => [],
  })
  runner.act({ type: 'send', text: '放一份到桌面' })
  for (let i = 0; i < 400 && !onEvent; i += 1) await new Promise((done) => setTimeout(done, 5))
  onEvent({ type: 'permission', id: 'p1', tool: 'shell', target: 'copy 纪要.docx', justification: '放到桌面' })
  assert.equal(pets.at(-1), 'confirm')
  onEvent({ type: 'pulse', phase: 'wait', quietSince: 0 })
  onEvent({ type: 'pulse', phase: 'think', quietSince: 42 })
  assert.equal(pets.at(-1), 'confirm', '心跳把「等你确认」盖掉了')
  // 用户点了「允许一次」：页面发 permission 动作，壳那头收卡
  runner.act({ type: 'permission', id: 'p1', decision: 'once' })
  onEvent({ type: 'pulse', phase: 'tool', quietSince: 0 })
  assert.equal(pets.at(-1), 'progress', '点完了回到干活中')
  finish()
  for (let i = 0; i < 400 && runner.view().phase === 'working'; i += 1) await new Promise((done) => setTimeout(done, 5))
})