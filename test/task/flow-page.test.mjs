// 任务窗对话流的几处小毛病（深测 flow #8 #11 #12）：
// - 插话以后，上一段还在干活就挂上了「本回答由 AI 生成」：只在整轮做完后、这一轮最后一段回答那一组下面加；
// - 空消息、只挂了文件不打字，点发送都没反应：只有文件时用一句默认的话发出去，什么都没有时发送钮灰着；
//   输入框占位字不再叫「聊天框」；
// - 5000 字的消息原样占满对话流：我说的话太长就折起来，带「展开」。
// 判断在 app/task/flow-marks.mjs（纯函数，页面用），页面那几行照源码断言。

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { isLong, markedReplies } from '../../app/task/flow-marks.mjs'
import { createTask, reduceTask, toTaskView } from '../../app/task/state.mjs'
import { t } from '../../app/copy/copy.mjs'

const page = readFileSync(new URL('../../app/task/task.js', import.meta.url), 'utf8')
const css = readFileSync(new URL('../../app/task/task.css', import.meta.url), 'utf8')
const feed = (state, event) => reduceTask(state, event).state

test('AI 标识：插话把一轮切成两组，干活中一组都不加；做完了只加在最后一段回答那一组', () => {
  let s = createTask()
  s = feed(s, { type: 'send', text: '查今年手机出货量前十，做成 Excel', runId: 'r1' })
  s = feed(s, { type: 'reply', taskId: 'r1', text: '好的，我先查一下今年全球手机出货量的最新数据' })
  s = feed(s, { type: 'steer', taskId: 'r1', id: 'st1', text: '对了，只要国内的' })
  s = feed(s, { type: 'reply', taskId: 'r1', text: '收到，只留国内品牌' })
  let view = toTaskView(s)
  assert.deepEqual([...markedReplies(view.blocks, view.phase)], [], '还在干活：一处都不加')
  s = feed(s, { type: 'end', taskId: 'r1', status: 'done' })
  view = toTaskView(s)
  const marked = [...markedReplies(view.blocks, view.phase)]
  assert.equal(marked.length, 1)
  assert.equal(view.blocks[marked[0]].text, '收到，只留国内品牌')
  // 第二轮干活中：第一轮那处照旧，第二轮的不加
  s = feed(s, { type: 'send', text: '再加一列同比', runId: 'r2' })
  s = feed(s, { type: 'reply', taskId: 'r2', text: '好的，我加上同比' })
  view = toTaskView(s)
  assert.deepEqual([...markedReplies(view.blocks, view.phase)].map((i) => view.blocks[i].text), ['收到，只留国内品牌'])
  // 没有回答的一轮（只有卡、或者被拦下）：不加
  assert.deepEqual([...markedReplies([{ kind: 'user', round: 1 }, { kind: 'note', round: 1 }], 'done')], [])
})

test('页面照 markedReplies 加 AI 标识，不再「这一组有回答、没在干活就加」', () => {
  assert.match(page, /markedReplies\(view\.blocks, view\.phase\)/)
  assert.equal(/kinds\.includes\('reply'\) && !kinds\.includes\('working'\)/.test(page), false)
})

test('我说的话长不长：超过 12 行或 600 字算长', () => {
  assert.equal(isLong('短短一句'), false)
  assert.equal(isLong(Array.from({ length: 12 }, (_, i) => `第${i}行`).join('\n')), false)
  assert.equal(isLong(Array.from({ length: 13 }, (_, i) => `第${i}行`).join('\n')), true)
  assert.equal(isLong('会'.repeat(600)), false)
  assert.equal(isLong('会'.repeat(601)), true)
  assert.equal(isLong(''), false)
  assert.equal(isLong(null), false)
})

test('长消息折起来：只露几行，下面一个「展开」，点了能「收起」；重画对话流时展开着的还展开着', () => {
  assert.match(page, /isLong\(block\.text\)/)
  assert.match(page, /view\.labels\.unfold/)
  assert.match(page, /view\.labels\.fold/)
  assert.match(page, /unfolded\.has\(/)
  const fold = /\.user \.tx \.body\.fold \{([^}]*)\}/.exec(css)
  assert.ok(fold, '折起来的样子没写')
  assert.match(fold[1], /max-height:/)
  assert.match(fold[1], /overflow: hidden/)
  const view = toTaskView(createTask())
  assert.equal(view.labels.unfold, '展开')
  assert.equal(view.labels.fold, '收起')
})

test('「我说的」和插话气泡里的字走 breakableText：一长串中文标点不再卡死排版（折起来的那段也是）', () => {
  assert.match(page, /import \{[^}]*breakableText[^}]*\} from '\.\/markdown-view\.js'/)
  assert.match(page, /tx\.append\(breakableText\(block\.text\)\)/)
  assert.match(page, /body\.append\(breakableText\(block\.text\)\)/)
  assert.equal(/(tx|body)\.textContent = block\.text/.test(page), false)
})

test('只挂了文件不打字：用「看看这些文件」发出去；什么都没有时发送钮灰着；占位字不叫「聊天框」', () => {
  const view = toTaskView(createTask())
  assert.equal(view.labels.filesOnly, '看看这些文件')
  assert.equal(t('input.filesOnly'), '看看这些文件')
  assert.equal(view.input.hint.includes('聊天框'), false)
  assert.match(view.input.hint, /任务窗/)
  // 页面：空字时有小签就发默认那句，没有就不发
  assert.match(page, /view\.tags\.length \? view\.labels\.filesOnly : ''/)
  // 发送钮：没字也没小签就灰着（打字、挂文件时跟着变）
  assert.match(page, /!els\.input\.value\.trim\(\) && !view\.tags\.length/)
})
