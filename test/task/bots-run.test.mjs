// 0.5 起一个 bot 一段对话：任务窗的对话表里每个 bot 一条固定的会话。
// 真的 bot 文件夹、真的对话记录、真的 prepareBot，只有 runTask 是假的。

import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRunner, unfinished } from '../../app/task/run.mjs'
import { createHistory } from '../../app/task/history.mjs'
import { copyMaterials, prepareBot } from '../../app/workspace/index.mjs'
import { botsDir, canRemoveBot, createBot, ensureBotsHome, getBot, listBots, removeBot, updateBot } from '../../app/bots/index.mjs'
import { createBotAsks } from '../../app/task/bot-asks.mjs'
import { routineLetter } from '../../app/routines/routine.mjs'
import { addGrant } from '../../app/task/grants.mjs'
import { has, t } from '../../app/copy/copy.mjs'
import { bindCounts } from '../../app/usage/counts.mjs'
import { createState, reduce } from '../../app/pet/state.mjs'

const delay = (ms) => new Promise((done) => setTimeout(done, ms))

// fail(options)：这一轮让 dsh 报出错收场（测头像的「出错」样子）
function world({ used = 0, fail = () => false, reply } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-bots-run-'))
  ensureBotsHome(root)
  let current = 'desk'
  const seen = { runs: [], clear: [], views: [], log: [], created: [], pet: [] }
  const make = () => createRunner({
    root: () => root,
    model: () => ({ ok: true, apiKey: 'k', env: {}, patchTexts: [], model: { value: 'deepseek/x', effort: null }, vendor: 'v', limits: { maxOutput: 256_000, headroom: 65_536 } }),
    history: createHistory({ tasksDir: join(root, 'tasks'), newsDir: join(root, 'news'), botsDir: botsDir(root) }),
    prepareTask: () => { throw new Error('bot 不该建任务文件夹') },
    prepareBot: (input) => prepareBot({ ...input, root }),
    clearWorkspace: (dir) => seen.clear.push(dir),
    copyMaterials,
    bots: { list: () => listBots(root), get: (id) => getBot(root, id), current: () => current, setCurrent: (id) => { current = id }, create: (fields) => { seen.created.push(fields); return createBot(root, fields) }, removable: (id) => canRemoveBot(id), remove: (id) => removeBot(root, id) },
    log: (event, data) => seen.log.push([event, data]),
    onView: (view) => seen.views.push(view),
    onPet: (event) => seen.pet.push(event),
    runTask: (options) => {
      seen.runs.push(options)
      // 报一次上下文用量（窗口 100 万；used 由测试给）：压缩前提醒看这个
      if (used) options.onEvent({ type: 'context', taskId: options.taskId, used, size: 1_000_000 })
      const flush = String(options.taskId).endsWith('-flush')
      options.onEvent({ type: 'reply', taskId: options.taskId, at: 2, text: flush ? 'NO_REPLY' : (reply ?? `收到：${options.prompt.slice(-8)}`) })
      return { sessionId: `dsh-${seen.runs.length}`, cancel() {}, done: Promise.resolve({ type: 'end', taskId: options.taskId, at: 9, status: fail(options) ? 'error' : 'done' }) }
    },
  })
  return { root, seen, make, current: () => current }
}

async function settle(runner) {
  for (let i = 0; i < 400 && runner.view().phase === 'working'; i += 1) await delay(5)
  for (let i = 0; i < 400 && runner.view().phase !== 'done'; i += 1) await delay(5)
  assert.equal(runner.view().phase, 'done')
}

