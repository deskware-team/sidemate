// 同一份文件同一轮只挂一张卡：点「重试」时上一轮那个用户气泡挪到新一轮，这一轮的消息被拆成两段，
// 挨着下一块算一轮的末尾会在两段末尾各挂一次这一轮的成品卡（一份文件挂出两张卡）。
// 交稿和「这一轮动过的文件」报的是同一个文件时，也只挂一张。

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { outputCards } from '../../app/task/outputs.mjs'
import { createTask, reduceTask, toTaskView } from '../../app/task/state.mjs'

const roots = []
after(() => {
  for (const dir of roots) { try { rmSync(dir, { recursive: true, force: true }) } catch { /* Windows 上删不掉就留给系统清 */ } }
})

// 出错 → 点「重试」→ 这一轮做完出了成品
function retried() {
  let s = reduceTask(createTask(), { type: 'send', text: '帮我写一份通知', runId: 'r1' }).state
  s = reduceTask(s, { type: 'reply', text: '好的，我先查一下放假安排', taskId: 'r1' }).state
  s = reduceTask(s, { type: 'error', taskId: 'r1', code: 'TRANSPORT', detail: 'Connection error.: bad port', raw: 'Connection error.: bad port' }).state
  assert.equal(s.phase, 'error')
  s = reduceTask(s, { type: 'retry', runId: 'r2' }).state
  s = reduceTask(s, { type: 'reply', text: '通知已经做好了', taskId: 'r2' }).state
  s = reduceTask(s, { type: 'output', taskId: 'r2', name: '通知.docx', to: 'C:/o/通知.docx' }).state
  return s
}

test('重试以后同一份文件只挂一张卡，挂在做出它的那一轮最后一句回话后面', () => {
  const s = retried()
  const blocks = toTaskView(s).blocks
  const cards = blocks.filter((one) => one.kind === 'card')
  assert.equal(cards.length, 1, '一份文件一张卡')
  assert.equal(cards[0].card.name, '通知.docx')
  assert.equal(cards[0].round, 2)
  // 挂在那一轮最后一句回话后面，不挂在用户那句话下面
  const at = blocks.findIndex((one) => one.kind === 'card')
  const reply = blocks.findIndex((one) => one.kind === 'reply' && one.round === 2)
  const user = blocks.findIndex((one) => one.kind === 'user')
  assert.ok(reply >= 0 && user >= 0)
  assert.ok(at > reply, '卡在回话后面')
  assert.ok(at > user, '不在用户那句话前面')
  assert.equal(s.cards.length, 1, '状态里也只有一张卡')
})

test('重试以后网页卡也只挂一张', () => {
  let s = retried()
  s = reduceTask(s, { type: 'web-card', taskId: 'r2', round: 2, card: { url: 'https://example.com', title: '放假安排', domain: 'example.com', note: '', more: 0 } }).state
  const blocks = toTaskView(s).blocks
  assert.equal(blocks.filter((one) => one.kind === 'web').length, 1)
})

test('交稿和「这一轮动过的文件」报的是同一份文件：只挂一张卡', () => {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-once-'))
  roots.push(root)
  const ws = join(root, 'ws')
  mkdirSync(ws, { recursive: true })
  const file = join(ws, '通知.docx')
  writeFileSync(file, '成品')
  const cards = outputCards({
    workspace: ws,
    presented: [{ path: '通知.docx' }],
    artifacts: [{ path: file, name: '通知.docx' }],
  })
  assert.equal(cards.length, 1)
  assert.equal(cards[0].kind, 'made')
  assert.equal(cards[0].presented, true)
})

test('跑代码顺带生成的 __pycache__ / .pyc / node_modules：不出成品卡（12-16 x18 P3-3）', () => {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-once-'))
  roots.push(root)
  const ws = join(root, 'ws')
  mkdirSync(join(ws, 'score_tool', '__pycache__'), { recursive: true })
  mkdirSync(join(ws, 'node_modules', 'x'), { recursive: true })
  const made = [
    join(ws, 'score_tool', 'score.py'),
    join(ws, 'score_tool', '__pycache__', 'score.cpython-312.pyc'),
    join(ws, 'score_tool', 'old.pyc'),
    join(ws, 'node_modules', 'x', 'index.js'),
  ]
  for (const one of made) writeFileSync(one, 'x')
  const cards = outputCards({ workspace: ws, artifacts: made.map((path) => ({ path })) })
  assert.deepEqual(cards.map((one) => one.name), ['score.py'])
})

test('同一份文件路径写法差一点（win32 上盘符大小写不同）：还是一张卡', () => {
  if (process.platform !== 'win32') return
  const root = mkdtempSync(join(tmpdir(), 'sidemate-once-'))
  roots.push(root)
  const ws = join(root, 'ws')
  mkdirSync(ws, { recursive: true })
  const file = join(ws, '通知.docx')
  writeFileSync(file, '成品')
  const lower = ws.replace(/^([A-Z])/, (m) => m.toLowerCase())
  const cards = outputCards({
    workspace: ws,
    presented: [{ path: file }],
    artifacts: [{ path: join(lower, '通知.docx'), name: '通知.docx' }],
  })
  assert.equal(cards.length, 1)
})
