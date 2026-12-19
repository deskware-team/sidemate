// 0.5 的网页卡：这一轮用过内置浏览器、或者模型叫 show_page，做完以后在这一轮后面挂一张卡；
// 卡点了把网址交给内置浏览器（run.mjs 的 browser-open）。

import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRunner } from '../../app/task/run.mjs'
import { createHistory } from '../../app/task/history.mjs'
import { copyMaterials, prepareBot } from '../../app/workspace/index.mjs'
import { botsDir, ensureBotsHome, getBot, listBots } from '../../app/bots/index.mjs'
import { createBotAsks } from '../../app/task/bot-asks.mjs'
import { t } from '../../app/copy/copy.mjs'

const delay = (ms) => new Promise((done) => setTimeout(done, ms))

const page = readFileSync(new URL('../../app/task/task.js', import.meta.url), 'utf8')
const webCard = readFileSync(new URL('../../app/task/web-card.js', import.meta.url), 'utf8')
const css = readFileSync(new URL('../../app/task/task.css', import.meta.url), 'utf8')

// 一个假的对话表：真的 bot 文件夹、真的对话记录，只有 runTask 是假的（这一轮停在我们手里）
function world() {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-webcard-'))
  ensureBotsHome(root)
  const asks = createBotAsks()
  const opened = []
  let finish = null
  let calls = 0
  const make = () => createRunner({
    root: () => root,
    model: () => ({ ok: true, apiKey: 'k', env: {}, patchTexts: [], model: { value: 'deepseek/x', effort: null }, vendor: 'v' }),
    history: createHistory({ tasksDir: join(root, 'tasks'), newsDir: join(root, 'news'), botsDir: botsDir(root) }),
    prepareBot: (input) => prepareBot({ ...input, root }),
    clearWorkspace: () => {},
    copyMaterials,
    bots: { list: () => listBots(root), get: (id) => getBot(root, id), current: () => 'desk', setCurrent: () => {}, asks },
    openBrowser: (arg) => opened.push(arg),
    log: () => {},
    runTask: (options) => {
      calls += 1
      options.onEvent({ type: 'reply', taskId: options.taskId, at: 2, text: '好' })
      return {
        sessionId: 'dsh-1',
        cancel() {},
        done: new Promise((done) => { finish = () => done({ type: 'end', taskId: options.taskId, at: 9, status: 'done' }) }),
      }
    },
  })
  // 页面列表：宿主那边报的（[{ id, url, title, active }]）
  const pages = (runner, list) => runner.notePages('desk', list)
  return { root, asks, opened, make, pages, end: () => finish && finish(), calls: () => calls }
}

// 等这一轮真开跑（假的 runTask 被调到了、界面是干活中）：原来固定等 30ms，机器忙时这一轮还没起来，
// 后面 end() 落空、settle 等到超时还是 working（12-11：0.5.0 原样代码连跑 4 次挂 2 次）。最多等 10 秒
async function started(w, runner) {
  for (let i = 0; i < 1000 && !(w.calls() > 0 && runner.view().phase === 'working'); i += 1) await delay(10)
  assert.equal(w.calls() > 0, true, '这一轮没开跑')
}

// 等这一轮收场：最多 10 秒
async function settle(runner) {
  for (let i = 0; i < 1000 && runner.view().phase === 'working'; i += 1) await delay(10)
  assert.equal(runner.view().phase, 'done')
}

const webOf = (view) => view.blocks.find((one) => one.kind === 'web') || null

