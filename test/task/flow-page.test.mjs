// 任务窗对话流的几处小毛病（深测 flow #8 #11 #12）：
// - 插话以后，上一段还在干活就挂上了「本回答由 AI 生成」：只在整轮做完后、这一轮最后一段回答那一组下面加；
// - 空消息、只挂了文件不打字，点发送都没反应：只有文件时用一句默认的话发出去，什么都没有时发送钮灰着；
//   输入框占位字不再叫「聊天框」；
// - 5000 字的消息原样占满对话流：我说的话太长就折起来，带「展开」。
// 判断在 app/task/flow-marks.mjs（纯函数，页面用），页面那几行照源码断言。

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { freshBlocks, isLong, latestMark, mailMarks, markedReplies } from '../../app/task/flow-marks.mjs'
import { createTask, reduceTask, toTaskView } from '../../app/task/state.mjs'
import { t } from '../../app/copy/copy.mjs'
import { markdownBlocks } from '../../app/task/markdown.mjs'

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

test('AI 标识那句话只挂最近做完的那段；前几轮只留小图标', () => {
  const blocks = [
    { kind: 'user', round: 1 }, { kind: 'reply', round: 1, text: '第一轮' },
    { kind: 'user', round: 2 }, { kind: 'reply', round: 2, text: '第二轮' },
    { kind: 'user', round: 3 }, { kind: 'reply', round: 3, text: '第三轮还在说' }, { kind: 'working', round: 3 },
  ]
  const marks = markedReplies(blocks, 'working')
  assert.equal(blocks[latestMark(marks)].text, '第二轮', '第三轮还在干：挂在第二轮')
  const done = markedReplies(blocks.slice(0, 6), 'done')
  assert.equal(blocks[latestMark(done)].text, '第三轮还在说', '做完了：挂到最新那段')
  assert.equal(latestMark(new Set()), -1)
  assert.equal(latestMark(null), -1)
  // 页面：那句话照 latestMark 才挂，图标照 roundNotes 每轮都挂
  assert.match(page, /latestMark\(marks, mails\)/)
  assert.match(page, /markedIndex === latest/)
})

test('最新一条是定时任务、别的伙伴的来信：那句话挂到信（和它带的成品卡）下面，上一段回答不再挂（12-15）', () => {
  const blocks = [
    { kind: 'user', round: 1 }, { kind: 'reply', round: 1, text: '收件文件夹找不到了' },
    { kind: 'user', round: 2, from: '来自「定时任务 收件摘要」的信', text: '这次处理了 1 份文件' }, { kind: 'card', round: 2 },
  ]
  const marks = markedReplies(blocks, 'done')
  const mails = mailMarks(blocks, 'done')
  assert.deepEqual([...mails], [3], '信带着成品卡：挂在卡后面')
  assert.equal(latestMark(marks, mails), 3)
  // 信后面什么都没挂：挂在信自己下面
  assert.equal(latestMark(markedReplies(blocks.slice(0, 3), 'done'), mailMarks(blocks.slice(0, 3), 'done')), 2)
  // 信之后伙伴又回了一段：挂回那段回答
  const answered = [...blocks, { kind: 'user', round: 3 }, { kind: 'reply', round: 3, text: '好的' }]
  assert.equal(answered[latestMark(markedReplies(answered, 'done'), mailMarks(answered, 'done'))].text, '好的')
  // 信那一轮还在干（伙伴正在回这封信）：不算
  assert.deepEqual([...mailMarks([...blocks.slice(0, 3), { kind: 'working', round: 2 }], 'working')], [])
  // 定时任务那一期（12-18）：界面上不写「来自…的信」那行（没有 from，带 routine），照样算 AI 写的、挂标识
  const routineBlocks = [...blocks.slice(0, 2), { kind: 'user', round: 2, routine: true, text: '该喝水啦' }]
  assert.deepEqual([...mailMarks(routineBlocks, 'done')], [2])
  assert.equal(latestMark(markedReplies(routineBlocks, 'done'), mailMarks(routineBlocks, 'done')), 2)
  // 页面：信自己下面也挂得上
  assert.match(page, /index === latest && \(block\.from \|\| block\.routine\)/)
})

