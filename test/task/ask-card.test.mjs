// 提问卡（ask_user，12-10 照 Grok Bot）和「伙伴建好以后主动打招呼」：
// 工具参数怎么核、卡在对话流里的样子（摆出来、点选项、打字也算答过、一轮只留最后一张）、记进对话记录重开还在、
// 新建伙伴只打一次招呼、用户抢先开口就不打。真的 bot 文件夹、真的对话记录，只有 runTask 是假的。

import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { createRunner } from '../../app/task/run.mjs'
import { createHistory } from '../../app/task/history.mjs'
import { restoreState } from '../../app/task/history-open.mjs'
import { createTask, reduceTask, toTaskView } from '../../app/task/state.mjs'
import { askTools, createBotAsks } from '../../app/task/bot-asks.mjs'
import { GREET_MS } from '../../app/task/greet.mjs'
import { copyMaterials, prepareBot } from '../../app/workspace/index.mjs'
import { botsDir, createBot, ensureBotsHome, getBot, listBots } from '../../app/bots/index.mjs'
import { rulesText } from '../../app/bots/templates.mjs'
import { t } from '../../app/copy/copy.mjs'
import { waitFor } from './wait.mjs'

const delay = (ms) => new Promise((done) => setTimeout(done, ms))
const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8')

const CARD = { question: '你最想让我先负责哪一块？', options: ['写周报和总结', '整理每周数据表', '盯行业新闻'] }

// ───────── 工具参数 ─────────

test('ask_user：参数说明是中文；问题、选项不合格回 isError，说清哪儿不对', async () => {
  const [tool] = askTools()
  assert.equal(tool.name, 'ask_user')
  assert.deepEqual(tool.inputSchema.required, ['question', 'options'])
  assert.equal(tool.inputSchema.properties.options.minItems, 2)
  assert.equal(tool.inputSchema.properties.options.maxItems, 4)
  assert.match(tool.description, /提问卡/)
  const asks = createBotAsks()
  const bad = async (args) => {
    const got = await asks.call('desk', 'ask_user', args)
    assert.equal(got.isError, true, JSON.stringify(args))
    return got.text
  }
  assert.equal(await bad({ options: ['甲', '乙'] }), t('askUser.needQuestion'))
  assert.equal(await bad({ question: '   ', options: ['甲', '乙'] }), t('askUser.needQuestion'))
  assert.equal(await bad({ question: '问'.repeat(61), options: ['甲', '乙'] }), t('askUser.longQuestion', { count: 61 }))
  assert.equal(await bad({ question: '选哪个？', options: ['甲'] }), t('askUser.optionCount', { count: 1 }))
  assert.equal(await bad({ question: '选哪个？', options: ['甲', '乙', '丙', '丁', '戊'] }), t('askUser.optionCount', { count: 5 }))
  assert.equal(await bad({ question: '选哪个？', options: '甲、乙' }), t('askUser.optionCount', { count: 0 }), '不是数组')
  assert.equal(await bad({ question: '选哪个？', options: ['甲', '  '] }), t('askUser.badOption', { index: 2 }))
  assert.equal(await bad({ question: '选哪个？', options: ['甲', 3] }), t('askUser.badOption', { index: 2 }))
  assert.equal(await bad({ question: '选哪个？', options: ['选'.repeat(25), '乙'] }), t('askUser.longOption', { index: 1, text: '选'.repeat(25) }))
  assert.equal(await bad({ question: '选哪个？', options: ['甲', ' 甲 '] }), t('askUser.sameOption', { text: '甲' }))
  assert.equal(asks.takeAsk('desk'), null, '不合格的不记')
  // 刚好 60 个字、24 个字、4 个选项：收下（换行并成空格）
  const ok = await asks.call('desk', 'ask_user', { question: '问'.repeat(60), options: ['选'.repeat(24), '乙\n丙', '丁', '戊'] })
  assert.equal(ok.isError, undefined)
  assert.equal(ok.text, t('askUser.toolDone'))
  assert.deepEqual(asks.takeAsk('desk'), { question: '问'.repeat(60), options: ['选'.repeat(24), '乙 丙', '丁', '戊'] })
})

