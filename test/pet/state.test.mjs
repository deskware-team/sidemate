import assert from 'node:assert/strict'
import test from 'node:test'
import { clearHeld, createState, heldTask, reduce } from '../../app/pet/state.mjs'
import { bubbleOf } from '../../app/pet/bubble.mjs'
import { t } from '../../app/copy/copy.mjs'

const at = 1

test('待命是第一态', () => {
  const state = createState()
  assert.equal(state.mode, 'idle')
  assert.equal(state.message, '')
})

test('第一个进度是干活中，那一行记着', () => {
  const step = reduce(createState(), { type: 'progress', taskId: 't1', at, text: '在看材料 2/5' })
  assert.equal(step.state.mode, 'work')
  assert.equal(step.state.taskId, 't1')
  assert.equal(step.state.message, '在看材料 2/5')
  assert.equal(step.notify, false)
})

test('产出和用量都还是干活中', () => {
  const working = reduce(createState(), { type: 'progress', taskId: 't1', at, text: '在写' }).state
  for (const type of ['artifact', 'usage']) {
    const step = reduce(working, { type, taskId: 't1', at })
    assert.equal(step.state.mode, 'work')
    assert.equal(step.state.message, '在写')
  }
})

test('做完了：笑眼，一直保持到点开小岛', () => {
  const done = reduce(createState(), { type: 'end', taskId: 't1', at, status: 'done' })
  assert.equal(done.state.mode, 'done')
  assert.equal(done.hold, true)
  // 通知正文跟小岛悬停那行同一句（状态码 St705）
  assert.equal(done.state.notice, '有新消息')
  const cancelled = reduce(done.state, { type: 'end', taskId: 't1', at, status: 'cancelled' })
  assert.equal(cancelled.state.mode, 'idle')
  assert.equal(cancelled.hold, false)
})

test('正看着时做完（notify: false）：照样笑眼；窗一直开着接着说下一句，新一轮照常变回干活中，不停在上一轮', () => {
  let state = reduce(createState(), { type: 'progress', taskId: 'run1', text: '在写' }).state
  state = reduce(state, { type: 'end', status: 'done', taskId: 'run1', notify: false }).state
  assert.equal(state.mode, 'done')
  state = reduce(state, { type: 'running', count: 1 }).state
  state = reduce(state, { type: 'progress', taskId: 'run2', text: '在读' }).state
  assert.equal(state.mode, 'work')
  assert.equal(state.taskId, 'run2')
  // 没在看时做完的那个，别的任务的动静照旧顶不掉（等用户点开小岛）
  let held = reduce(createState(), { type: 'end', status: 'done', taskId: 'run1' }).state
  held = reduce(held, { type: 'progress', taskId: 'run2', text: '在读' }).state
  assert.equal(held.mode, 'done')
  assert.equal(held.taskId, 'run1')
})

test('做完时没在看（任务窗在后台）、之后直接在那条对话里接着说：seen 一来，新一轮照常变回干活中', () => {
  let state = reduce(createState(), { type: 'end', status: 'done', taskId: 'run1' }).state
  assert.equal(reduce(state, { type: 'progress', taskId: 'run2', text: '在读' }).state.mode, 'done', '没 seen 时别的任务顶不掉')
  state = reduce(state, { type: 'seen', taskId: 'run1' }).state
  state = reduce(state, { type: 'progress', taskId: 'run2', text: '在读' }).state
  assert.equal(state.mode, 'work')
  // seen 说的不是停着的这一轮：不动
  const held = reduce(createState(), { type: 'end', status: 'done', taskId: 'run1' }).state
  assert.equal(reduce(held, { type: 'seen', taskId: 'other' }).state, held)
})

test('停下了：回到平时，悬停那行说平时那几句（0.5 起不再单说「停下了」）；新一轮来了照常干活', () => {
  let state = reduce(createState(), { type: 'progress', taskId: 'run1', text: '在写' }).state
  state = reduce(state, { type: 'end', status: 'cancelled', taskId: 'run1' }).state
  assert.equal(state.mode, 'idle')
  assert.equal(bubbleOf(state).text, t('St707'))
  state = reduce(state, { type: 'progress', taskId: 'run2', text: '在读' }).state
  assert.equal(state.mode, 'work')
  assert.equal(state.stopped, undefined)
})

