// 干到一半被关掉：重开对话最后一行说「程序被退出」，只带「重试」（12-15 审：停下那几行都只给「重试」）；
// 点「重试」接着原来的会话、重发用户原来那句；
// 那一轮写出来的文件照样挂成品卡；退出前问一声（在干的伙伴有几个、说什么）。
// 「被打断」照记录里留着的「开工」记号判（./history.mjs 的 openRound / closeRound），不靠猜。

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { restoreState } from '../../app/task/history-open.mjs'
import { reduceTask, toTaskView } from '../../app/task/state.mjs'
import { quitAsk } from '../../app/task/quit-ask.mjs'
import { partialSince, withPartial } from '../../app/task/outputs.mjs'
import { createHistory } from '../../app/task/history.mjs'
import { t } from '../../app/copy/copy.mjs'

const roots = []

after(() => {
  for (const dir of roots) { try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* Windows 上删不掉就留给系统清 */ } }
})

// 一条被关掉的记录：最后一句是用户说的，而且记号还在（这一轮没收场）
function cutRecord(over = {}) {
  return {
    version: 1,
    id: 'r1',
    kind: 'task',
    startedAt: 100,
    messages: [
      { role: 'me', text: '帮我写一份周报', at: 100 },
      { role: 'it', text: '好，写起来', at: 200 },
      { role: 'me', text: '再补一段', at: 300 },
    ],
    open: { at: 300, runId: 'r1' },
    ...over,
  }
}

test('打开被关掉的对话：最后显示「程序被退出」，只带「重试」', () => {
  const state = restoreState(cutRecord())
  assert.equal(state.phase, 'stopped')
  const last = state.flow.at(-1)
  assert.equal(last.kind, 'note')
  assert.equal(last.text, t('interrupted.note'))
  assert.equal(last.text, '程序被退出')
  assert.deepEqual(last.buttons, [{ action: 'retry', label: t('output.retry') }])
  // 重试要那一轮的要求：最后一句我说的话
  assert.equal(state.prompt, '再补一段')
  // 画出来就是那行灰字和一个「重试」
  const view = toTaskView(state)
  const note = view.blocks.filter((one) => one.kind === 'note').at(-1)
  assert.equal(note.text, t('interrupted.note'))
  assert.deepEqual(note.buttons.map((one) => one.action), ['retry'])
})

test('这一轮收场了的（记号清掉了）：不算被打断', () => {
  // 做完的：记号没了
  const done = restoreState(cutRecord({ open: null }))
  assert.equal(done.phase, 'done')
  assert.equal(done.interrupted, false)
  assert.equal(done.flow.some((one) => one.kind === 'note'), false)

  // 报错收场的：出错的话不进对话记录，只有记号能说它是收场了的
  const failed = restoreState(cutRecord({ open: null, messages: [
    { role: 'me', text: '帮我写一份周报', at: 100 },
  ] }))
  assert.equal(failed.phase, 'done')
  assert.equal(failed.interrupted, false)

  // 这一轮只挂了提问卡等回答：也是收场了，不算被关掉
  const asked = restoreState(cutRecord({ open: null, asks: [{ question: '要哪种格式？', options: ['一', '二'], after: 2 }] }))
  assert.equal(asked.phase, 'done')
  assert.equal(asked.interrupted, false)
  assert.equal(asked.flow.some((one) => one.kind === 'note'), false)
})

test('老记录没有记号：一律不算被打断（宁可不提示，不误报）', () => {
  const old = restoreState(cutRecord({ open: undefined }))
  assert.equal(old.phase, 'done')
  assert.equal(old.interrupted, false)
  assert.equal(old.flow.some((one) => one.kind === 'note'), false)
  // 记号形状不对的也当没有
  const bad = restoreState(cutRecord({ open: '坏了' }))
  assert.equal(bad.interrupted, false)
})

