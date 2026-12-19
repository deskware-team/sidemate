import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { bubbleOf, elapsedText } from '../../app/pet/bubble.mjs'
import { has, t } from '../../app/copy/copy.mjs'
import { clearHeld, createState, reduce } from '../../app/pet/state.mjs'

test('待命：几句轮换（页面每次张开换一句），没有能点的；当前模型能看图才加「拖个图片试试？」', () => {
  const line = bubbleOf({ mode: 'idle' })
  assert.equal(line.text, '拖个文件试试？')
  assert.deepEqual(line.tips, ['拖个文件试试？', '点我试试？', '右键我试试？'])
  assert.deepEqual(line.actions, [])
  assert.deepEqual(bubbleOf({ mode: 'idle', sees: true }).tips, ['拖个文件试试？', '点我试试？', '右键我试试？', '拖个图片试试？'])
  assert.deepEqual(bubbleOf({ mode: 'idle', sees: false }).tips.includes('拖个图片试试？'), false)
})

test('有什么事都不影响平时那几句：用了多少轮、叫什么伙伴，悬停照旧轮着冒玩法提示（12-12 改回：老用户也要这几句）', () => {
  assert.equal(bubbleOf({ mode: 'idle', newbie: false, botName: '会议纪要' }).text, '拖个文件试试？')
  assert.deepEqual(bubbleOf({ mode: 'idle', newbie: false, botName: '会议纪要' }).tips, ['拖个文件试试？', '点我试试？', '右键我试试？'])
})

test('有新新闻（红点亮着）：停上来冒的那行换成新闻那句', () => {
  const line = bubbleOf({ mode: 'idle', news: true })
  assert.equal(line.text, '新闻好了！')
  assert.deepEqual(line.actions, [])
  assert.equal(line.tips, undefined)
  // 做完了、要你看一眼这些保持状态也一律换成新闻那句：点一下开的是新闻
  assert.equal(bubbleOf({ mode: 'done', news: true }).text, '新闻好了！')
  assert.equal(bubbleOf({ mode: 'fail', news: true, message: '坏了' }).text, '新闻好了！')
})

test('干活中：跟任务窗状态行同一句（四类），不冒过程话、不带计时（12-10 升级测试 P3-1）', () => {
  assert.equal(bubbleOf({ mode: 'work', message: t('St204') }).text, t('St204'))
  assert.equal(bubbleOf({ mode: 'work', message: t('St208') }).text, t('St208'))
  // 不是那四类的（过程话、空的）一律思考中
  assert.equal(bubbleOf({ mode: 'work', message: '在看材料 2/5' }).text, t('St102'))
  assert.equal(bubbleOf({ mode: 'work' }).text, t('St102'))
  assert.equal(bubbleOf({ mode: 'work', message: t('St102'), elapsed: '1 分 20 秒' }).text, t('St102'))
  assert.equal(elapsedText(0), '0 秒')
  assert.equal(elapsedText(20000), '20 秒')
  assert.equal(elapsedText(80000), '1 分 20 秒')
  // 就算红点在等，也还是干活那句（活干完才提醒）
  assert.equal(bubbleOf({ mode: 'work', news: true }).text, t('St102'))
})

test('干活中在等重试：模型忙，N 秒后重试；倒数到 0 是重新连接中', () => {
  const now = 1_000_000
  assert.equal(bubbleOf({ mode: 'work', wait: now + 37_000, elapsed: '2 分' }, now).text, '模型忙，37 秒后重试')
  assert.equal(bubbleOf({ mode: 'work', wait: now - 1, elapsed: '2 分' }, now).text, '模型忙，重新连接中')
})