test('页面照 markedReplies 加 AI 标识，不再「这一组有回答、没在干活就加」', () => {
  assert.match(page, /markedReplies\(view\.blocks, view\.phase\)/)
  assert.equal(/kinds\.includes\('reply'\) && !kinds\.includes\('working'\)/.test(page), false)
})

test('新起一段（桌伴替伙伴开的那一轮，招呼）：换了一轮、前面没有「我说的」的那一块，另起一段', () => {
  // 招呼那一轮：前面是上一轮的回答，没有「我说的」把它隔开 → 另起一段，不接在上一条回答后头
  const blocks = [
    { kind: 'user', round: 1 }, { kind: 'reply', round: 1, text: '第一轮' },
    { kind: 'reply', round: 2, text: '又见面了' },
  ]
  assert.deepEqual([...freshBlocks(blocks)], [2])
  // 普通的一轮：前面有「我说的」→ 不另起
  assert.deepEqual([...freshBlocks([{ kind: 'user', round: 1 }, { kind: 'reply', round: 1 }])], [])
  // 插话也是「我说的」：不另起
  assert.deepEqual([...freshBlocks([{ kind: 'reply', round: 1 }, { kind: 'steer', round: 1 }, { kind: 'reply', round: 1 }])], [])
  // 页面照这个另起一段，上面一条细线
  assert.match(page, /freshBlocks\(view\.blocks\)/)
  assert.match(page, /'them fresh'/)
  assert.match(css, /\.them\.fresh \{[^}]*border-top/)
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
  // 用户说的话走 breakableText；别的伙伴来的信（from）、定时任务那一期（routine）走 markdownEl（排版、链接能点）。折起来的那段一样
  //：折着的那段只画开头（foldPreview），展开才画全文，所以 textOf 带上要画的那截字
  assert.match(page, /const textOf = \(text\) => \(block\.from \|\| block\.routine \? markdownEl\(text, bridge\) : breakableText\(text\)\)/)
  assert.match(page, /tx\.append\(textOf\(block\.text\)\)/)
  assert.match(page, /body\.append\(textOf\(open \? block\.text : head\)\)/)
  assert.equal(/(tx|body)\.textContent = block\.text/.test(page), false)
})

test(' 定时任务来信是模型写的：粗体、链接照 Markdown 画（不放 raw HTML）；仍不画「来自…的信」那行，用户说的话照旧原样', () => {
  const said = '今天最低 **-4℃**，来源 [中国天气网](https://www.weather.com.cn/) https://a.example/x <b>粗</b>'
  const s = feed(createTask(), { type: 'mail', runId: 'r1', text: '（信头）' + said, said, from: '定时任务 天气到点验证', routine: '天气到点验证' })
  const mail = toTaskView(s).blocks.find((one) => one.kind === 'user')
  assert.equal(mail.routine, true)
  assert.equal(mail.from, undefined, 'rc.21：定时任务来信不画来信头')
  assert.equal(mail.text, said)
  // 页面拿 block.routine 走 markdownEl（上一条测试断言了 textOf），markdownEl 用的就是 markdownBlocks
  const segs = markdownBlocks(mail.text).flatMap((one) => one.segs || [])
  assert.ok(segs.some((one) => one.bold && one.text === '-4℃'), '粗体')
  assert.ok(segs.some((one) => one.text === '中国天气网' && one.link === 'https://www.weather.com.cn/'), '[文字](链接) 能点')
  assert.ok(segs.some((one) => one.link === 'https://a.example/x'), '裸网址能点')
  assert.ok(segs.some((one) => !one.link && one.text.includes('<b>粗</b>')), 'raw HTML 照字摆，不当标签')
  // 普通用户气泡：没有 from 也没有 routine，走 breakableText
  const mine = toTaskView(feed(createTask(), { type: 'send', text: said, runId: 'r2' })).blocks.find((one) => one.kind === 'user')
  assert.equal(Boolean(mine.from || mine.routine), false)
  // 定时任务来信那个白气泡的样子不变（userEl 的 className、from 那行只认 block.from）
  assert.match(page, /el\.className = block\.from \? 'user mail' : block\.routine \? 'user mail routine' : 'user'/)
  assert.match(page, /if \(block\.from\) \{\r?\n\s*const from = document\.createElement\('div'\)/)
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
  assert.match(page, /isBlank\(els\.input\.value\) && !view\.tags\.length/)
})