test('这一轮页面变了才挂一张网页卡：干活中不挂，做完才出', async () => {
  const w = world()
  try {
    const runner = w.make()
    // 这一轮还没开始：浏览器里已经开着一个页（这一轮的底）
    w.pages(runner, [{ id: 1, url: 'https://a.example.com/one', title: '第一个页', active: true }])
    runner.act({ type: 'send', text: '去查一下' })
    await started(w, runner)
    assert.equal(runner.view().phase, 'working')
    // 这一轮里开了新页：页面列表变了
    w.pages(runner, [
      { id: 1, url: 'https://a.example.com/one', title: '第一个页', active: false },
      { id: 2, url: 'https://b.example.com/two', title: '第二个页', active: true },
    ])
    assert.equal(webOf(runner.view()), null, '干活中不显示')
    w.end()
    await settle(runner)
    const card = webOf(runner.view())
    assert.ok(card, '做完挂一张')
    assert.equal(card.web.title, '第二个页', '挂在最后停在的那一页')
    assert.equal(card.web.domain, 'b.example.com')
    assert.equal(card.web.more, 1)
    assert.equal(card.web.moreText, t('webCard.more', { n: 1 }))
    assert.equal(card.web.tip, t('webCard.view'))
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('这一轮页面没变：不挂卡', async () => {
  const w = world()
  try {
    const runner = w.make()
    w.pages(runner, [{ id: 1, url: 'https://a.example.com/one', title: '第一个页', active: true }])
    runner.act({ type: 'send', text: '去查一下' })
    await started(w, runner)
    w.pages(runner, [{ id: 1, url: 'https://a.example.com/one', title: '第一个页', active: true }])
    w.end()
    await settle(runner)
    assert.equal(webOf(runner.view()), null, '没变就不挂')
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('浏览器刚起、只有 about:blank：不挂网页卡', async () => {
  const w = world()
  try {
    const runner = w.make()
    runner.act({ type: 'send', text: '去查一下' })
    await started(w, runner)
    // 浏览器刚起，还没打开任何页：只有 about:blank
    w.pages(runner, [{ id: 1, url: 'about:blank', title: '', active: true }])
    w.end()
    await settle(runner)
    assert.equal(webOf(runner.view()), null, 'about:blank 不算用过浏览器，不挂卡')
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('原来开着的页关掉了、只剩 about:blank：也不挂空卡', async () => {
  const w = world()
  try {
    const runner = w.make()
    w.pages(runner, [{ id: 1, url: 'https://a.example.com/one', title: '第一个页', active: true }])
    runner.act({ type: 'send', text: '去查一下' })
    await started(w, runner)
    w.pages(runner, [{ id: 1, url: 'about:blank', title: '', active: true }])
    w.end()
    await settle(runner)
    assert.equal(webOf(runner.view()), null, '剩下没有能挂的页：不挂')
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('show_page：模型给的那一页优先（自动的那张不挂），note 在标题上面', async () => {
  const w = world()
  try {
    const runner = w.make()
    runner.act({ type: 'send', text: '去查一下' })
    await started(w, runner)
    w.pages(runner, [{ id: 1, url: 'https://a.example.com/one', title: '第一个页', active: true }])
    const said = await w.asks.call('desk', 'show_page', { url: 'https://c.example.com/form', note: '这是你要填的表' })
    assert.equal(said.text, t('showPage.toolDone'))
    w.end()
    await settle(runner)
    const card = webOf(runner.view())
    assert.ok(card)
    assert.equal(card.web.url, 'https://c.example.com/form', '网址用模型给的')
    assert.equal(card.web.title, 'https://c.example.com/form', '页面列表里没有这一页：标题写网址')
    assert.equal(card.web.note, '这是你要填的表')
    assert.equal(card.web.domain, 'c.example.com')
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('show_page：页面列表里有的那一页，标题用网页自己的标题', async () => {
  const w = world()
  try {
    const runner = w.make()
    runner.act({ type: 'send', text: '去查一下' })
    await started(w, runner)
    w.pages(runner, [
      { id: 1, url: 'https://a.example.com/one', title: '第一个页', active: true },
      { id: 2, url: 'https://c.example.com/form', title: '填表页', active: false },
    ])
    await w.asks.call('desk', 'show_page', { url: 'https://c.example.com/form' })
    w.end()
    await settle(runner)
    const card = webOf(runner.view())
    assert.equal(card.web.title, '填表页')
    assert.equal(card.web.more, 1, '还开着别的页')
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('点卡：网址交给内置浏览器；顶栏那个地球图标不带网址', async () => {
  const w = world()
  try {
    const runner = w.make()
    runner.act({ type: 'browser-open', url: 'https://c.example.com/form' })
    assert.deepEqual(w.opened, [{ url: 'https://c.example.com/form' }])
    runner.act({ type: 'browser-open' })
    assert.deepEqual(w.opened[1], undefined, '不带网址：不传')
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('页面：卡是新的那个文件画的，点一下把网址发回主进程', () => {
  assert.match(page, /import \{ webCardEl \} from '\.\/web-card\.js'/)
  assert.match(page, /if \(block\.kind === 'web'\) return webCardEl\(block, act\)/)
  assert.match(webCard, /act\(\{ type: 'browser-open', url: card\.url \|\| '' \}\)/)
  assert.match(webCard, /textContent = text/)
  assert.match(css, /\.webcard \{/)
  assert.match(css, /\.webcard \.wcbadge \{/)
})