test('做完了的对话：不显示那行；用户点停下的那行（记录里标着 stop）重开还是那行，只带「重试」', () => {
  const done = restoreState(cutRecord({ open: null, messages: [
    { role: 'me', text: '帮我写一份周报', at: 100 },
    { role: 'it', text: '写好了', at: 200 },
  ] }))
  assert.equal(done.phase, 'done')
  assert.equal(done.flow.some((one) => one.kind === 'note'), false)

  const stopped = restoreState(cutRecord({ open: null, messages: [
    { role: 'me', text: '帮我写一份周报', at: 100 },
    { role: 'it', text: '写好了', at: 200 },
  ], notes: [{ text: t('St607'), stop: true, after: 2 }] }))
  assert.equal(stopped.phase, 'stopped')
  assert.equal(stopped.flow.at(-1).text, t('St607'))
  assert.deepEqual(stopped.flow.at(-1).buttons.map((one) => one.action), ['retry'])
  // 停下的不是被打断：点「重试」重发用户原来那句，接着原来的会话
  assert.equal(stopped.interrupted, false)
  const again = reduceTask(stopped, { type: 'retry', runId: 'x' })
  assert.equal(again.start.prompt, '帮我写一份周报')
  assert.equal(again.start.resume, true)
})

test('点「重试」：接着那个会话，重发用户原来那句', () => {
  // 这一轮模型动过了（它说过话）也一样：重发用户原来那句
  const state = restoreState(cutRecord({ messages: [
    { role: 'me', text: '帮我写一份周报', at: 100 },
    { role: 'it', text: '好，写起来', at: 200 },
    { role: 'me', text: '再补一段', at: 300 },
    { role: 'it', text: '补到这里', at: 350 },
  ] }))
  assert.deepEqual(state.flow.at(-1).buttons.map((one) => one.action), ['retry'], '不再有「继续」')
  const again = reduceTask(state, { type: 'retry', runId: 'r9' })
  assert.equal(again.state.phase, 'working')
  assert.equal(again.start.prompt, '再补一段')
  assert.equal(again.start.resume, true, '接着原来的会话')
  assert.equal(again.start.retry, true)
  assert.equal(again.state.flow.filter((one) => one.kind === 'user' && one.text === '再补一段').length, 1, '不叠气泡')
})

test('点「重试」：这一轮模型一个字都没说（这句压根没到它那儿）：也是重发用户原来那句', () => {
  const state = restoreState(cutRecord())
  const next = reduceTask(state, { type: 'retry', runId: 'r9' })
  assert.equal(next.state.phase, 'working')
  assert.equal(next.start.prompt, '再补一段', '重发用户原来那句')
  assert.equal(next.start.retry, true)
  assert.equal(next.start.resume, true)
})

test('「被打断」只用一次：重试过以后再停下，那一行是普通的「已手动中断响应」，也只带「重试」', () => {
  const state = restoreState(cutRecord({ messages: [
    { role: 'me', text: '帮我写一份周报', at: 100 },
    { role: 'it', text: '好，写起来', at: 200 },
    { role: 'me', text: '再补一段', at: 300 },
    { role: 'it', text: '补到这里', at: 350 },
  ] }))
  assert.equal(state.interrupted, true)
  const first = reduceTask(state, { type: 'retry', runId: 'r9' })
  assert.equal(first.state.interrupted, false, '接着做过了就不是被打断的那一轮了')
  // 这一轮它说过话了
  const talked = reduceTask(first.state, { type: 'reply', taskId: 'r9', text: '接着写' }).state
  // 这一轮又停下了
  const stopped = reduceTask(talked, { type: 'end', status: 'cancelled', taskId: 'r9' })
  assert.equal(stopped.state.phase, 'stopped')
  assert.equal(stopped.state.flow.at(-1).text, t('St607'))
  assert.deepEqual(stopped.state.flow.at(-1).buttons.map((one) => one.action), ['retry'])
  // 再点「重试」：还是用户原来那句
  const second = reduceTask(stopped.state, { type: 'retry', runId: 'r10' })
  assert.equal(second.start.prompt, '再补一段')
})