test('等重试时照错的种类说：断网、服务出错都说「模型服务暂不可用」（12-15 审），模型忙说「模型忙」，跟任务窗那行一样', () => {
  const now = 1_000_000
  assert.equal(bubbleOf({ mode: 'work', wait: now + 37_000, waitKind: 'network' }, now).text, '模型服务暂不可用，37 秒后重试')
  assert.equal(bubbleOf({ mode: 'work', wait: now + 37_000, waitKind: 'server' }, now).text, '模型服务暂不可用，37 秒后重试')
  assert.equal(bubbleOf({ mode: 'work', wait: now - 1, waitKind: 'server' }, now).text, '模型服务暂不可用，重新连接中')
  assert.equal(bubbleOf({ mode: 'work', wait: now + 37_000, waitKind: 'busy' }, now).text, '模型忙，37 秒后重试')
  assert.equal(bubbleOf({ mode: 'work', wait: now - 1, waitKind: 'network' }, now).text, '模型服务暂不可用，重新连接中')
  // 小岛记着种类：任务窗那头的进度事件带过来
  let s = reduce(createState(), { type: 'progress', taskId: 't1', text: '', wait: now + 5_000, waitKind: 'network' }).state
  assert.equal(s.waitKind, 'network')
  assert.equal(bubbleOf(s, now).text, '模型服务暂不可用，5 秒后重试')
  s = reduce(s, { type: 'progress', taskId: 't1', text: '' }).state
  assert.equal(s.wait, undefined)
  assert.equal(s.waitKind, undefined)
})

test('回完了（12-11）：小岛说「有新消息」，交了文件也不给「打开文件夹」，也不记文件', () => {
  let s = reduce(createState(), { type: 'end', taskId: 'a', status: 'done', path: 'C:\\桌伴\\任务\\a\\周报.docx' }).state
  assert.equal(s.artifact, '')
  assert.deepEqual(bubbleOf(s), { text: '有新消息', actions: [] })
  // 还没点开小岛，后台另一个也回完了：说的是它
  s = reduce(s, { type: 'end', taskId: 'b', status: 'done' }).state
  assert.equal(s.taskId, 'b')
  assert.deepEqual(bubbleOf(s).actions, [])
  // 系统通知知道是哪个伙伴就说是谁回的；不知道就说有新消息
  assert.equal(reduce(createState(), { type: 'end', taskId: 'c', status: 'done', who: '小周' }).state.notice, '小周 回你了')
  assert.equal(reduce(createState(), { type: 'end', taskId: 'c', status: 'done' }).state.notice, '有新消息')
  // 定时任务来信那一轮做完（12-17 晚）：通知写定时任务的名字，看得出提醒的是什么
  assert.equal(reduce(createState(), { type: 'end', taskId: 'c', status: 'done', who: '桌伴', routine: '提醒喝水' }).state.notice, '⏰ 提醒喝水')
  // 壳里也没有「打开文件夹」那条路了
  assert.doesNotMatch(readFileSync(new URL('../../app/pet/shell.mjs', import.meta.url), 'utf8'), /showItemInFolder/)
})

test('在问你（look）不再单说「在等你回一句」（12-15 审），照平时那几句；回完了、没干成：定稿的几句，能点的照旧', () => {
  const look = bubbleOf({ mode: 'look', message: '第三节要不要再短一点？' })
  assert.deepEqual(look, bubbleOf({ mode: 'idle' }))
  assert.equal(look.text, t('St707'))
  assert.deepEqual(bubbleOf({ mode: 'look', sees: true }).tips, bubbleOf({ mode: 'idle', sees: true }).tips)
  assert.equal(has('St704'), false, '那句字删了')
  const done = bubbleOf({ mode: 'done', artifact: '综述.docx' })
  assert.equal(done.text, '有新消息')
  assert.deepEqual(done.actions, [])
  const fail = bubbleOf({ mode: 'fail', message: t('stops.balance') })
  assert.equal(fail.text, '出错了！')
  assert.deepEqual(fail.actions, [], '不是配置类的错：去设置也改不了，不给按钮')
})