test('一开窗就是桌伴那段对话：胶囊写桌伴、没有「清空对话」、列表里桌伴和新闻', () => {
  const w = world()
  try {
    const runner = w.make()
    const view = runner.view()
    assert.equal(view.top.path.text, '桌伴')
    assert.equal(view.top.newTask, t('top.newTask'), '伙伴的对话页面上不露这个钮（12-08 起不清空）')
    assert.deepEqual(view.top.bots.map((one) => [one.id, one.current]), [['desk', true], ['news', false]])
    assert.equal(runner.currentBot(), 'desk')
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('在 bot 的「资料」里干：不建任务文件夹；对话记在它文件夹根上；重开窗接着同一个会话说', async () => {
  const w = world()
  try {
    const runner = w.make()
    runner.act({ type: 'send', text: '帮我写个通知' })
    await settle(runner)
    const desk = join(w.root, 'bots', 'desk')
    assert.equal(w.seen.runs[0].workspace, join(desk, 'files'), 'dsh 在「资料」里干，不跟规矩、记忆放一起')
    assert.ok(existsSync(join(desk, '.sidemate', 'conversation.json')), '对话记录在 bot 文件夹根上（它自己的）')
    assert.ok(!existsSync(join(desk, 'files', '.sidemate', 'conversation.json')))
    const record = JSON.parse(readFileSync(join(desk, '.sidemate', 'conversation.json'), 'utf8'))
    assert.equal(record.kind, 'bot')
    assert.equal(record.title, '桌伴')
    assert.equal(record.sessionId, 'dsh-1')
    // 桌伴重开（新的 runner）：从记录接上，接着同一个 dsh 会话
    const again = w.make()
    assert.ok(again.view().blocks.some((one) => one.kind === 'user'), '以前的话还在')
    again.act({ type: 'send', text: '再短一点' })
    await settle(again)
    assert.equal(w.seen.runs[1].sessionId, 'dsh-1')
    assert.equal(w.seen.runs[1].workspace, join(desk, 'files'), '接上以后照旧在「资料」里干')
    assert.deepEqual(w.seen.clear, [], 'bot 的文件夹不清')
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('老结构下聊过的（记录里的工作区是 bot 文件夹本身）：话照旧在，接着聊换一个新的 dsh 会话（dsh 不许一个会话换目录）', async () => {
  const w = world()
  try {
    const desk = join(w.root, 'bots', 'desk')
    mkdirSync(join(desk, '.sidemate'), { recursive: true })
    const old = {
      version: 1, id: desk, title: '桌伴', folder: desk, kind: 'bot', startedAt: 1, updatedAt: 2, sessionId: 'dsh-old',
      resume: { place: { kind: 'files', dir: desk }, files: [], workspace: desk, copied: [] },
      messages: [{ role: 'me', text: '老的一句', at: 1 }, { role: 'it', text: '好', at: 2 }], files: [],
    }
    writeFileSync(join(desk, '.sidemate', 'conversation.json'), JSON.stringify(old))
    const runner = w.make()
    assert.ok(runner.view().blocks.some((one) => one.text === '老的一句'), '以前的话还在')
    runner.act({ type: 'send', text: '接着说' })
    await settle(runner)
    assert.equal(w.seen.runs[0].sessionId, undefined, '换一个新会话，不接老的 dsh-old')
    assert.equal(w.seen.runs[0].workspace, join(desk, 'files'))
    // 新会话记回同一条记录：再接着说就接这个新的
    runner.act({ type: 'send', text: '再说一句' })
    await settle(runner)
    assert.equal(w.seen.runs[1].sessionId, 'dsh-1')
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('记录里记的工作目录已经不在了（改过名的老文件夹）：照样接上，在 files 里开一个新会话，不报「任务文件夹不存在」', async () => {
  const w = world()
  try {
    const desk = join(w.root, 'bots', 'desk')
    const gone = join(desk, '资料') // 用过一小段的中文名，已经改成 files 了
    mkdirSync(join(desk, '.sidemate'), { recursive: true })
    const old = {
      version: 1, id: desk, title: '桌伴', folder: desk, kind: 'bot', startedAt: 1, updatedAt: 2, sessionId: 'dsh-gone',
      resume: { place: { kind: 'files', dir: gone }, files: [], workspace: gone, copied: [{ from: 'C:\\a.docx', to: join(gone, 'received', 'a.docx') }] },
      messages: [{ role: 'me', text: '前面说的', at: 1 }, { role: 'it', text: '嗯', at: 2 }], files: [],
    }
    writeFileSync(join(desk, '.sidemate', 'conversation.json'), JSON.stringify(old))
    const runner = w.make()
    assert.ok(runner.view().blocks.some((one) => one.text === '前面说的'))
    runner.act({ type: 'send', text: '接着来' })
    await settle(runner)
    assert.equal(w.seen.runs.length, 1, '真的发出去了（没停在「任务文件夹不存在」）')
    assert.equal(w.seen.runs[0].workspace, join(desk, 'files'))
    assert.equal(w.seen.runs[0].sessionId, undefined)
    assert.equal(runner.view().banner, null)
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('切到新闻：桌伴那段留着；切回来原样；记住现在看哪个', async () => {
  const w = world()
  try {
    const runner = w.make()
    runner.act({ type: 'send', text: '桌伴这边一句' })
    await settle(runner)
    runner.act({ type: 'bot', id: 'news' })
    assert.equal(w.current(), 'news')
    assert.equal(runner.view().top.path.text, '新闻')
    assert.equal(runner.view().blocks.length, 0, '新闻那段是空的')
    runner.act({ type: 'send', text: '每天八点看 AI 新闻' })
    await settle(runner)
    assert.equal(w.seen.runs[1].workspace, join(w.root, 'bots', 'news', 'files'))
    runner.act({ type: 'bot', id: 'desk' })
    assert.ok(runner.view().blocks.some((one) => one.kind === 'user'))
    runner.act({ type: 'bot', id: 'nobody' })
    assert.equal(runner.currentBot(), 'desk', '不认识的 bot 不换')
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('botUnread：新闻 bot 的那段对话在后台做完了、还没切过去看才算；切过去看就没了（小岛红点照它）', async () => {
  const w = world()
  try {
    const runner = w.make()
    runner.feed({ type: 'window', foreground: true }) // 用户开着任务窗在说
    runner.act({ type: 'send', text: '桌伴这边一句' })
    await settle(runner)
    // 新闻 bot 还没有对话：不算
    assert.equal(runner.botUnread('news'), false)
    // 例行做完送进来一封信（后台跑完，用户还在桌伴这段）
    await runner.deliverTo('news', '【例行】每天 08:00 · 看 AI 新闻\n今天有三条', { said: '今天有三条', from: '例行' })
    assert.equal(runner.botUnread('news'), true)
    // 正看着的那段不算
    assert.equal(runner.botUnread('desk'), false)
    // 切到新闻 bot 去看：不算了
    runner.act({ type: 'bot', id: 'news' })
    assert.equal(runner.botUnread('news'), false)
    // 又切回桌伴：看过了就是看过了，只是切走不算新消息（以前这里会一直亮着：顶栏小绿点、小岛红点都挂住）
    runner.act({ type: 'bot', id: 'desk' })
    assert.equal(runner.botUnread('news'), false)
    assert.equal(runner.view().top.bots.find((one) => one.id === 'news').status, '', '顶栏下拉里新闻那行也没点')
    // 再来一封：又亮
    await runner.deliverTo('news', '【例行】每天 08:00 · 看 AI 新闻\n明天的', { said: '明天的', from: '例行' })
    assert.equal(runner.botUnread('news'), true)
    assert.equal(runner.view().top.bots.find((one) => one.id === 'news').status, 'unread')
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('botUnread：看完新闻就关窗，第二天早报送进来也亮；窗回到前台就算看过', async () => {
  const w = world()
  try {
    const runner = w.make()
    runner.act({ type: 'bot', id: 'news' })
    runner.feed({ type: 'window', foreground: true })
    runner.feed({ type: 'window', foreground: false }) // 关窗 / 去用别的程序
    await runner.deliverTo('news', '【例行】每天 08:00 · 看 AI 新闻\n今天有三条', { said: '今天有三条', from: '例行' })
    assert.equal(runner.currentBot(), 'news', '还是新闻那段在眼前')
    assert.equal(runner.botUnread('news'), true, '可没人看着：算新消息')
    runner.feed({ type: 'window', foreground: true })
    assert.equal(runner.botUnread('news'), false, '窗回到前台：看过了')
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('伙伴的对话不清空（12-08 起「清空对话」去掉了）：就算来了 new 也不动，记录和会话都接着', async () => {
  const w = world()
  try {
    const runner = w.make()
    runner.act({ type: 'send', text: '第一段' })
    await settle(runner)
    const desk = join(w.root, 'bots', 'desk')
    const before = runner.view().blocks.length
    runner.act({ type: 'new' })
    assert.equal(runner.view().blocks.length, before, '对话还在')
    assert.ok(!existsSync(join(desk, '.sidemate', 'archive')), '没有挪进归档')
    runner.act({ type: 'send', text: '第二段' })
    await settle(runner)
    assert.equal(w.seen.runs[1].sessionId, w.seen.runs[0].sessionId ?? w.seen.runs[1].sessionId, '接着同一段会话')
    assert.deepEqual(w.seen.clear, [])
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('新建 bot（12-10 现成伙伴去掉了）：只认名字，建好就切过去；视图里没有 presets；带 preset 不建、也不往下传', () => {
  const w = world()
  try {
    const runner = w.make()
    assert.equal('presets' in runner.view().top, false, '视图里不再有现成伙伴')
    runner.act({ type: 'new-bot', preset: 'gongwen' })
    assert.equal(runner.currentBot(), 'desk', '只给 preset：不建')
    runner.act({ type: 'new-bot', name: '  周报  ', preset: 'gongwen' })
    assert.equal(runner.view().top.path.text, '周报')
    assert.deepEqual(w.seen.created, [{ name: '周报' }], '交给 create 的只有名字')
    assert.deepEqual(runner.view().top.bots.map((one) => one.name), ['桌伴', '新闻', '周报'])
    assert.equal('presets' in runner.view().top, false)
    runner.act({ type: 'new-bot', name: '   ' })
    assert.equal(runner.view().top.bots.length, 3, '空名字不建')
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('删伙伴（12-09 u4 P1-4）：桌伴没这一行；在干活不让删；id 对不上不删；删完回桌伴、列表里没它，文件还在', async () => {
  const w = world()
  try {
    const runner = w.make()
    runner.act({ type: 'side', open: true })
    assert.equal(runner.view().side.remove, null, '桌伴：齿轮里没有「删除这个伙伴」')
    runner.act({ type: 'new-bot', name: '周报' })
    const id = runner.currentBot()
    assert.deepEqual(runner.view().side.remove, { busy: false })
    assert.match(runner.view().side.labels.removeAsk, /「周报」/)
    // 在干活：灰着，硬点了也不删
    runner.act({ type: 'send', text: '写本周周报' })
    assert.deepEqual(runner.view().side.remove, { busy: true })
    runner.act({ type: 'bot-delete', id })
    assert.equal(runner.currentBot(), id, '在干活不删')
    await settle(runner)
    runner.act({ type: 'bot-delete', id: 'news' })
    assert.equal(runner.view().top.bots.length, 3, 'id 跟看着的对不上：不删')
    runner.act({ type: 'bot-delete', id })
    assert.equal(runner.currentBot(), 'desk', '删完回桌伴')
    assert.equal(w.current(), 'desk')
    assert.deepEqual(runner.view().top.bots.map((one) => one.name), ['桌伴', '新闻'])
    assert.ok(existsSync(join(w.root, 'bots', id, 'files')), '它的文件夹还在')
    runner.act({ type: 'bot', id })
    assert.equal(runner.currentBot(), 'desk', '删了的切不过去')
    runner.act({ type: 'bot-delete', id: 'desk' })
    assert.equal(runner.currentBot(), 'desk')
    assert.equal(runner.view().top.bots.length, 2, '桌伴删不掉')
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('后台没做完的几种都算「出错」（12-10 回归 r2 P1-2，头像挂红点）：出错、停在半路、程序中途断了；用户自己停下、做完了不算', () => {
  assert.equal(unfinished({ phase: 'error', flow: [] }), true)
  assert.equal(unfinished({ phase: 'paused', flow: [] }), true, '忙、服务出错、一直没回：停在半路')
  assert.equal(unfinished({ phase: 'stopped', flow: [{ kind: 'note', text: t('St608') }] }), true, '干活的程序中途断了')
  assert.equal(unfinished({ phase: 'stopped', flow: [{ kind: 'note', text: '停下了' }] }), false, '用户自己点的停下')
  assert.equal(unfinished({ phase: 'done', flow: [] }), false)
  assert.equal(unfinished(null), false)
})

test('后台出错了（12-09 u3 P1-1）：左边那个头像是「出错」，不是「有新消息」；头像旁边不再冒「没做成」（12-15 审，say 为空）；切过去看了就好', async () => {
  const w = world({ fail: (options) => options.workspace.includes(join('bots', 'news')) })
  try {
    const runner = w.make()
    runner.feed({ type: 'window', foreground: true })
    const answer = await runner.deliverTo('news', '【来自 bot「桌伴」(from=desk) 的信 #m1 · 第 1 轮】\n看一眼新闻', { from: '桌伴', said: '看一眼新闻' })
    assert.ok(answer.error, '那一轮出错了')
    const news = runner.view().top.bots.find((one) => one.id === 'news')
    assert.equal(news.status, 'error')
    assert.equal(news.say, '')
    assert.equal(has('top.botError'), false, '「没做成」那句字删了')
    runner.act({ type: 'bot', id: 'news' })
    runner.act({ type: 'bot', id: 'desk' })
    assert.equal(runner.view().top.bots.find((one) => one.id === 'news').status, '', '看过了就回原样')
    // 做成了的照旧是「有新消息」
    const ok = world()
    try {
      const other = ok.make()
      await other.deliverTo('news', '【来自 bot「桌伴」(from=desk) 的信 #m2 · 第 1 轮】\n再看一眼', { from: '桌伴', said: '再看一眼' })
      assert.equal(other.view().top.bots.find((one) => one.id === 'news').status, 'unread')
    } finally {
      rmSync(ok.root, { recursive: true, force: true })
    }
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('后台伙伴挂着权限卡（12-10 回归 r4 P1-2）：左边那排马上重画，它的头像冒「等你确认」；点完回到干活中', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-bots-perm-'))
  ensureBotsHome(root)
  let current = 'desk'
  let onEvent = null
  let finish = null
  const views = []
  try {
    const runner = createRunner({
      root: () => root,
      model: () => ({ ok: true, apiKey: 'k', env: {}, patchTexts: [], model: { value: 'deepseek/x', effort: null }, vendor: 'v', limits: { maxOutput: 256_000, headroom: 65_536 } }),
      history: createHistory({ tasksDir: join(root, 'tasks'), newsDir: join(root, 'news'), botsDir: botsDir(root) }),
      prepareTask: () => { throw new Error('bot 不该建任务文件夹') },
      prepareBot: (input) => prepareBot({ ...input, root }),
      clearWorkspace: () => {},
      copyMaterials,
      bots: { list: () => listBots(root), get: (id) => getBot(root, id), current: () => current, setCurrent: (id) => { current = id }, create: (fields) => createBot(root, fields), removable: (id) => canRemoveBot(id), remove: (id) => removeBot(root, id) },
      log: () => {},
      onView: (view) => views.push(view),
      runTask: (options) => {
        onEvent = options.onEvent
        return { sessionId: 'dsh-1', cancel() {}, answerPermission: async () => ({ ok: true }), done: new Promise((done) => { finish = () => done({ type: 'end', taskId: options.taskId, at: 9, status: 'done' }) }) }
      },
    })
    void runner.deliverTo('news', '【来自 bot「桌伴」(from=desk) 的信 #m1 · 第 1 轮】\n整理一期', { from: '桌伴', said: '整理一期' })
    for (let i = 0; i < 400 && !onEvent; i += 1) await delay(5)
    assert.ok(onEvent, '新闻那一轮起了')
    const before = views.length
    onEvent({ type: 'permission', id: 'p1', tool: 'shell', target: 'copy 早报.md', justification: '放一份' })
    assert.ok(views.length > before, '后台挂了权限卡，左边那排没重画')
    const news = () => runner.view().top.bots.find((one) => one.id === 'news')
    assert.equal(news().status, 'running')
    assert.equal(news().say, t('perm.wait'))
    runner.act({ type: 'permission', id: 'p1', decision: 'once' })
    await delay(10)
    assert.notEqual(news().say, t('perm.wait'))
    finish()
    for (let i = 0; i < 400 && runner.view().top.bots.find((one) => one.id === 'news').status === 'running'; i += 1) await delay(5)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// 一步步喂 dsh 事件的桌伴对话：真的伙伴文件夹、对话记录；回话、权限申请、收场都由测试来报。
// 同一个 root 再建一个就是桌伴重启（从对话记录接上）
const MODEL = { ok: true, apiKey: 'k', env: {}, patchTexts: [], model: { value: 'deepseek/x', effort: null }, vendor: 'v', limits: { maxOutput: 256_000, headroom: 65_536 } }
function live(root, more = {}) {
  const seen = { runs: [], answers: [], steered: [] }
  const runner = createRunner({
    root: () => root,
    model: () => MODEL,
    history: createHistory({ tasksDir: join(root, 'tasks'), newsDir: join(root, 'news'), botsDir: botsDir(root) }),
    prepareTask: () => { throw new Error('bot 不该建任务文件夹') },
    prepareBot: (input) => prepareBot({ ...input, root }),
    clearWorkspace: () => {},
    copyMaterials,
    bots: { list: () => listBots(root), get: (id) => getBot(root, id), current: () => 'desk', setCurrent: () => {} },
    log: () => {},
    runTask: (options) => {
      let finish = null
      const run = { say: (event) => options.onEvent({ taskId: options.taskId, ...event }), finish: (status = 'done') => finish({ type: 'end', taskId: options.taskId, at: 9, status }) }
      seen.runs.push(run)
      return {
        sessionId: 'dsh-1',
        cancel: () => run.finish('cancelled'),
        steer: async (text) => { seen.steered.push(text); return { ok: true, mode: 'steer' } },
        answerPermission: async (id, decision) => { seen.answers.push([id, decision]); return { ok: true } },
        done: new Promise((done) => { finish = done }),
      }
    },
    ...more,
  })
  return { runner, seen }
}
const deskRecord = (root) => JSON.parse(readFileSync(join(root, 'bots', 'desk', '.sidemate', 'conversation.json'), 'utf8'))
const talk = (runner) => runner.view().blocks.filter((one) => ['user', 'steer', 'reply', 'note'].includes(one.kind)).map((one) => [one.kind, one.text, one.quiet === true])

test('插话落在半句上（12-10 回归 r5 P2-6）：原来那个气泡说完那一句才记、再记插话，下一句起记在插话后面；重开以后顺序和字跟屏上一样', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-bots-steer-'))
  ensureBotsHome(root)
  try {
    const { runner, seen } = live(root)
    runner.act({ type: 'send', text: '用 600 字讲讲怎么写好会议纪要' })
    for (let i = 0; i < 400 && !seen.runs.length; i += 1) await delay(5)
    const run = seen.runs[0]
    run.say({ type: 'reply', text: '会议纪要先写清楚会上汇报的情况' })
    runner.act({ type: 'steer', text: '顺便说一下标题怎么写' })
    const said = () => deskRecord(root).messages.map((one) => [one.role, one.text])
    assert.deepEqual(said(), [['me', '用 600 字讲讲怎么写好会议纪要']], '原来那个气泡还在说那一句：插话先不记')
    run.say({ type: 'reply', text: '会议纪要先写清楚会上汇报的情况、背景，可以简要概述一两段。标题' })
    assert.deepEqual(said().slice(1), [['it', '会议纪要先写清楚会上汇报的情况、背景，可以简要概述一两段。'], ['me', '顺便说一下标题怎么写']], '那一句说完了：先记它，再记插话')
    run.say({ type: 'reply', text: '会议纪要先写清楚会上汇报的情况、背景，可以简要概述一两段。标题一般写「会议名称 + 纪要」。' })
    run.finish()
    await settle(runner)
    const shown = talk(runner)
    assert.deepEqual(shown.map(([kind, text]) => [kind, text]), [
      ['user', '用 600 字讲讲怎么写好会议纪要'],
      ['reply', '会议纪要先写清楚会上汇报的情况、背景，可以简要概述一两段。'],
      ['steer', '顺便说一下标题怎么写'],
      ['reply', '标题一般写「会议名称 + 纪要」。'],
    ])
    assert.deepEqual(said().slice(3), [['it', '标题一般写「会议名称 + 纪要」。']])
    // 桌伴重启：插的话重开以后画成「我说的」，先后、字都跟屏上一样
    assert.deepEqual(talk(live(root).runner).map(([kind, text]) => [kind, text]), shown.map(([kind, text]) => [kind === 'steer' ? 'user' : kind, text]))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('停下那一行记进对话记录（12-10 r5 P3-6、r6 P3-2）：重开以后在原来的位置、只带「重试」；放行过的、桌伴拦下的都不出淡字（拦下的插一句告诉模型）；排队中这种过程提示不记', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-bots-notes-'))
  ensureBotsHome(root)
  addGrant(join(root, 'bots', 'desk'), { act: 'change', folder: 'D:\\outbox' })
  try {
    // 那把密钥前面有人在用：这一轮先出一行「排队中」（过程提示）
    const keyQueue = { acquire: async (_entry, { onQueued }) => { onQueued(); return () => {} } }
    const { runner, seen } = live(root, { keyQueue, model: () => ({ ...MODEL, entry: 'k1' }) })
    runner.act({ type: 'send', text: '把周报拷到 outbox' })
    for (let i = 0; i < 400 && !seen.runs.length; i += 1) await delay(5)
    seen.runs[0].say({ type: 'reply', text: '我先拷过去。' })
    seen.runs[0].say({ type: 'progress', text: 'tool copy' })
    seen.runs[0].say({ type: 'permission', id: 'p1', tool: 'write', target: 'D:\\outbox\\周报.md', outside: true })
    seen.runs[0].say({ type: 'permission', id: 'p2', tool: 'write', target: '..\\..\\news\\files\\hello.txt', outside: true })
    // 拦下的那一条：回了拒绝再插一句（这一轮还在跑的时候）
    for (let i = 0; i < 400 && !seen.steered.length; i += 1) await delay(5)
    seen.runs[0].say({ type: 'reply', text: '拷好了。' })
    seen.runs[0].finish()
    await settle(runner)
    // 第二轮做到一半让它停下
    runner.act({ type: 'send', text: '再写一份' })
    for (let i = 0; i < 400 && seen.runs.length < 2; i += 1) await delay(5)
    seen.runs[1].say({ type: 'reply', text: '正在写' })
    runner.act({ type: 'stop' })
    for (let i = 0; i < 400 && runner.view().phase !== 'stopped'; i += 1) await delay(5)
    const before = talk(runner)
    assert.equal(before.filter(([kind, text]) => kind === 'note' && text === t('St410')).length, 2, '当场有「排队中」')
    // 桌伴重启：淡字、停下那一行都在原处；「排队中」不在
    const again = live(root).runner
    assert.deepEqual(talk(again), before.filter(([kind, text]) => !(kind === 'note' && text === t('St410'))))
    // 放行过的那一次悄悄放行、桌伴拦下的（别的伙伴的文件夹）也不出淡字（12-15 审，perm.guarded / guardedBot 删了）：只剩停下那一行
    assert.deepEqual(talk(again).filter(([kind]) => kind === 'note'), [
      ['note', t('St607'), false],
    ])
    assert.equal(t('St607'), '已手动中断响应')
    // 拦下的那一条：回 dsh 拒绝，再插一句告诉模型是桌伴拦的（由模型自己跟用户说）；放行过的回 once
    assert.deepEqual(seen.answers.slice().sort(), [['p1', 'once'], ['p2', 'reject']])
    assert.equal(seen.steered.length, 1, '拦下的插了一句告诉模型')
    const record = deskRecord(root)
    assert.equal(record.notes.length, 1)
    assert.ok(record.messages.every((one) => one.text !== t('St410')))
    // 当场：停下那行只有「重试」（12-15 审，STOP_BUTTONS）
    const live0 = runner.view().blocks.filter((one) => one.kind === 'note' && one.text === t('St607'))
    assert.deepEqual(live0.map((one) => one.buttons.map((b) => [b.action, b.label])), [[['retry', t('output.retry')]]])
    // 重开以后最后一样是停下那行：还是「停下了」、「重试」补回来（记录里那一行要标成停下那行，./history-open.mjs 才认得）
    assert.equal(record.notes[0].stop, true, '对话记录里停下那一行要记 stop: true')
    assert.equal(again.view().phase, 'stopped')
    const notes = again.view().blocks.filter((one) => one.kind === 'note')
    assert.deepEqual(notes.map((one) => one.buttons.map((b) => [b.action, b.label])), [[['retry', t('output.retry')]]], '重开以后停下那行的「重试」要补回来')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('定时任务的成果（12-09 u4 P1-7）：随信来的文件在这一轮收场时挂成品卡、记进对话记录（第一轮也记得上）；不在的不挂', async () => {
  const w = world()
  try {
    const runner = w.make()
    const day = join(w.root, 'bots', 'news', 'files', 'scheduled', 'r_1', '2026-12-09')
    mkdirSync(day, { recursive: true })
    const file = join(day, 'AI新闻-2026-12-09.md')
    writeFileSync(file, '# AI 新闻\n')
    await runner.deliverTo('news', '【定时任务「AI 新闻早报」做完了 · 2026-12-09】\n今天三条', { from: t('side.routines'), said: '今天三条', files: [file, join(day, '没有.md')] })
    runner.act({ type: 'bot', id: 'news' })
    const cards = runner.view().bottom.cards
    assert.deepEqual(cards.map((one) => one.path), [file])
    // 卡上的路径认得：点了能预览
    runner.act({ type: 'preview', path: file })
    const record = JSON.parse(readFileSync(join(w.root, 'bots', 'news', '.sidemate', 'conversation.json'), 'utf8'))
    assert.ok(record.files.some((one) => one.path === file), '重开对话也还在')
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('快压缩了：同一个会话里悄悄补一轮存记忆，界面和对话记录都不多东西；离得远不补', async () => {
  const w = world({ used: 175_000 }) // 触发点压到固定数 20 万，差 25000 < 余量 30000：该提醒
  try {
    const runner = w.make()
    runner.act({ type: 'send', text: '写个通知' })
    await settle(runner)
    for (let i = 0; i < 100 && w.seen.runs.length < 2; i += 1) await delay(5)
    assert.equal(w.seen.runs.length, 2, '补了一轮')
    const flush = w.seen.runs[1]
    assert.match(flush.prompt, /NO_REPLY/)
    assert.match(flush.prompt, /memory\/\d{4}-\d{2}-\d{2}\.md/)
    assert.equal(flush.sessionId, 'dsh-1', '同一个会话')
    assert.equal(flush.workspace, join(w.root, 'bots', 'desk', 'files'))
    assert.ok(!runner.view().blocks.some((one) => /NO_REPLY/.test(JSON.stringify(one))), '界面上看不到那一轮')
    const record = JSON.parse(readFileSync(join(w.root, 'bots', 'desk', '.sidemate', 'conversation.json'), 'utf8'))
    assert.ok(!record.messages.some((one) => /NO_REPLY|memory\//.test(one.text)), '对话记录里也没有')
    // 同一个压缩周期里再说一句：不再补
    runner.act({ type: 'send', text: '再短一点' })
    await settle(runner)
    await delay(30)
    assert.equal(w.seen.runs.length, 3)
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
  const far = world({ used: 150_000 })
  try {
    const runner = far.make()
    runner.act({ type: 'send', text: '写个通知' })
    await settle(runner)
    await delay(30)
    assert.equal(far.seen.runs.length, 1, '离压缩远：不补')
  } finally {
    rmSync(far.root, { recursive: true, force: true })
  }
})

test('别的 bot 来信：开一轮、靠左写「来自」、回答交回信箱；在干活时等这一轮做完再送', async () => {
  const w = world()
  try {
    const runner = w.make()
    // 新闻那段还没开过：来信就是第一句
    const letter = '【来自 bot「桌伴」(from=desk) 的信 #m1 · 第 1 轮】（你这一轮最后的回答会自动转回给对方，不用再调工具回信。）\n每天 8 点帮用户看 AI 新闻'
    const answer = await runner.deliverTo('news', letter, { from: '桌伴', said: '每天 8 点帮用户看 AI 新闻' })
    assert.equal(answer.error, undefined)
    assert.match(answer.text, /收到/)
    const sent = w.seen.runs[0]
    assert.equal(sent.workspace, join(w.root, 'bots', 'news', 'files'))
    assert.match(sent.prompt, /来自 bot「桌伴」/, '模型收到整封信，带信头')
    runner.act({ type: 'bot', id: 'news' })
    const mail = runner.view().blocks.find((one) => one.kind === 'user')
    assert.equal(mail.from, t('flow.mailFrom', { name: '桌伴' }))
    assert.equal(mail.text, '每天 8 点帮用户看 AI 新闻', '气泡里是正文，不带信头')
    const record = JSON.parse(readFileSync(join(w.root, 'bots', 'news', '.sidemate', 'conversation.json'), 'utf8'))
    assert.equal(record.messages[0].text, '每天 8 点帮用户看 AI 新闻')
    assert.equal(runner.deliverTo('nobody', 'x') instanceof Promise, true)
    assert.match((await runner.deliverTo('nobody', 'x')).error, /nobody/)
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('信头拆成「谁来的」和正文', async () => {
  const { splitLetter } = await import('../../app/bots/host.mjs')
  assert.deepEqual(splitLetter('【来自 bot「桌伴」(from=desk) 的信 #m1 · 第 1 轮】（…）\n正文\n第二行'), { from: '桌伴', body: '正文\n第二行' })
  assert.deepEqual(splitLetter('【「新闻」(from=news) 回复你的信 #m1 · 第 1 轮】（…）\n好的'), { from: '新闻', body: '好的' })
  // 12-10 起信头不带编号
  assert.deepEqual(splitLetter('【来自「桌伴」的信 #m2 · 第 1 轮】（…）\n正文'), { from: '桌伴', body: '正文' })
  assert.deepEqual(splitLetter('【「新闻」回复你的信 #m2 · 第 1 轮】\n好的'), { from: '新闻', body: '好的' })
  assert.deepEqual(splitLetter('没有信头'), { from: '', body: '没有信头' })
})

test('右边侧栏：开、换页签、关都告诉壳（窗子变宽变窄）；点文件只认侧栏上列出来的；开关、删除只改这个伙伴的定时任务；有侧栏预览时在侧栏那个位置看', () => {
  const w = world()
  try {
    const sides = []
    const seen = { previews: [], routineOn: [], removed: [] }
    const file = join(w.root, 'bots', 'desk', '周报.docx')
    const make = (more = {}) => createRunner({
      root: () => w.root,
      model: () => ({ ok: true }),
      history: createHistory({ tasksDir: join(w.root, 'tasks'), newsDir: join(w.root, 'news'), botsDir: botsDir(w.root) }),
      bots: {
        list: () => listBots(w.root), get: (id) => getBot(w.root, id), current: () => 'desk', setCurrent: () => {},
        side: () => ({ made: [{ name: '周报.docx', path: file, at: Date.now(), letter: 'W' }], given: [], routines: [] }),
        setRoutine: (botId, id, on) => seen.routineOn.push([botId, id, on]),
        removeRoutine: (botId, id) => seen.removed.push([botId, id]),
      },
      onSide: (open, preview) => sides.push([open, preview]),
      openPreview: (path) => seen.previews.push(path),
      runTask: () => ({ cancel() {}, done: Promise.resolve({ status: 'done' }) }),
      ...more,
    })
    const runner = make()
    assert.equal(runner.view().side, null)
    runner.act({ type: 'side', open: true })
    assert.equal(runner.view().side.tab, 'activity', '一打开是「动态」')
    runner.act({ type: 'side', tab: 'files' })
    assert.equal(runner.view().side.tab, 'files')
    assert.deepEqual(runner.view().side.files.map((one) => one.name), ['周报.docx'])
    runner.act({ type: 'routine-on', id: 'r1', on: false })
    assert.deepEqual(seen.routineOn, [['desk', 'r1', false]])
    runner.act({ type: 'routine-delete', id: 'r1' })
    assert.deepEqual(seen.removed, [['desk', 'r1']])
    // 没有侧栏预览的壳：资料里点文件单开预览窗看；不在清单上的路径不认
    runner.act({ type: 'side-file', path: 'C:\\Windows\\win.ini' })
    assert.deepEqual(seen.previews, [], '只认侧栏上列出来的')
    runner.act({ type: 'side-file', path: file })
    assert.deepEqual(seen.previews, [file])
    runner.act({ type: 'side', open: false })
    assert.equal(runner.view().side, null)
    assert.deepEqual(sides.at(-1), [false, ''])
    assert.ok(sides.slice(0, -1).every(([open]) => open))
    // 有侧栏预览：在侧栏那个位置看（壳收到要预览的那份），点 × 回到侧栏
    sides.length = 0
    const inSide = make({ sidePreview: true })
    inSide.act({ type: 'side', open: true })
    inSide.act({ type: 'side', tab: 'files' })
    inSide.act({ type: 'side-file', path: file })
    assert.deepEqual(sides.at(-1), [true, file])
    assert.equal(inSide.view().side.preview, file)
    inSide.act({ type: 'side', preview: '' })
    assert.deepEqual(sides.at(-1), [true, ''])
    assert.equal(inSide.view().side.preview, '')
    assert.deepEqual(seen.previews, [file], '不另开预览窗')
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('「⋯」里改名字和颜色：只改现在看着的这个 bot，顶栏跟着变；菜单的字、能挑的颜色都在视图里', () => {
  const w = world()
  try {
    const runner = createRunner({
      root: () => w.root,
      model: () => ({ ok: true }),
      history: createHistory({ tasksDir: join(w.root, 'tasks'), newsDir: join(w.root, 'news'), botsDir: botsDir(w.root) }),
      bots: { list: () => listBots(w.root), get: (id) => getBot(w.root, id), current: () => 'news', setCurrent: () => {}, update: (id, patch) => updateBot(w.root, id, patch), palette: () => ['#2F4F86', '#3F7F6A'] },
      runTask: () => ({ cancel() {}, done: Promise.resolve({ status: 'done' }) }),
    })
    assert.equal(runner.view().top.menu.edit, t('top.editBot'))
    assert.deepEqual(runner.view().top.palette, ['#2F4F86', '#3F7F6A'])
    runner.act({ type: 'bot-edit', name: '行业新闻', color: '#2F4F86' })
    assert.equal(runner.view().top.path.text, '行业新闻')
    assert.equal(runner.view().top.bot.color, '#2F4F86')
    assert.equal(getBot(w.root, 'desk').name, '桌伴', '别的 bot 不动')
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('回答下面那个小图标：这一轮记下了关于用户的事才挂（「问了谁」12-08 去掉了，发了信也不挂）', async () => {
  const w = world()
  try {
    let runner = null
    const make = () => createRunner({
      root: () => w.root,
      model: () => ({ ok: true, apiKey: 'k', env: {}, patchTexts: [], model: { value: 'deepseek/x', effort: null }, vendor: 'v' }),
      history: createHistory({ tasksDir: join(w.root, 'tasks'), newsDir: join(w.root, 'news'), botsDir: botsDir(w.root) }),
      prepareBot: (input) => prepareBot({ ...input, root: w.root }),
      clearWorkspace: () => {},
      bots: { list: () => listBots(w.root), get: (id) => getBot(w.root, id), current: () => 'desk', setCurrent: () => {} },
      runTask: (options) => {
        // 这一轮里：改了共用的 USER.md，给新闻发了一封信；新闻的自动回信也报一次（不算）
        writeFileSync(join(w.root, 'USER.md'), '# 关于用户\n\n- 落款：第三科\n')
        runner.noteMail({ type: 'queued', kind: 'message', from: 'desk', to: 'news' })
        runner.noteMail({ type: 'queued', kind: 'reply', from: 'news', to: 'desk' })
        options.onEvent({ type: 'reply', taskId: options.taskId, at: 2, text: '记住了' })
        return { sessionId: 'dsh-1', cancel() {}, done: new Promise((done) => setTimeout(() => done({ type: 'end', taskId: options.taskId, at: 9, status: 'done' }), 20)) }
      },
    })
    runner = make()
    runner.act({ type: 'send', text: '记住落款写第三科，再问问新闻今天有什么' })
    await settle(runner)
    const notes = runner.view().roundNotes[1]
    assert.equal(notes.remembered, t('flow.rememberedUser'))
    assert.equal('asked' in notes, false, '「问了谁」不再挂')
    // 每一轮各记各的：第二轮又发了一封，记在第二轮上；第一轮的不变
    runner.act({ type: 'send', text: '好' })
    await settle(runner)
    assert.equal('asked' in (runner.view().roundNotes[2] || {}), false)
    assert.equal(runner.view().roundNotes[1].remembered, t('flow.rememberedUser'))
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('要登录：模型报了出卡；「我来登录」开浏览器页、接管；交还替人说「登好了」开下一轮；下一轮开始卡收掉', async () => {
  const w = world()
  try {
    const asks = createBotAsks()
    const prompts = []
    let took = 0
    let first = true
    const runner = createRunner({
      root: () => w.root,
      model: () => ({ ok: true, apiKey: 'k', env: {}, patchTexts: [], model: { value: 'deepseek/x', effort: null }, vendor: 'v' }),
      history: createHistory({ tasksDir: join(w.root, 'tasks'), newsDir: join(w.root, 'news'), botsDir: botsDir(w.root) }),
      prepareBot: (input) => prepareBot({ ...input, root: w.root }),
      clearWorkspace: () => {},
      bots: { list: () => listBots(w.root), get: (id) => getBot(w.root, id), current: () => 'desk', setCurrent: () => {}, side: () => ({ made: [], given: [], routines: [] }), asks },
      takeover: () => { took += 1; return true },
      runTask: (options) => {
        prompts.push(options.prompt)
        if (first) { first = false; void asks.call('desk', 'need_login', { site: '政务服务网' }) }
        options.onEvent({ type: 'reply', taskId: options.taskId, at: 2, text: '要你登录一下' })
        return { sessionId: 'dsh-1', cancel() {}, done: new Promise((done) => setTimeout(() => done({ type: 'end', taskId: options.taskId, at: 9, status: 'done' }), 20)) }
      },
    })
    runner.act({ type: 'send', text: '查一下我的社保缴费记录' })
    assert.equal(runner.view().asks, null, '干活时不摆')
    await settle(runner)
    assert.equal(runner.view().asks.login.text, t('flow.loginAsk', { site: '政务服务网' }))
    runner.act({ type: 'login-go' })
    assert.equal(took, 1, '开它的浏览器窗口、人接管（抽屉不跟着开）')
    assert.equal(runner.view().side, null)
    assert.equal(runner.view().asks.login.going, true)
    runner.loginBack('news')
    assert.equal(prompts.length, 1, '别的 bot 交还：不算')
    runner.loginBack('desk')
    assert.equal(runner.view().phase, 'working', '替人说了一句，开了下一轮')
    await settle(runner)
    assert.ok(prompts.at(-1).includes(t('flow.loginDone')))
    assert.equal(runner.view().asks, null, '登好了：卡收掉')
    runner.loginBack('desk')
    assert.equal(prompts.length, 2, '没在等登录：交还不再替人说话')
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('信箱衔接：bot 在干活时来信立刻回 busy（不在里面干等）；一轮做完叫信箱接着送；人开口来回重新数', async () => {
  const w = world()
  try {
    const idle = []
    const spoke = []
    const runner = createRunner({
      root: () => w.root,
      model: () => ({ ok: true, apiKey: 'k', env: {}, patchTexts: [], model: { value: 'deepseek/x', effort: null }, vendor: 'v' }),
      history: createHistory({ tasksDir: join(w.root, 'tasks'), newsDir: join(w.root, 'news'), botsDir: botsDir(w.root) }),
      prepareBot: (input) => prepareBot({ ...input, root: w.root }),
      clearWorkspace: () => {},
      bots: { list: () => listBots(w.root), get: (id) => getBot(w.root, id), current: () => 'desk', setCurrent: () => {}, idle: (id) => idle.push(id), userSpoke: (id) => spoke.push(id) },
      runTask: (options) => {
        options.onEvent({ type: 'reply', taskId: options.taskId, at: 2, text: '好' })
        return { sessionId: 'dsh-1', cancel() {}, done: new Promise((done) => setTimeout(() => done({ type: 'end', taskId: options.taskId, at: 9, status: 'done' }), 30)) }
      },
    })
    runner.act({ type: 'send', text: '写个通知' })
    assert.deepEqual(spoke, ['desk'], '人开口：来回重新数')
    assert.equal(runner.botBusy('desk'), true)
    assert.equal(runner.botBusy('news'), false)
    const started = Date.now()
    assert.deepEqual(await runner.deliverTo('desk', '【来自 bot「新闻」的信】\n看一下', { from: '新闻', said: '看一下' }), { text: '', busy: true })
    assert.ok(Date.now() - started < 200, '不在里面干等')
    await settle(runner)
    assert.ok(idle.includes('desk'), '一轮做完：叫信箱接着送')
    // 闲着：信送进去，开一轮，等回答；信来的这一轮不算人开口
    const answer = await runner.deliverTo('desk', '【来自 bot「新闻」的信】\n看一下', { from: '新闻', said: '看一下' })
    assert.equal(answer.text, '好')
    assert.deepEqual(spoke, ['desk'])
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('统计次数：建 bot、点下一步、bot 发信、用浏览器（一轮只算一次）；信箱、浏览器的工具不算「外部工具服务」；不再有 preset.<key>', async () => {
  const w = world()
  const file = join(w.root, 'counts.json')
  bindCounts(file)
  try {
    const runner = createRunner({
      root: () => w.root,
      model: () => ({ ok: true, apiKey: 'k', env: {}, patchTexts: [], model: { value: 'deepseek/x', effort: null }, vendor: 'v' }),
      history: createHistory({ tasksDir: join(w.root, 'tasks'), newsDir: join(w.root, 'news'), botsDir: botsDir(w.root) }),
      prepareBot: (input) => prepareBot({ ...input, root: w.root }),
      clearWorkspace: () => {},
      bots: { list: () => listBots(w.root), get: (id) => getBot(w.root, id), current: () => 'desk', setCurrent: () => {}, create: (fields) => createBot(w.root, fields) },
      runTask: (options) => {
        for (const name of ['mcp__browser__browser_navigate', 'mcp__browser__browser_click', 'mcp__sidemate__send_to_bot', 'mcp__mine__lookup']) options.onEvent({ type: 'tool-call', taskId: options.taskId, name })
        options.onEvent({ type: 'reply', taskId: options.taskId, at: 2, text: '好' })
        return { sessionId: 'dsh-1', cancel() {}, done: new Promise((done) => setTimeout(() => done({ type: 'end', taskId: options.taskId, at: 9, status: 'done' }), 20)) }
      },
    })
    runner.act({ type: 'new-bot', name: '公文', preset: 'gongwen' })
    runner.act({ type: 'bot', id: 'desk' })
    runner.act({ type: 'send', text: '再短一点' })
    await settle(runner)
    runner.noteMail({ type: 'queued', kind: 'message', from: 'desk', to: 'news' })
    runner.noteMail({ type: 'queued', kind: 'reply', from: 'news', to: 'desk' })
    const day = Object.values(JSON.parse(readFileSync(file, 'utf8')).days)[0]
    assert.deepEqual(
      ['feature.botNew', 'feature.next', 'feature.browser', 'feature.mail', 'feature.mcp'].map((key) => day[key] || 0),
      [1, 0, 1, 1, 1],
    )
    assert.deepEqual(Object.keys(day).filter((key) => key.startsWith('feature.preset.')), [], '不再记 preset.<key>')
  } finally {
    bindCounts(null)
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('从小岛拖文件、拖文件夹：挂在这段对话上，不清对话', async () => {
  const w = world()
  try {
    const runner = w.make()
    runner.act({ type: 'send', text: '先说一句' })
    await settle(runner)
    const file = join(w.root, '会议记录.md')
    writeFileSync(file, '纪要')
    runner.drop([file], { fresh: true, dragged: true })
    assert.ok(runner.view().blocks.some((one) => one.kind === 'user'), '对话还在')
    assert.deepEqual(runner.view().tags.map((one) => one.name), ['会议记录.md'])
    runner.act({ type: 'send', text: '整理成纪要' })
    await settle(runner)
    assert.ok(existsSync(join(w.root, 'bots', 'desk', 'files', 'received', '会议记录.md')), '副本拷进 bot「资料」里的 received')
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('伙伴的对话里只拖一个文件夹：整个当一份挂上、整棵拷进 received\\<文件夹名>\\（12-15 x7b：原来拆成里面那几份，最外层名字丢了）', async () => {
  const w = world()
  try {
    const runner = w.make()
    const dir = join(w.root, '年度项目')
    mkdirSync(join(dir, '合同', '补充'), { recursive: true })
    writeFileSync(join(dir, '立项说明.docx'), 'x')
    writeFileSync(join(dir, '合同', '主合同.docx'), 'y')
    writeFileSync(join(dir, '合同', '补充', '附件.xlsx'), 'z')
    runner.drop([dir], { dragged: true })
    assert.deepEqual(runner.view().tags.map((one) => one.name), ['年度项目'], '小签上是文件夹名')
    runner.act({ type: 'send', text: '列一下有什么' })
    await settle(runner)
    const got = join(w.root, 'bots', 'desk', 'files', 'received', '年度项目')
    assert.ok(existsSync(join(got, '立项说明.docx')))
    assert.ok(existsSync(join(got, '合同', '补充', '附件.xlsx')))
    assert.equal(existsSync(join(w.root, 'bots', 'desk', 'files', 'received', '立项说明.docx')), false, '不再拆到 received 根上')
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('卡住那一期的来信（12-17 起）：气泡上、对话记录里是正文；正文空时是那一句「有一步要你点允许」（伙伴回 HEARTBEAT_OK 也看得到）', async () => {
  const w = world({ reply: 'HEARTBEAT_OK' })
  try {
    const runner = w.make()
    const tell = t('routines.permDeniedTell.deleteIn', { folder: 'ws' })
    const letter = routineLetter({
      routine: { id: 'r_1', botId: 'news', name: '清理旧文件', task: '清理旧文件', at: '22:00', days: 'daily' },
      run: { text: '', tell, day: '2026-12-13', files: [] },
    }, [])
    await runner.deliverTo('news', letter.text, { from: letter.from, said: letter.said, quiet: true })
    runner.act({ type: 'bot', id: 'news' })
    const view = runner.view()
    const bubble = view.blocks.find((one) => one.kind === 'user')
    assert.ok(bubble, '信照常在')
    assert.equal(bubble.text, tell, '正文空时气泡写那一句，伙伴回 HEARTBEAT_OK 用户也知道')
    const record = JSON.parse(readFileSync(join(w.root, 'bots', 'news', '.sidemate', 'conversation.json'), 'utf8'))
    assert.ok(record.messages.some((one) => String(one.text || '').includes(tell)), '对话记录里也有那一句')
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('定时任务提醒那一期（12-18）：用户只看到一个气泡，不写「来自「定时任务 …」的信」；模型重复的那句不回、不记；重开还在', async () => {
  const w = world({ reply: '该喝水啦，记得喝一杯水。' })
  try {
    const runner = w.make()
    const letter = routineLetter({
      routine: { id: 'r_1', botId: 'desk', name: '喝水提醒', task: '提醒用户喝水', once: Date.now() },
      run: { text: '该喝水啦，记得喝一杯水。', day: '2026-12-18', files: [] },
    }, [])
    await runner.deliverTo('desk', letter.text, { from: letter.from, said: letter.said, quiet: true, routine: '喝水提醒', mute: true })
    const view = runner.view()
    const mails = view.blocks.filter((one) => one.kind === 'user')
    assert.equal(mails.length, 1, '只有一个气泡')
    assert.equal(mails[0].routine, true, '定时任务那一期：气泡样式，不画来信那行')
    assert.equal(mails[0].from, undefined, '不写「来自「定时任务 …」的信」')
    assert.equal(mails[0].text, '该喝水啦，记得喝一杯水。')
    assert.equal(view.blocks.filter((one) => one.kind === 'reply').length, 0, '模型重复的那句不回')
    const record = JSON.parse(readFileSync(join(w.root, 'bots', 'desk', '.sidemate', 'conversation.json'), 'utf8'))
    assert.equal(record.messages.some((one) => one.role === 'it'), false, '重复的话不进对话记录')
    assert.equal(record.messages.filter((one) => one.role === 'me' && one.routine === true).length, 1, '记着这是定时任务那一期')
    const again = w.make()
    assert.equal(again.view().blocks.filter((one) => one.kind === 'user' && one.routine === true).length, 1, '重开还在')
    assert.equal(again.view().blocks.filter((one) => one.kind === 'reply').length, 0)
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('定时任务来信那一轮做完（12-17 晚）：小岛收到的做完事件带着定时任务的名字，系统通知写「⏰ 提醒喝水」；不是定时任务的信没有了这个名字', async () => {
  const w = world()
  try {
    const runner = w.make()
    runner.feed({ type: 'window', foreground: false })
    const letter = routineLetter({
      routine: { id: 'r_1', botId: 'desk', name: '提醒喝水', task: '提醒用户喝水', once: Date.now() },
      run: { text: '该喝水了，记得喝一杯', day: '2026-12-17', files: [] },
    }, [])
    await runner.deliverTo('desk', letter.text, { from: letter.from, said: letter.said, quiet: true, routine: '提醒喝水' })
    const done = w.seen.pet.filter((one) => one.type === 'end' && one.status === 'done').at(-1)
    assert.ok(done, '小岛收到了做完了')
    assert.equal(done.routine, '提醒喝水')
    assert.equal(reduce(createState(), done).state.notice, '⏰ 提醒喝水', '系统通知写定时任务的名字')
    // 别的来信（不是定时任务）照旧「桌伴 回你了」
    await runner.deliverTo('desk', '【来自「新闻」的信】\n看一眼', { from: '新闻', said: '看一眼' })
    const plain = w.seen.pet.filter((one) => one.type === 'end' && one.status === 'done').at(-1)
    assert.equal(plain.routine, undefined)
    assert.equal(reduce(createState(), plain).state.notice, '桌伴 回你了')
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('定时任务的信送进来的那一轮：伙伴回一句「没什么好说的」（HEARTBEAT_OK）就不画气泡、不进对话记录；信和成品卡照常在', async () => {
  const w = world({ reply: 'HEARTBEAT_OK' })
  try {
    const runner = w.make()
    const day = join(w.root, 'bots', 'news', 'files', 'scheduled', 'r_1', '2026-12-09')
    mkdirSync(day, { recursive: true })
    const file = join(day, 'AI新闻-2026-12-09.md')
    writeFileSync(file, '# AI 新闻\n')
    // quiet：这封信是定时任务送来的（信里没事要用户做）；回答是「没什么好说的」就不出声
    const answer = await runner.deliverTo('news', '【定时任务「AI 新闻早报」做完了 · 2026-12-09】（信里没说要用户做什么，这一轮就不用回答）', { from: '定时任务 AI 新闻早报', said: '', quiet: true, files: [file] })
    assert.equal(answer.error, undefined)
    runner.act({ type: 'bot', id: 'news' })
    const view = runner.view()
    // 信在、成品卡在
    assert.ok(view.blocks.some((one) => one.kind === 'user' && /做完了/.test(String(one.text))), '信照常在')
    assert.ok(view.bottom.cards.some((one) => one.path === file), '成品卡照常在')
    // 那句 HEARTBEAT_OK 不画气泡、不进对话记录
    assert.ok(!view.blocks.some((one) => /HEARTBEAT_OK/.test(String(one.text))), '不画气泡')
    const record = JSON.parse(readFileSync(join(w.root, 'bots', 'news', '.sidemate', 'conversation.json'), 'utf8'))
    assert.ok(!record.messages.some((one) => /HEARTBEAT_OK/.test(String(one.text))), '不进对话记录')
    // 不是 quiet 的来信（bot 之间的信）：回答照旧画出来，不拦
    const plain = world({ reply: '好的' })
    try {
      const other = plain.make()
      await other.deliverTo('news', '【来自「桌伴」的信 #m2 · 第 1 轮】（你这一轮最后的回答会自动转回给对方。）\n帮我盯一下新闻', { from: '桌伴', said: '帮我盯一下新闻' })
      other.act({ type: 'bot', id: 'news' })
      assert.ok(other.view().blocks.some((one) => one.text === '好的'), '别的信的回答照旧在')
    } finally {
      rmSync(plain.root, { recursive: true, force: true })
    }
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})