test('没干成是平线，不是等你说话', () => {
  const step = reduce(createState(), { type: 'error', taskId: 't1', at, message: '余额不够' })
  assert.equal(step.state.mode, 'fail')
  assert.equal(step.state.message, '余额不够')
  assert.equal(step.notify, true)
  const ended = reduce(createState(), { type: 'end', taskId: 't1', at, status: 'error', message: '没写成' })
  assert.equal(ended.state.mode, 'fail')
  assert.equal(ended.state.message, '没写成')
  const fallback = reduce(createState(), { type: 'end', taskId: 't1', at, status: 'error' })
  // 什么都没带：状态码 St706
  assert.equal(fallback.state.message, '出错了！')
})

test('它问你一句：要你看一眼', () => {
  const step = reduce(createState(), { type: 'ask', taskId: 't1', at, message: '第三节要不要再短一点？' })
  assert.equal(step.state.mode, 'look')
  assert.equal(step.state.message, '第三节要不要再短一点？')
  assert.equal(step.hold, true)
  // 通知照旧是那句「等你一句话」，冒的那一行里是它问的那句
  const withNotice = reduce(createState(), { type: 'ask', taskId: 't1', at, message: '要不要再短一点？', notice: '等你一句话' })
  assert.equal(withNotice.state.notice, '等你一句话')
  assert.equal(withNotice.state.message, '要不要再短一点？')
})

test('有任务在等确认：小岛说「等你确认」', () => {
  const step = reduce(createState(), { type: 'confirm', taskId: 't1', at, message: '等你确认' })
  assert.equal(step.state.mode, 'confirm')
  assert.equal(step.state.message, '等你确认')
  assert.equal(step.hold, true)
  // 点小岛交给任务窗的是那一轮的 taskId
  assert.deepEqual(heldTask(step.state), { taskId: 't1' })
  // 用户点了以后回到干活中
  const back = reduce(step.state, { type: 'progress', taskId: 't1', at, text: '' })
  assert.equal(back.state.mode, 'work')
})

test('开任务窗：做完了、要你看一眼、没干成都收回去，干活中不动', () => {
  const fail = reduce(createState(), { type: 'error', taskId: 't1', at, message: '看一眼' }).state
  assert.equal(clearHeld(fail).mode, 'idle')
  const done = reduce(createState(), { type: 'end', taskId: 't1', at, status: 'done' }).state
  assert.equal(clearHeld(done).mode, 'idle')
  const look = reduce(createState(), { type: 'ask', taskId: 't1', at, message: '要不要？' }).state
  assert.equal(clearHeld(look).mode, 'idle')
  const working = reduce(createState(), { type: 'progress', taskId: 't1', at, text: '在写' }).state
  assert.equal(clearHeld(working), working)
  // 等你确认：开了窗也还在等用户点那张卡，不收（12-10 回归 r4：一开窗就变回「执行中 · N 秒」）
  const confirm = reduce(createState(), { type: 'confirm', taskId: 't1', at, message: t('perm.wait') }).state
  assert.equal(confirm.mode, 'confirm')
  assert.equal(clearHeld(confirm), confirm)
})

test('换个任务号也算开工了', () => {
  const step = reduce(createState(), { type: 'tick', taskId: 't9', at })
  assert.equal(step.state.mode, 'work')
})

test('阶段：干活中记着，出了干活就清掉', () => {
  const working = reduce(createState(), { type: 'progress', taskId: 't1', at, text: '在写' }).state
  // 干活中还没记下阶段：先当「在读」
  assert.equal(working.phase, 'read')
  const write = reduce(working, { type: 'phase', taskId: 't1', at, phase: 'write' })
  assert.equal(write.state.phase, 'write')
  // 阶段只换阶段：不换状态、不弹通知
  assert.equal(write.state.mode, 'work')
  assert.equal(write.notify, false)
  const think = reduce(write.state, { type: 'phase', taskId: 't1', at, phase: 'think' })
  assert.equal(think.state.phase, 'think')
  // 同一个阶段再来一遍：不换状态
  const same = reduce(think.state, { type: 'phase', taskId: 't1', at, phase: 'think' })
  assert.equal(same.state, think.state)
  // 做完了：阶段清掉
  const done = reduce(think.state, { type: 'end', taskId: 't1', at, status: 'done' })
  assert.equal(done.state.phase, '')
})