test('没干成：只有配置类的错给「设置」，开的是模型页；任务进程错误这类不叫人去设置（原来一律「去设置」、进去是用量页）', () => {
  // 配置类（密钥无效、没配模型、自定义线路连不上）：任务窗横幅上有「设置」，事件带 go: 'models'
  const config = reduce(createState(), { type: 'error', taskId: 't1', message: t('stops.keyBroken'), go: 'models' }).state
  assert.equal(config.go, 'models')
  assert.deepEqual(bubbleOf(config), { text: '出错了！', actions: [{ id: 'settings', label: t('desk.goSettings') }] })
  assert.equal(t('desk.goSettings'), '设置')
  // 任务进程错误（崩了、工具调用对不上……）、模型回的话坏了这些：横幅上没有「设置」，事件不带 go
  const crash = reduce(createState(), { type: 'error', taskId: 't2', message: t('stops.crash') }).state
  assert.equal(t('stops.crash'), '任务进程错误')
  assert.equal(crash.go, undefined)
  assert.deepEqual(bubbleOf(crash), { text: '出错了！', actions: [] })
  // 认不得的 go 不收
  assert.equal(reduce(createState(), { type: 'error', taskId: 't3', message: 'x', go: 'usage' }).state.go, undefined)
  // 壳那头：「设置」开模型页，「重新登录」开通行证页，不再落到默认的用量页
  const shell = readFileSync(new URL('../../app/pet/shell.mjs', import.meta.url), 'utf8')
  assert.match(shell, /openSettings\(id === 'pass' \? 'user' : 'models'\)/)
})

