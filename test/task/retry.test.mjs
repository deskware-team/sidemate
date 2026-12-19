import assert from 'node:assert/strict'
import test from 'node:test'
import { createTask, reduceTask, toTaskView } from '../../app/task/state.mjs'
import { reasonForDsh, reasonForError } from '../../app/task/codes.mjs'
import { t as copy } from '../../app/copy/copy.mjs'

// 干活中的那条对话
const working = (text = '干活', runId = 'w1') => reduceTask(createTask(), { type: 'send', text, runId }).state

// 发一句带文件的，做完
const said = (state, text, runId, files = []) => {
  let s = files.length ? reduceTask(state, { type: 'drop', files }).state : state
  return reduceTask(s, { type: 'send', text, runId }).state
}

test('1 出错后点重试：接着原来的会话，只重发这一句和这一句自己带的文件', () => {
  let s = said(createTask(), '先看 A', 'r1', ['C:/材料/A.docx'])
  s = reduceTask(s, { type: 'end', taskId: 'r1', status: 'done' }).state
  s = said(s, '再看 B', 'r2', ['C:/材料/B.docx'])
  s = reduceTask(s, { type: 'error', taskId: 'r2', reason: 'network' }).state
  assert.equal(s.phase, 'error')

  const retry = reduceTask(s, { type: 'retry', runId: 'r3' })
  assert.equal(retry.start.resume, true, '重试接着原来的会话')
  assert.equal(retry.start.prompt, '再看 B', '重发的是这一句')
  assert.equal(retry.start.round, 3)
  assert.deepEqual(retry.start.shown, ['C:/材料/B.docx'], '只带这一句自己带的文件')
  assert.deepEqual(retry.start.files, ['C:/材料/A.docx', 'C:/材料/B.docx'], '任务里挂过的还是那些')
  // 同一句话只有一个用户气泡
  const saids = retry.state.flow.filter((one) => one.kind === 'user')
  assert.equal(saids.length, 2, '两句各一个气泡')
  assert.equal(saids.filter((one) => one.text === '再看 B').length, 1, '不叠同一个气泡')
  assert.deepEqual(saids[1].files.map((one) => one.name), ['B.docx'], '气泡里只摆这一句带的')
})

test('2 连着重试三次：还是同一个会话，还是只有那一句的文件，气泡只有一个', () => {
  let s = said(createTask(), '先看 A', 'r1', ['C:/材料/A.docx'])
  s = reduceTask(s, { type: 'end', taskId: 'r1', status: 'done' }).state
  s = said(s, '再看 B', 'r2', ['C:/材料/B.docx'])
  s = reduceTask(s, { type: 'error', taskId: 'r2', reason: 'network' }).state

  let one = reduceTask(s, { type: 'retry', runId: 'r3' })
  for (const runId of ['r4', 'r5']) {
    const stopped = reduceTask(one.state, { type: 'end', taskId: one.start.runId, status: 'error' }).state
    one = reduceTask(stopped, { type: 'retry', runId })
    assert.equal(one.start.resume, true, '还是接着原来的会话')
    assert.deepEqual(one.start.shown, ['C:/材料/B.docx'], '还是只带这一句自己带的文件')
    assert.equal(one.state.flow.filter((one2) => one2.kind === 'user' && one2.text === '再看 B').length, 1, '气泡不叠')
  }
  assert.equal(one.state.flow.filter((one2) => one2.kind === 'user').length, 2)
})

test('3 第一句就出错：重试也接着会话，只带这一句的文件', () => {
  let s = said(createTask(), '看这个', 'r1', ['C:/材料/A.docx'])
  s = reduceTask(s, { type: 'error', taskId: 'r1', reason: 'network' }).state
  const retry = reduceTask(s, { type: 'retry', runId: 'r2' })
  assert.equal(retry.start.resume, true)
  assert.equal(retry.start.round, 2)
  assert.deepEqual(retry.start.shown, ['C:/材料/A.docx'])
  assert.equal(retry.state.flow.filter((one) => one.kind === 'user').length, 1, '不叠同一个气泡')
})

test('4 服务出错停下来的：重试接着会话', () => {
  let s = said(createTask(), '写个周报', 'r1', ['C:/材料/A.docx'])
  s = reduceTask(s, { type: 'error', taskId: 'r1', reason: 'server' }).state
  assert.equal(s.phase, 'paused', '服务出错是停在这儿，不是没干成')
  const retry = reduceTask(s, { type: 'retry', runId: 'r2' })
  assert.equal(retry.start.resume, true)
  assert.deepEqual(retry.start.shown, ['C:/材料/A.docx'])
  assert.equal(retry.state.flow.filter((one) => one.kind === 'user').length, 1)
})