test('退出前问一声：没人干活不问；一个的问它；好几个只列三个', () => {
  assert.equal(quitAsk([]), null)
  assert.equal(quitAsk(null), null)

  // 12-15 定稿：只说谁还在执行任务，不念在做的那件事
  const one = quitAsk([{ name: '小墨', text: '帮我写一份周报' }])
  assert.equal(one.text, '小墨还在执行任务，是否现在就退出')
  assert.equal(one.yes, t('quit.yes'))
  assert.equal(one.no, t('quit.no'))
  // 没起名字的是桌伴自己
  assert.equal(quitAsk([{ name: '', text: '写周报' }]).text, '桌伴还在执行任务，是否现在就退出')

  // 四个在干：只列前三个名字，同一个伙伴只念一次
  const many = quitAsk([
    { name: '甲', text: '一' }, { name: '甲', text: '一又' }, { name: '乙', text: '二' }, { name: '丙', text: '三' }, { name: '丁', text: '四' },
  ])
  assert.equal(many.text, '甲、乙、丙还在执行任务，是否现在就退出')
})

test('那一轮写出来的文件照样挂成品卡：只算记号那一刻以后写的', () => {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-resume-'))
  roots.push(root)
  const ws = join(root, 'ws')
  mkdirSync(ws, { recursive: true })
  const old = join(ws, '上周.docx')
  const fresh = join(ws, '这周.docx')
  writeFileSync(old, 'old')
  writeFileSync(fresh, 'new')
  const at = Date.now()
  // 上周.docx 是上一轮写的（早），这周.docx 是这一轮写的（晚）
  utimesSync(old, new Date(at - 60000), new Date(at - 60000))
  utimesSync(fresh, new Date(at + 1000), new Date(at + 1000))

  const cards = partialSince(ws, at, [])
  assert.deepEqual(cards.map((one) => one.name), ['这周.docx'])
  // 已经挂过卡的不再挂一遍
  assert.deepEqual(partialSince(ws, at, [fresh]).map((one) => one.name), [])
})

test('重开被关掉的对话：挂那一刻以后写的文件挂成成品卡', () => {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-resume-'))
  roots.push(root)
  const ws = join(root, 'ws')
  mkdirSync(ws, { recursive: true })
  const old = join(ws, '上周.docx')
  const fresh = join(ws, '这周.docx')
  writeFileSync(old, 'old')
  writeFileSync(fresh, 'new')
  const at = Date.now()
  utimesSync(old, new Date(at - 60000), new Date(at - 60000))
  utimesSync(fresh, new Date(at + 1000), new Date(at + 1000))

  const record = cutRecord({ open: { at, runId: 'r1' } })
  const state = restoreState(record)
  assert.equal(state.interrupted, true)
  const next = withPartial(state, record, ws)
  assert.deepEqual(next.cards.map((one) => one.name), ['这周.docx'])

  // 收场了的记录：不挂（没被关掉，没有半截产出）
  const closed = cutRecord({ open: null })
  const done = withPartial(restoreState(closed), closed, ws)
  assert.deepEqual(done.cards.map((one) => one.name), [])
})

test('对话记录：开工留记号，收场清记号', () => {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-history-'))
  roots.push(root)
  const tasksDir = join(root, 'tasks')
  mkdirSync(tasksDir, { recursive: true })
  const folder = join(tasksDir, '20261214000000')
  mkdirSync(folder, { recursive: true })
  const history = createHistory({ tasksDir, newsDir: join(root, 'news'), now: () => 1000 })
  history.start({ workspace: folder, prompt: '写一份周报' })

  assert.equal(history.get(folder).open, null, '还没开工')
  history.openRound(folder, { at: 1000, runId: 'r1' })
  assert.deepEqual(history.get(folder).open, { at: 1000, runId: 'r1' })
  // 记号还在 = 还没收场
  assert.equal(restoreState(history.get(folder)).interrupted, true)

  history.closeRound(folder)
  assert.equal(history.get(folder).open, null, '收场了记号就没了')
  assert.equal(restoreState(history.get(folder)).interrupted, false)

  // 用户说话了 = 这一轮开工了：记号又有了
  history.say(folder, 'me', '再补一段')
  assert.ok(history.get(folder).open, '用户说话时留记号')
  assert.equal(restoreState(history.get(folder)).interrupted, true)
})