test('通行证退出了：小岛说的跟任务窗横幅一样，按钮去通行证页（原来是「出错了！ 去设置」）', () => {
  const pass = bubbleOf({ mode: 'fail', go: 'pass', message: '桌伴通行证已退出，重新登录或换个模型' })
  assert.equal(pass.text, '桌伴通行证已退出，重新登录或换个模型')
  assert.deepEqual(pass.actions, [{ id: 'pass', label: '重新登录' }])
  // 状态里：报错事件带着 go: 'pass' 才这么说；别的错照旧
  const held = reduce(createState(), { type: 'error', taskId: 't1', message: '桌伴通行证已退出，重新登录或换个模型', go: 'pass' }).state
  assert.equal(held.mode, 'fail')
  assert.equal(held.go, 'pass')
  assert.deepEqual(bubbleOf(held).actions, [{ id: 'pass', label: '重新登录' }])
  const other = reduce(createState(), { type: 'error', taskId: 't2', message: '模型连接中断' }).state
  assert.equal(other.go, undefined)
  assert.deepEqual(bubbleOf(other), { text: '出错了！', actions: [] })
  // 壳那头：「重新登录」开设置的通行证页
  const shell = readFileSync(new URL('../../app/pet/shell.mjs', import.meta.url), 'utf8')
  assert.match(shell, /openSettings\(id === 'pass' \? 'user' :/)
})

test('冒的那一行上的按钮点了真有反应：页面发的是按钮的 id（一个字符串），壳照这个认（原来读 payload.id，三个按钮都没反应）', () => {
  const page = readFileSync(new URL('../../app/pet/pet.js', import.meta.url), 'utf8')
  const shell = readFileSync(new URL('../../app/pet/shell.mjs', import.meta.url), 'utf8')
  assert.match(page, /pet\.action\(action\.id\)/)
  assert.match(shell, /const id = typeof payload === 'string' \? payload : payload\?\.id/)
})

test('有任务在等确认：小岛冒的那一行是「等你确认」', () => {
  assert.equal(bubbleOf({ mode: 'confirm', message: '等你确认' }).text, '等你确认')
  assert.equal(bubbleOf({ mode: 'confirm' }).text, '等你确认')
})

test('等你确认不能被新闻盖掉（排在新闻前面）；在问你（look）不再单说，红点亮着就说新闻那句', () => {
  assert.equal(bubbleOf({ mode: 'look', news: true }).text, '新闻好了！')
  assert.equal(bubbleOf({ mode: 'confirm', news: true, message: 'x' }).text, 'x')
  assert.equal(bubbleOf({ mode: 'confirm', news: true }).text, '等你确认')
})

test('小岛记着：在等重试的倒数、现在的模型看不看得了图（换状态不丢）', () => {
  let s = reduce(createState(), { type: 'sees', sees: true }).state
  assert.equal(s.mode, 'idle')
  assert.equal(s.sees, true)
  s = reduce(s, { type: 'progress', taskId: 't1', text: '', wait: 1234 }).state
  assert.equal(s.mode, 'work')
  assert.equal(s.wait, 1234)
  assert.equal(s.sees, true)
  // 重试起来了：不带 wait 的那一声，倒数就没了
  s = reduce(s, { type: 'progress', taskId: 't1', text: '' }).state
  assert.equal(s.wait, undefined)
  s = reduce(s, { type: 'end', taskId: 't1', status: 'done' }).state
  assert.equal(s.sees, true)
  assert.equal(clearHeld(s).sees, true)
  assert.equal(reduce(s, { type: 'end', taskId: 't1', status: 'cancelled' }).state.sees, true)
  // 换了个看不了图的模型：跟着变
  assert.equal(reduce(s, { type: 'sees', sees: false }).state.sees, false)
})

test('两个以上任务同时在跑：同时在做 N 件事（一个的时候说状态行那一类）', () => {
  assert.equal(bubbleOf({ mode: 'work', running: 2, elapsed: '1 分 20 秒' }).text, '同时在做 2 件事')
  assert.equal(bubbleOf({ mode: 'work', running: 3, wait: Date.now() + 9_000 }).text, '同时在做 3 件事')
  assert.equal(bubbleOf({ mode: 'work', running: 1, message: t('St209') }).text, t('St209'))
  // 有一个做完了还没看：说的是它，不是还在跑的那几个
  assert.equal(bubbleOf({ mode: 'done', running: 2 }).text, '有新消息')
})

test('小岛说的是最近做完（没干成、在问你）的那个：别的任务的动静不顶掉它', () => {
  let s = reduce(createState(), { type: 'running', count: 2 }).state
  assert.equal(s.mode, 'work')
  assert.equal(s.running, 2)
  s = reduce(s, { type: 'progress', taskId: 'a', text: '' }).state
  s = reduce(s, { type: 'progress', taskId: 'b', text: '' }).state
  // a 在后台做完了：笑眼，b 接着干的动静不顶掉它
  const done = reduce(s, { type: 'end', taskId: 'a', status: 'done' })
  assert.equal(done.notify, true)
  s = done.state
  s = reduce(s, { type: 'running', count: 1 }).state
  for (const event of [
    { type: 'progress', taskId: 'b', text: '' },
    { type: 'usage', taskId: 'b' },
    { type: 'end', taskId: 'b', status: 'cancelled' },
    { type: 'running', count: 1 },
  ]) s = reduce(s, event).state
  assert.equal(s.mode, 'done')
  assert.equal(s.taskId, 'a')
  // b 也没干成：换成最近这个
  s = reduce(s, { type: 'error', taskId: 'b', message: '坏了' }).state
  assert.equal(s.mode, 'fail')
  assert.equal(s.taskId, 'b')
  // 点开小岛：还有在跑的就是干活中，没有就回待命
  assert.equal(clearHeld({ ...s, running: 1 }).mode, 'work')
  assert.equal(clearHeld({ ...s, running: 0 }).mode, 'idle')
  // 都停了：干活中回待命
  let w = reduce(createState(), { type: 'running', count: 1 }).state
  w = reduce(w, { type: 'running', count: 0 }).state
  assert.equal(w.mode, 'idle')
  assert.equal(w.running, 0)
  // 一个停下了、另一个还在跑：干活中
  let x = reduce(createState(), { type: 'running', count: 2 }).state
  x = reduce(x, { type: 'progress', taskId: 'c', text: '' }).state
  x = reduce(x, { type: 'end', taskId: 'c', status: 'cancelled' }).state
  assert.equal(x.mode, 'work')
})