test('几个任务同时跑：以最近一条阶段为准', () => {
  const one = reduce(createState(), { type: 'progress', taskId: 't1', at, text: '' }).state
  const two = reduce(one, { type: 'phase', taskId: 't2', at, phase: 'write' })
  assert.equal(two.state.phase, 'write')
  assert.equal(two.state.mode, 'work')
})

test('点小岛交给任务窗的：停在做完了 / 要你看一眼 / 没干成时是那一轮的 taskId，别的时候不带', () => {
  const done = reduce(createState(), { type: 'end', taskId: 'a', at, status: 'done' }).state
  assert.deepEqual(heldTask(done), { taskId: 'a' })
  const look = reduce(createState(), { type: 'ask', taskId: 'b', at, message: '要不要？' }).state
  assert.deepEqual(heldTask(look), { taskId: 'b' })
  const fail = reduce(createState(), { type: 'error', taskId: 'c', at, message: '坏了' }).state
  assert.deepEqual(heldTask(fail), { taskId: 'c' })
  assert.equal(heldTask(reduce(createState(), { type: 'progress', taskId: 'd', at, text: '' }).state), undefined)
  assert.equal(heldTask(createState()), undefined)
  assert.equal(heldTask(clearHeld(done)), undefined)
})

test('任务窗开着（open: true，12-10）：做完了、在等你回一句、没干成都不上小岛、不弹通知；跑完了照常回待命', () => {
  const working = reduce(createState(), { type: 'progress', taskId: 'run1', text: '在写' }).state
  for (const event of [
    { type: 'end', status: 'done', taskId: 'run1' },
    { type: 'ask', taskId: 'run1', message: '要不要？' },
    { type: 'error', taskId: 'run1', message: '坏了' },
    { type: 'end', status: 'error', taskId: 'run1' },
  ]) {
    const step = reduce(working, { ...event, open: true })
    assert.equal(step.state, working, `${event.type}：小岛照旧是干活中`)
    assert.equal(step.notify, false)
    assert.equal(step.hold, false)
  }
  // 「几个在跑」随后就到：都停了回待命，眼睛又跟鼠标
  const after = reduce(reduce(working, { type: 'end', status: 'done', taskId: 'run1', open: true }).state, { type: 'running', count: 0 })
  assert.equal(after.state.mode, 'idle')
  // 后台那个伙伴做完了（正看着别的）：一样不上小岛
  assert.equal(reduce(createState(), { type: 'end', status: 'done', taskId: 'news-1', open: true }).state.mode, 'idle')
  // 收起来以后做完的：照旧笑眼、弹通知
  const closed = reduce(working, { type: 'end', status: 'done', taskId: 'run1' })
  assert.equal(closed.state.mode, 'done')
  assert.equal(closed.notify, true)
})

test('任务窗开着时「等你确认」照样上小岛（卡没点之前一直在等），只是不弹通知；挂着的确认不被开着时做完的别的伙伴顶掉', () => {
  const step = reduce(createState(), { type: 'confirm', taskId: 'run1', message: t('perm.wait'), open: true })
  assert.equal(step.state.mode, 'confirm')
  assert.equal(step.notify, false)
  const other = reduce(step.state, { type: 'end', status: 'done', taskId: 'run2', open: true })
  assert.equal(other.state.mode, 'confirm')
  assert.equal(other.state.taskId, 'run1')
  // 收着时来的确认照旧弹通知
  assert.equal(reduce(createState(), { type: 'confirm', taskId: 'run1', message: t('perm.wait') }).notify, true)
})