// 这一句太长：第一次碰到（会话那头带 recovering）不当报错——进 error 记下错在哪，不通知、小岛不换、没有按钮；
// 会话那头马上发 { type: 'retry', auto: true } 开新会话重来（旧材料发过去照样错，只带还没发出去的）
function recovers(event) {
  const s = said(createTask(), '写点东西', 't1', ['C:/材料/A.docx'])
  const quiet = reduceTask(s, { type: 'error', taskId: 't1', ...event, recovering: true })
  assert.equal(quiet.state.phase, 'error')
  assert.equal(quiet.pet, null, '小岛不换')
  assert.equal(quiet.notify, '', '不通知')
  assert.equal(quiet.petText, '')
  const last = quiet.state.flow.at(-1)
  assert.equal(last.kind, 'error')
  assert.equal(last.reason, 'tooLong')
  assert.deepEqual(last.buttons, [], '悄悄重来，不给按钮')
  const auto = reduceTask(quiet.state, { type: 'retry', runId: 't2', auto: true })
  assert.equal(auto.state.phase, 'working')
  assert.equal(auto.start.autoRecover, true, '这是自己重来的那一次：再不行就不再自己重来')
  assert.equal(auto.start.resume, false, '开新会话')
  assert.equal(auto.start.prompt, '写点东西', '还是用户原来那句')
  assert.deepEqual(auto.start.shown, [], '旧材料不再发')
  assert.equal(auto.state.flow.filter((one) => one.kind === 'user').length, 1, '不叠气泡')
  return auto.state
}

// 重来那一轮还不行：才出横幅「模型请求失败」+「重试」；点了重试照样开新会话
function failsAgain(state, event) {
  const step = reduceTask(state, { type: 'error', taskId: 't2', ...event })
  assert.equal(step.state.phase, 'error')
  assert.equal(step.pet, 'fail')
  const last = step.state.flow.at(-1)
  assert.equal(last.text, copy('stops.fail'))
  assert.equal(last.text, '模型请求失败')
  assert.deepEqual(last.buttons, [{ action: 'retry', label: copy('output.retry') }])
  const banner = toTaskView(step.state).banner
  assert.equal(banner.text, copy('stops.fail'))
  assert.deepEqual(banner.buttons.map((one) => one.action), ['retry'])
  const retry = reduceTask(step.state, { type: 'retry', runId: 't3' })
  assert.equal(retry.start.resume, false, '点重试也开新会话')
  assert.equal('autoRecover' in retry.start, false, '用户点的不算自己重来')
}

test('5 这一句太长了：第一次不出横幅、开新会话悄悄重来；重来还不行才说「模型请求失败」给「重试」', () => {
  assert.equal(reasonForDsh('CONTEXT_WINDOW_EXCEEDED'), 'tooLong', 'dsh 的码归成太长')
  const event = { reason: 'tooLong', dshCode: 'CONTEXT_WINDOW_EXCEEDED' }
  failsAgain(recovers(event), event)
  // 「这一句太长了，拆开说…」那句没了
  assert.throws(() => copy('stops.tooLong'), /没有/)
})

test('6 原文里说了上下文超了（码只说请求有问题）：也归成太长，照样先悄悄重来', () => {
  assert.equal(reasonForError({ reason: 'other', raw: 'maximum context length is 32768 tokens' }), 'tooLong')
  const event = { reason: 'other', raw: 'maximum context length is 32768 tokens' }
  failsAgain(recovers(event), event)
})

test('7 别的请求不对：没归上类的那句（任务进程错误），给重试；不当太长、不悄悄重来', () => {
  const bad = reduceTask(working('写点东西', 't1'), { type: 'error', taskId: 't1', reason: 'other', raw: 'invalid request: model not found' })
  const last = bad.state.flow.at(-1)
  assert.equal(last.text, copy('stops.other'))
  assert.equal(last.text, '任务进程错误')
  assert.deepEqual(last.buttons.map((one) => one.action), ['retry'], '还是给重试')
  assert.equal(bad.pet, 'fail')
  const retry = reduceTask(bad.state, { type: 'retry', runId: 't2' })
  assert.equal(retry.start.resume, true)
})

test('8 服务回 413（这一句太大）：也归成太长，照样先悄悄重来', () => {
  assert.equal(reasonForError({ reason: 'other', raw: '413 Payload Too Large' }), 'tooLong')
  const event = { reason: 'other', raw: '413 Payload Too Large' }
  failsAgain(recovers(event), event)
})

test('9 会话废了的错（工具调用对不上）：那个会话接不下去了，重试开新会话，材料全部重发', () => {
  let s = said(createTask(), '看这个', 'r1', ['C:/材料/A.docx'])
  s = reduceTask(s, { type: 'error', taskId: 'r1', reason: 'toolcall' }).state
  const retry = reduceTask(s, { type: 'retry', runId: 'r2' })
  assert.equal(retry.start.resume, false, '开新会话')
  assert.deepEqual(retry.start.shown, ['C:/材料/A.docx'], '开新会话：材料全部重发')
  assert.equal(retry.state.flow.filter((one) => one.kind === 'user').length, 1, '不叠同一个气泡')
})