test('ask_user：一轮只摆一张，再调回 isError 叫它别再说话（12-10 r9）；各伙伴各记各的；取走了就没了；新的一轮清掉', async () => {
  const asks = createBotAsks()
  await asks.call('desk', 'ask_user', CARD)
  const again = await asks.call('desk', 'ask_user', { question: '先问这个？', options: ['甲', '乙'] })
  assert.equal(again.isError, true)
  assert.equal(again.text, t('askUser.once'))
  await asks.call('news', 'ask_user', { question: '看哪方面？', options: ['科技', '财经'] })
  assert.deepEqual(asks.takeAsk('desk'), CARD)
  assert.equal(asks.takeAsk('desk'), null)
  asks.clear('news')
  assert.equal(asks.takeAsk('news'), null)
})

test('规矩里加了提问卡那一条；工具回给模型的话叫它停下、别替用户选、别再列一遍', () => {
  const rules = rulesText()
  assert.match(rules, /## 提问卡/)
  assert.match(rules, /`ask_user`/)
  assert.match(rules, /别硬凑选项/)
  assert.match(rules, /一轮最多一张/)
  assert.match(t('askUser.toolDone'), /不要再说话/)
  assert.match(t('askUser.toolDone'), /别替用户选/)
  assert.match(t('askUser.toolDone'), /别把问题和选项再说一遍/)
  // 卡挂在回答最下面：别叫用户去点「上面」的选项（12-10 升级测试 P2-2）
  assert.match(t('askUser.toolDone'), /别说「点上面/)
  assert.match(t('greet.prompt'), /调完 ask_user 这一轮就结束/)
})

// ───────── 卡在对话流里（纯状态） ─────────

// 一轮里说了一句、摆了一张卡，做完
function asked(card = CARD, runId = 'r1', text = '我是周报，刚来。') {
  let s = reduceTask(createTask(), { type: 'send', text: '你好', runId }).state
  s = reduceTask(s, { type: 'reply', taskId: runId, text }).state
  s = reduceTask(s, { type: 'ask-card', taskId: runId, card }).state
  return reduceTask(s, { type: 'end', taskId: runId, status: 'done' })
}
const askOfView = (view) => view.blocks.filter((one) => one.kind === 'ask')

test('卡摆出来：挂在这一轮回答后面；问题、选项、最下面一行小字；能点；小岛照「等你回话」、通知说卡上的问题', () => {
  const step = asked()
  assert.equal(step.state.phase, 'asking', '摆了提问卡就是在问你')
  assert.equal(step.pet, 'look')
  const view = toTaskView({ ...step.state, foreground: false })
  const blocks = view.blocks.map((one) => one.kind)
  assert.deepEqual(blocks, ['user', 'reply', 'ask'])
  const [card] = askOfView(view)
  assert.equal(card.ask.question, CARD.question)
  assert.deepEqual(card.ask.options.map((one) => [one.text, one.picked]), CARD.options.map((one) => [one, false]))
  assert.equal(card.ask.live, true)
  assert.equal(card.ask.hint, t('askCard.hint'))
  // 干活中：灰着不能点
  const busy = reduceTask(step.state, { type: 'send', text: '再说一句', runId: 'r2' }).state
  assert.equal(askOfView(toTaskView(busy))[0].ask.live, false)
  // 没带问题、选项不对的卡不挂；别的轮次的事件不收
  const plain = reduceTask(createTask(), { type: 'send', text: '你好', runId: 'r1' }).state
  assert.equal(reduceTask(plain, { type: 'ask-card', taskId: 'r1', card: { question: '？', options: ['只有一个'] } }).state, plain)
  assert.equal(reduceTask(plain, { type: 'ask-card', taskId: 'r0', card: CARD }).state, plain)
})

test('叫完 ask_user 又说的话（12-11 r10「等你选好，我就……」）：挂卡时不要，叫之前那句招呼留着；没记下叫的时刻就都留着', () => {
  let s = reduceTask(createTask(), { type: 'send', text: '你好', runId: 'r1' }).state
  s = reduceTask(s, { type: 'reply', taskId: 'r1', text: '你好，我是小周，刚来。' }).state
  s = reduceTask(s, { type: 'asked', taskId: 'r1' }).state
  s = reduceTask(s, { type: 'reply', taskId: 'r1', text: '等你选好，我就按你选的方向开始做。' }).state
  s = reduceTask(s, { type: 'asked', taskId: 'r1' }).state // 又叫一次（被拒）：还是按头一回算
  s = reduceTask(s, { type: 'reply', taskId: 'r1', text: '好的。' }).state
  s = reduceTask(s, { type: 'ask-card', taskId: 'r1', card: CARD }).state
  const done = reduceTask(s, { type: 'end', taskId: 'r1', status: 'done' }).state
  const view = toTaskView({ ...done, foreground: false })
  assert.deepEqual(view.blocks.map((one) => one.kind), ['user', 'reply', 'ask'])
  assert.equal(done.flow.find((one) => one.kind === 'reply').text, '你好，我是小周，刚来。')
  // 别的对话的 asked 不收
  assert.equal(reduceTask(done, { type: 'asked', taskId: 'r0' }).state, done)
  // 没有 asked（旧的事件顺序）：照旧都留着
  assert.deepEqual(toTaskView({ ...asked().state, foreground: false }).blocks.map((one) => one.kind), ['user', 'reply', 'ask'])
})

test('点一个选项：等于用户发了这句话（气泡里就是选项的字），卡变成「已答」：点的那个加深，别的灰着不能点', () => {
  const { state } = asked()
  const next = reduceTask(state, { type: 'send', text: '整理每周数据表', runId: 'r2', pick: 1 }).state
  assert.equal(next.phase, 'working')
  const users = next.flow.filter((one) => one.kind === 'user')
  assert.equal(users[users.length - 1].text, '整理每周数据表')
  const card = next.flow.find((one) => one.kind === 'askcard').card
  assert.equal(card.answered, true)
  assert.equal(card.picked, 1)
  const done = reduceTask(next, { type: 'end', taskId: 'r2', status: 'done' }).state
  const [block] = askOfView(toTaskView(done))
  assert.equal(block.ask.live, false)
  assert.equal(block.ask.answered, true)
  assert.equal(block.ask.hint, '', '答过了就不写「也可以直接打字」')
  assert.deepEqual(block.ask.options.map((one) => one.picked), [false, true, false])
  assert.equal(block.ask.options[1].label, t('askCard.picked', { text: '整理每周数据表' }), '读屏念「已选」')
  // pick 跟字对不上（页面上不会有，防着）：当成打字答的
  const odd = reduceTask(state, { type: 'send', text: '别的', runId: 'r2', pick: 1 }).state
  assert.equal(odd.flow.find((one) => one.kind === 'askcard').card.picked, -1)
})

test('没点、自己在输入框打字发了：卡也算答过了（全部灰着）；干活中插的话也算', () => {
  const { state } = asked()
  const typed = reduceTask(state, { type: 'send', text: '我自己说：帮我写通知', runId: 'r2' }).state
  const card = typed.flow.find((one) => one.kind === 'askcard').card
  assert.deepEqual([card.answered, card.picked], [true, -1])
  const done = reduceTask(typed, { type: 'end', taskId: 'r2', status: 'done' }).state
  const [block] = askOfView(toTaskView(done))
  assert.deepEqual([block.ask.live, block.ask.options.some((one) => one.picked)], [false, false])
  // 来信开的那一轮（不是用户说的）不算答；那一轮里用户插了一句，算答
  const mail = reduceTask(state, { type: 'mail', text: '【来信】', said: '来信', runId: 'm1' }).state
  assert.equal(mail.flow.find((one) => one.kind === 'askcard').card.answered, false)
  const steered = reduceTask(mail, { type: 'steer', id: 's1', text: '先写通知', taskId: 'm1' }).state
  assert.equal(steered.flow.find((one) => one.kind === 'askcard').card.answered, true)
})

test('一轮只留最后一张：同一轮调了几次只挂最后那次（./bot-asks 取的就是最后那次）；又挂了新卡，前面没答的算答过、不能再点', () => {
  const first = asked().state
  let s = reduceTask(first, { type: 'mail', text: '【来信】', said: '来信', runId: 'm1' }).state
  s = reduceTask(s, { type: 'ask-card', taskId: 'm1', card: { question: '换个问法？', options: ['好', '不用'] } }).state
  s = reduceTask(s, { type: 'end', taskId: 'm1', status: 'done' }).state
  const cards = s.flow.filter((one) => one.kind === 'askcard')
  assert.deepEqual(cards.map((one) => [one.card.question, one.card.answered]), [[CARD.question, true], ['换个问法？', false]])
  const blocks = askOfView(toTaskView(s))
  assert.deepEqual(blocks.map((one) => one.ask.live), [false, true], '只有最后一张能点')
})

test('提问卡排在这一轮的成品卡、网页卡后面（问的是下一步，挨着输入框）', () => {
  let s = reduceTask(createTask(), { type: 'send', text: '写周报', runId: 'r1' }).state
  s = reduceTask(s, { type: 'reply', taskId: 'r1', text: '写好了。' }).state
  s = reduceTask(s, { type: 'output', taskId: 'r1', name: '周报.docx', to: 'C:/x/周报.docx' }).state
  s = reduceTask(s, { type: 'ask-card', taskId: 'r1', card: { question: '要不要再出一版短的？', options: ['要', '不用'] } }).state
  s = reduceTask(s, { type: 'end', taskId: 'r1', status: 'done' }).state
  assert.deepEqual(toTaskView(s).blocks.map((one) => one.kind), ['user', 'reply', 'card', 'ask'])
})

test('重开（从对话记录拼回来）：卡挂回原处；最后一张没答的照样能点，答过的标着点了哪个；坏的卡扔掉', () => {
  const record = {
    messages: [{ role: 'it', text: '我是周报，刚来。' }, { role: 'me', text: '写周报和总结' }, { role: 'it', text: '记住了。' }],
    asks: [
      { ...CARD, picked: 0, answered: true, after: 1 },
      { question: '先从哪份开始？', options: ['上周的', '这周的'], picked: -1, answered: false, after: 3 },
      { question: '坏的', options: ['只有一个'], after: 3 },
    ],
  }
  const state = restoreState(record)
  assert.deepEqual(state.flow.map((one) => one.kind), ['reply', 'askcard', 'user', 'reply', 'askcard'])
  const blocks = askOfView(toTaskView(state))
  assert.deepEqual(blocks.map((one) => [one.ask.live, one.ask.options.findIndex((it) => it.picked)]), [[false, 0], [true, -1]])
  // 重开以后点最后那张：照样走 send
  const next = reduceTask(state, { type: 'send', text: '这周的', runId: 'r9', pick: 1 }).state
  assert.equal(next.flow.filter((one) => one.kind === 'askcard')[1].card.picked, 1)
})

// ───────── 真的对话表：记进对话记录、重开还在、新建伙伴打招呼 ─────────

test('对话记录：第一句空着不记；addAsk 挂在现在这句话后面、前面没答的算答过；answerAsks 只标没答的、点的记在最后那张', () => {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-ask-history-'))
  try {
    ensureBotsHome(root)
    const history = createHistory({ tasksDir: join(root, 'tasks'), newsDir: join(root, 'news'), botsDir: botsDir(root) })
    const id = history.start({ workspace: join(root, 'bots', 'desk'), prompt: '', title: '桌伴', kind: 'bot' })
    assert.deepEqual(history.get(id).messages, [], '桌伴替伙伴说的那句不记')
    history.say(id, 'it', '你好，我是桌伴。')
    history.addAsk(id, { question: '先问这个？', options: ['甲', '乙'] })
    history.addAsk(id, CARD)
    history.addAsk(id, { question: '坏的', options: ['只有一个'] })
    let asks = history.get(id).asks
    assert.deepEqual(asks.map((one) => [one.question, one.answered, one.picked, one.after]), [['先问这个？', true, -1, 1], [CARD.question, false, -1, 1]])
    history.answerAsks(id, { picked: 1 })
    history.answerAsks(id, { picked: 0 })
    asks = history.get(id).asks
    assert.deepEqual(asks.map((one) => [one.answered, one.picked]), [[true, -1], [true, 1]], '答过的不再改')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// script(options, botId)：这一轮假模型做什么（叫 ask_user 之类），返回它说的话；不给就回「收到：…」
function world({ model = true, introduce = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-ask-card-'))
  ensureBotsHome(root)
  let current = 'desk'
  const asks = createBotAsks()
  const runs = []
  const box = { script: () => null, slow: 0 }
  const make = () => createRunner({
    root: () => root,
    model: () => (model ? { ok: true, apiKey: 'k', env: {}, patchTexts: [], model: { value: 'deepseek/x', effort: null }, vendor: 'v' } : { ok: false, reason: 'key', code: 'Si101' }),
    history: createHistory({ tasksDir: join(root, 'tasks'), newsDir: join(root, 'news'), botsDir: botsDir(root) }),
    prepareBot: (input) => prepareBot({ ...input, root }),
    clearWorkspace: () => {},
    copyMaterials,
    bots: { list: () => listBots(root), get: (id) => getBot(root, id), current: () => current, setCurrent: (id) => { current = id }, create: (fields) => createBot(root, fields), asks },
    log: () => {},
    introduce,
    runTask: (options) => {
      const botId = basename(dirname(options.workspace))
      runs.push({ ...options, botId })
      const said = box.script(options, botId) ?? `收到：${options.prompt.slice(-6)}`
      options.onEvent({ type: 'reply', taskId: options.taskId, at: 2, text: said })
      return { sessionId: `dsh-${runs.length}`, cancel() {}, done: delay(box.slow).then(() => ({ type: 'end', taskId: options.taskId, at: 9, status: 'done' })) }
    },
  })
  const record = (botId) => JSON.parse(readFileSync(join(root, 'bots', botId, '.sidemate', 'conversation.json'), 'utf8'))
  return { root, asks, runs, box, make, record, current: () => current }
}

async function settle(runner) {
  for (let i = 0; i < 400 && runner.view().phase === 'working'; i += 1) await delay(5)
  await delay(5)
  assert.notEqual(runner.view().phase, 'working')
}

test('桌伴那段对话：模型叫了 ask_user（调两次只挂第一张，第二次被拒），卡记进对话记录、挂在回答后面；重启以后还在、还能点；点了记上点的哪个', async () => {
  const w = world()
  try {
    w.box.script = (options, botId) => {
      if (!options.prompt.includes('分工')) return null
      void w.asks.call(botId, 'ask_user', CARD)
      void w.asks.call(botId, 'ask_user', { question: '先问这个？', options: ['甲', '乙'] })
      return '我先问一句。'
    }
    const runner = w.make()
    runner.act({ type: 'send', text: '帮我定个分工' })
    await settle(runner)
    assert.equal(runner.view().phase, 'asking')
    let cards = askOfView(runner.view())
    assert.equal(cards.length, 1, '一轮只挂一张')
    assert.equal(cards[0].ask.question, CARD.question)
    let saved = w.record('desk')
    assert.equal(saved.asks.length, 1)
    assert.equal(saved.asks[0].after, saved.messages.length, '记在这一轮的回答后面')
    assert.equal(saved.messages.some((one) => one.text.includes(CARD.question)), false, '卡不当成一句对话')
    // 重启：卡还在原处，最后一张没答的照样能点
    const again = w.make()
    cards = askOfView(again.view())
    assert.deepEqual(cards.map((one) => [one.ask.question, one.ask.live]), [[CARD.question, true]])
    again.act({ type: 'send', text: CARD.options[2], pick: 2 })
    await settle(again)
    saved = w.record('desk')
    assert.deepEqual([saved.asks[0].answered, saved.asks[0].picked], [true, 2])
    assert.equal(w.runs[w.runs.length - 1].prompt, CARD.options[2], '给模型的就是选项的字')
    assert.equal(saved.messages.filter((one) => one.role === 'me').pop().text, CARD.options[2], '气泡、记录里就是选项的字')
    // 再重启：显示答了哪个，不能再点
    cards = askOfView(w.make().view())
    assert.deepEqual(cards.map((one) => [one.ask.live, one.ask.options.findIndex((it) => it.picked)]), [[false, 2]])
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('自己打字回答：记录里也算答过（没点哪个）；重启以后全灰', async () => {
  const w = world()
  try {
    w.box.script = (options, botId) => {
      if (options.prompt.includes('分工')) void w.asks.call(botId, 'ask_user', CARD)
      return null
    }
    const runner = w.make()
    runner.act({ type: 'send', text: '帮我定个分工' })
    await settle(runner)
    runner.act({ type: 'send', text: '都不是，帮我写通知' })
    await settle(runner)
    const saved = w.record('desk')
    assert.deepEqual([saved.asks[0].answered, saved.asks[0].picked], [true, -1])
    const [card] = askOfView(w.make().view())
    assert.deepEqual([card.ask.live, card.ask.options.some((one) => one.picked)], [false, false])
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('新建伙伴：切过去以后它先开口——那句话不进气泡、不进对话记录；回答和提问卡照常进；只打这一次', async () => {
  const w = world()
  try {
    w.box.script = (options, botId) => {
      if (!options.prompt.startsWith(t('deskHint'))) return null
      void w.asks.call(botId, 'ask_user', { question: '你最想让我先负责哪一块？', options: ['写周报', '整理周报数据', '定时提醒交周报'] })
      return '你好，我是周报，刚上岗，还没定具体分工，先跟你聊几句。'
    }
    const runner = w.make()
    w.box.slow = 800 // 这一轮慢一点：看得到它在干活
    runner.act({ type: 'new-bot', name: '周报' })
    const id = runner.currentBot()
    assert.notEqual(id, 'desk')
    assert.equal(w.runs.length, 0, '先切过去，隔一小会儿再开口')
    await waitFor('打招呼这一轮起了', () => w.runs.length >= 1)
    assert.equal(runner.view().phase, 'working', '开口这一轮跟普通一轮一样：状态行照常')
    assert.equal(runner.view().top.bots.find((one) => one.id === id).status, 'running', '左边头像照常「思考中」')
    await settle(runner)
    w.box.slow = 0
    assert.equal(w.runs.length, 1)
    assert.equal(w.runs[0].botId, id)
    assert.ok(w.runs[0].prompt.startsWith(t('deskHint')), '桌伴自己带的话标出来')
    assert.match(w.runs[0].prompt, /「周报」/, '用它的名字')
    assert.match(w.runs[0].prompt, /ask_user/)
    const view = runner.view()
    assert.deepEqual(view.blocks.map((one) => one.kind), ['reply', 'ask'], '没有「我说的」气泡')
    assert.equal(view.phase, 'asking')
    assert.equal(askOfView(view)[0].ask.live, true)
    const saved = w.record(id)
    assert.deepEqual(saved.messages.map((one) => one.role), ['it'], '那句隐藏的话不进对话记录')
    assert.equal(JSON.stringify(saved).includes(t('deskHint')), false)
    assert.equal(saved.asks.length, 1)
    // 切走再切回来、重启：都不再打
    runner.act({ type: 'bot', id: 'desk' })
    runner.act({ type: 'bot', id })
    const again = w.make()
    await delay(GREET_MS + 60)
    assert.equal(w.runs.length, 1, '只在新建那一次')
    // 重启以后：卡还在、能点；回答照常一轮
    assert.deepEqual(again.view().blocks.map((one) => one.kind), ['reply', 'ask'])
    again.act({ type: 'send', text: '写周报', pick: 0 })
    await settle(again)
    assert.equal(w.runs.length, 2)
    assert.equal(w.runs[1].prompt, '写周报')
    assert.equal(w.runs[1].sessionId, 'dsh-1', '接着打招呼那个会话说（模型记得它问过什么）')
    assert.deepEqual(w.record(id).asks.map((one) => one.picked), [0])
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('打招呼这一轮能插话：插的话照常是我说的气泡、记进对话记录，这一轮完了接着发给它', async () => {
  const w = world()
  try {
    w.box.slow = 800
    const runner = w.make()
    runner.act({ type: 'new-bot', name: '周报' })
    const id = runner.currentBot()
    await waitFor('打招呼这一轮起了', () => w.runs.length >= 1)
    assert.equal(runner.view().phase, 'working')
    runner.act({ type: 'steer', text: '我想先写本周周报' })
    await delay(20)
    assert.deepEqual(runner.view().blocks.filter((one) => one.kind === 'steer').map((one) => one.text), ['我想先写本周周报'])
    w.box.slow = 0
    for (let i = 0; i < 400 && w.runs.length < 2; i += 1) await delay(5)
    await settle(runner)
    assert.match(w.runs[1].prompt, /我想先写本周周报/, '插不进这一步的排着，这一轮完了接着发')
    const saved = w.record(id)
    assert.deepEqual(saved.messages.filter((one) => one.role === 'me').map((one) => one.text), ['我想先写本周周报'])
    assert.equal(JSON.stringify(saved).includes(t('deskHint')), false)
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('新建伙伴以后用户抢先开口了：不打招呼，直接回他', async () => {
  const w = world()
  try {
    const runner = w.make()
    runner.act({ type: 'new-bot', name: '纪要' })
    runner.act({ type: 'send', text: '帮我整理会议纪要' })
    await waitFor('用户这一轮起了', () => w.runs.length >= 1)
    await settle(runner)
    assert.equal(w.runs.length, 1)
    assert.equal(w.runs[0].prompt, '帮我整理会议纪要')
    assert.deepEqual(runner.view().blocks.map((one) => one.kind), ['user', 'reply'])
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('新建伙伴时模型没配好：不打招呼（不出报错横幅），空对话照常摆着', async () => {
  const w = world({ model: false })
  try {
    const runner = w.make()
    runner.act({ type: 'new-bot', name: '纪要' })
    await delay(GREET_MS + 60)
    assert.equal(w.runs.length, 0)
    assert.equal(runner.view().phase, 'empty')
    assert.equal(runner.view().banner, null)
    assert.ok(runner.view().starter, '空对话的开头提示还在')
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('打招呼那一轮出错了点「重来」：那句照样不进气泡', () => {
  let s = reduceTask(createTask(), { type: 'send', text: '（桌伴提示）打个招呼', runId: 'g1', hidden: true, utterance: '周报' }).state
  assert.deepEqual(s.flow, [])
  s = reduceTask(s, { type: 'end', taskId: 'g1', status: 'error' }).state
  s = reduceTask(s, { type: 'retry', runId: 'g2' }).state
  assert.equal(s.phase, 'working')
  assert.equal(s.flow.some((one) => one.kind === 'user'), false)
  // 用户自己说了一句以后再「重来」：照常摆用户那句
  s = reduceTask(s, { type: 'end', taskId: 'g2', status: 'done' }).state
  s = reduceTask(s, { type: 'send', text: '写周报', runId: 'g3' }).state
  s = reduceTask(s, { type: 'end', taskId: 'g3', status: 'error' }).state
  s = reduceTask(s, { type: 'retry', runId: 'g4' }).state
  assert.equal(s.flow.filter((one) => one.kind === 'user').pop().text, '写周报')
})

// ───────── 页面 ─────────

test('页面：卡是新的那个文件画的；点选项走 send（带上是第几个）；键盘、读屏；样子照对话区的按钮，点的地方不矮于 28', () => {
  const page = read('../../app/task/task.js')
  const card = read('../../app/task/ask-card.js')
  const css = read('../../app/task/task.css')
  assert.match(page, /import \{ askCardEl \} from '\.\/ask-card\.js'/)
  assert.match(page, /if \(block\.kind === 'ask'\) return askCardEl\(block, act\)/)
  assert.match(card, /act\(\{ type: 'send', text: one\.text, pick: index \}\)/)
  assert.match(card, /node\('button'/, '原生按钮：Tab 能到、回车空格能选')
  assert.match(card, /setAttribute\('role', 'group'\)/)
  assert.match(card, /aria-labelledby/)
  assert.match(card, /aria-pressed/)
  assert.match(card, /btn\.disabled = ask\.live !== true/)
  assert.match(card, /node\('div', 'btns'\)/, '跟对话区的按钮同一个样子')
  assert.match(css, /\.askcard \.aq \{[^}]*font-size: 14px;[^}]*color: var\(--ink\)/)
  assert.match(css, /\.askcard \.btns \{[^}]*flex-wrap: wrap/)
  assert.match(css, /\.askcard \.btns button \{[^}]*min-height: 28px/)
  assert.match(css, /\.askcard \.btns button\.picked \{/)
  assert.match(css, /\.askcard \.ahint \{[^}]*font-size: 12px/)
})

// 桌伴、新闻（12-11）：空对话不再只摆一排例子，第一次给用户看到时它先开口自我介绍，例子变成提问卡上的选项
test('桌伴第一次打开（任务窗到前台、对话还空着）：先开口自我介绍，选项是空对话那三个例子；有了对话、再开一次都不再打', async () => {
  const w = world({ introduce: true })
  try {
    const { examplesOf, greetPrompt } = { ...(await import('../../app/task/view.mjs')), ...(await import('../../app/task/greet.mjs')) }
    const desk = examplesOf({ id: 'desk' })
    const prompt = greetPrompt({ id: 'desk' }, '桌伴')
    for (const one of desk) assert.ok(prompt.includes(`「${one}」`), `选项里要有「${one}」`)
    assert.match(prompt, /想先试试哪件/)
    const news = greetPrompt({ id: 'news' }, '新闻')
    for (const one of examplesOf({ id: 'news' })) assert.ok(news.includes(`「${one}」`))
    assert.match(news, /「新闻」/)
    assert.match(greetPrompt({ id: 'b1' }, '周报'), /负责哪一块/, '自己建的照旧问分工')
    w.box.script = (options, botId) => {
      if (!options.prompt.startsWith(t('deskHint'))) return null
      void w.asks.call(botId, 'ask_user', { question: '想先试试哪件？', options: desk })
      return '你好，我是桌伴。'
    }
    const runner = w.make()
    runner.feed({ type: 'window', foreground: true })
    await waitFor('桌伴开口这一轮起了', () => w.runs.length >= 1)
    await settle(runner)
    assert.equal(w.runs.length, 1)
    assert.equal(w.runs[0].botId, 'desk')
    assert.ok(w.runs[0].prompt.includes(t('greet.desk', { options: '' }).slice(0, 12)), '用桌伴那段')
    assert.deepEqual(runner.view().blocks.map((one) => one.kind), ['reply', 'ask'])
    assert.equal(runner.view().starter, null, '开过口就不再摆例子')
    // 窗再到前台一次、重启再开：都不打
    runner.feed({ type: 'window', foreground: false })
    runner.feed({ type: 'window', foreground: true })
    const again = w.make()
    again.feed({ type: 'window', foreground: true })
    await delay(GREET_MS + 60)
    assert.equal(w.runs.length, 1)
    // 点一个选项：就是用户说的那句
    again.act({ type: 'send', text: desk[1], pick: 1 })
    await settle(again)
    assert.equal(w.runs[1].prompt, desk[1])
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('新闻第一次点开：先开口自我介绍；任务窗没在前台、没打开 introduce（测试里的 runner）都不打', async () => {
  const off = world()
  try {
    const runner = off.make()
    runner.feed({ type: 'window', foreground: true })
    runner.act({ type: 'bot', id: 'news' })
    await delay(GREET_MS + 60)
    assert.equal(off.runs.length, 0, '没开 introduce 不打')
  } finally {
    rmSync(off.root, { recursive: true, force: true })
  }
  const w = world({ introduce: true })
  try {
    const runner = w.make()
    runner.act({ type: 'bot', id: 'news' })
    await delay(GREET_MS + 60)
    assert.equal(w.runs.length, 0, '窗没在前台：不打')
    runner.feed({ type: 'window', foreground: true })
    await waitFor('新闻开口这一轮起了', () => w.runs.length >= 1)
    await settle(runner)
    assert.deepEqual(w.runs.map((one) => one.botId), ['news'])
    assert.match(w.runs[0].prompt, /你想让我先盯什么/)
    // 切回桌伴：它也还空着，这时候才轮到它
    runner.act({ type: 'bot', id: 'desk' })
    await waitFor('桌伴也开口了', () => w.runs.length >= 2)
    await settle(runner)
    assert.deepEqual(w.runs.map((one) => one.botId), ['news', 'desk'])
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})
