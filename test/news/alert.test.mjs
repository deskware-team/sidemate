// 小岛红点、右键菜单跟生成结果对上的那几件事：
// 空的一份不亮红点也不说「新闻好了」、同一天又出了一份又亮、正在生成的那一期点不开、
// 来源行是转 Word 那一步认得的链接写法。
// 全程只碰临时目录：跑的是假的 runTask，不起 dsh、不联网。

import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { createNewsRunner } from '../../app/news/runner.mjs'
import { createNewsEntry, newsDotOf } from '../../app/pet/news.mjs'
import { bubbleOf } from '../../app/pet/bubble.mjs'
import { PAPER_FILE, todayString } from '../../app/news/topics.mjs'
import { t } from '../../app/copy/copy.mjs'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms) })

function tempRoot() {
  return mkdtempSync(join(tmpdir(), 'sidemate-newsalert-'))
}

// 一个标准主题
function topic(patch = {}) {
  const one = {
    id: 't-ai',
    name: 'AI 行业',
    want: '只关心模型发布和融资',
    at: '08:00',
    days: 'daily',
    enabled: true,
    ...patch,
  }
  return { nameOf: one.want, ...one }
}

function setup(dir, topics = [topic()]) {
  writeFileSync(join(dir, '新闻.json'), JSON.stringify({ version: 2, topics, prefs: { catchUp: true, notify: true } }), 'utf8')
}

const goodModel = () => ({
  ok: true,
  apiKey: 'test-key',
  env: {},
  patchTexts: [],
  model: { value: '["deepseek","chat"]', effort: null },
  vendor: '测试通道',
  free: false,
})

const SELECTION = {
  summary: '一件模型发布值得看。',
  today: [
    { url: 'https://a.example/news/new-model', site: '甲站', headline: '甲厂发了新模型', note: '能耗降三成。' },
  ],
  progress: [],
}

// 假 runTask：按剧本交选题。剧本里可以给 json（回话里交）、reply（原话）、hold（一直不结束）。
function fakeRunTask({ rounds = [{ json: SELECTION }] } = {}) {
  const calls = []
  const handles = []
  const factory = (options) => {
    calls.push(options)
    const plan = rounds[Math.min(calls.length - 1, rounds.length - 1)] ?? {}
    let release = null
    const handle = {
      sessionId: 'news-session-1',
      cancel() {},
      done: new Promise((resolve) => {
        release = resolve
        if (plan.hold) return
        if (plan.json !== undefined) {
          options.onEvent?.({ type: 'reply', text: '```json\n' + JSON.stringify(plan.json, null, 2) + '\n```' })
        } else if (plan.reply !== undefined) {
          options.onEvent?.({ type: 'reply', text: plan.reply })
        }
        resolve({ type: 'end', taskId: options.taskId, at: Date.now(), status: 'done' })
      }),
    }
    handle.release = (value) => release?.(value ?? { type: 'end', taskId: options.taskId, at: Date.now(), status: 'done' })
    handles.push(handle)
    return handle
  }
  factory.calls = calls
  factory.handles = handles
  return factory
}

function makeRunner(dir, overrides = {}) {
  const runner = createNewsRunner({
    root: dir,
    topicsFile: join(dir, '新闻.json'),
    model: overrides.model ?? goodModel,
    runTask: overrides.runTask ?? fakeRunTask(),
    log: () => {},
    ...(overrides.now ? { now: overrides.now } : {}),
  })
  return { runner }
}

function makeEntry(dir) {
  return createNewsEntry({ root: dir, low: dir, topicsFile: join(dir, '新闻.json') })
}

test('空的一份（0 条）：不亮红点，小岛也不说「新闻好了」', async () => {
  const root = tempRoot()
  try {
    setup(root)
    const { runner } = makeRunner(root, { runTask: fakeRunTask({ rounds: [{ json: { summary: '今天没什么新的。', today: [], progress: [] } }] }) })
    const result = await runner.generate('t-ai')
    assert.equal(result.ok, true)
    assert.equal(result.items, 0)
    const entry = makeEntry(root)
    assert.equal(entry.hasUnread(), false)
    assert.deepEqual(entry.unread(), [])
    // 红点不亮，小岛冒的那行就不是新闻那句
    assert.equal(newsDotOf({ pending: entry.hasUnread(), busy: false }).dot, false)
    assert.notEqual(bubbleOf({ mode: 'idle', news: false }).text, t('St703'))
    // 有未看的时候才亮红点、小岛才说新闻好了
    assert.equal(newsDotOf({ pending: true, busy: false }).dot, true)
    assert.equal(bubbleOf({ mode: 'idle', news: true }).text, t('St703'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('同一天又出了一份：看过之后重出，红点又亮', async () => {
  const root = tempRoot()
  try {
    setup(root)
    const { runner } = makeRunner(root)
    const first = await runner.generate('t-ai')
    assert.equal(first.items, 1)
    const entry = makeEntry(root)
    const date = first.date
    entry.markRead('t-ai', date)
    assert.equal(entry.hasUnread(), false)
    await sleep(20)
    const second = await runner.generate('t-ai')
    assert.equal(second.ok, true)
    assert.equal(second.date, date)
    assert.equal(entry.hasUnread(), true)
    assert.deepEqual(entry.unread().map((one) => one.date), [date])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('正在生成的那一期：菜单里灰着写「生成中…」，点不开', async () => {
  const root = tempRoot()
  try {
    setup(root)
    const runTask = fakeRunTask({ rounds: [{ hold: true }] })
    const { runner } = makeRunner(root, { runTask })
    const pending = runner.generate('t-ai')
    await sleep(30)
    const entry = makeEntry(root)
    const today = todayString()
    const menu = entry.menu({ today })
    const item = menu.find((one) => typeof one.label === 'string' && one.label.startsWith('AI 行业'))
    assert.ok(item, '菜单里要有这个主题')
    assert.match(item.label, /生成中/)
    const day = item.submenu.find((one) => String(one.label ?? '').includes(today.slice(5)))
    assert.ok(day, '菜单里要有今天那一期')
    assert.match(day.label, /生成中/)
    assert.equal(day.enabled, false)
    assert.equal(day.click, undefined)
    runTask.handles[0].release()
    await pending
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('跑着跑着跨过零点：菜单里标着「生成中」的还是这一轮写文件的那一天', async () => {
  const root = tempRoot()
  try {
    setup(root)
    // 这一轮在 23:59 开的，之后钟走到第二天
    const late = new Date(2026, 10, 12, 23, 59, 59).getTime()
    const after = new Date(2026, 10, 13, 0, 0, 1).getTime()
    let calls = 0
    const runTask = fakeRunTask({ rounds: [{ hold: true }] })
    const { runner } = makeRunner(root, { runTask, now: () => (calls++ === 0 ? late : after) })
    const pending = runner.generate('t-ai')
    await sleep(30)
    const entry = makeEntry(root)
    // 文件写的是 12 号那天（跑的时候是 12 号）
    const menu = entry.menu({ today: '2026-11-12' })
    const item = menu.find((one) => typeof one.label === 'string' && one.label.startsWith('AI 行业'))
    assert.ok(item, '菜单里要有这个主题')
    const day = item.submenu.find((one) => String(one.label ?? '').includes('11-12'))
    assert.ok(day, '菜单里要有 12 号那一期')
    assert.match(day.label, /生成中/)
    assert.equal(day.enabled, false)
    runTask.handles[0].release()
    await pending
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('来源行是转 Word 那一步认得的链接写法：[标题](链接) 原样留在纸上', async () => {
  const root = tempRoot()
  try {
    setup(root)
    const { runner } = makeRunner(root)
    const result = await runner.generate('t-ai')
    assert.equal(result.ok, true)
    const paper = readFileSync(join(root, result.topicId, result.date, PAPER_FILE), 'utf8')
    // Word 收尾那一步认的写法：从它那个文件里读出来，别两处各写一份
    const line = readFileSync(join(repoRoot, 'app', 'dsh', 'docx_fonts.py'), 'utf8')
      .split(/\r?\n/)
      .find((one) => one.startsWith('MD_LINK = re.compile('))
    assert.ok(line, 'app/dsh/docx_fonts.py 里找不到 MD_LINK')
    const pattern = new RegExp(line.match(/r'([^']*)'/)[1])
    const source = paper.split(/\r?\n/).find((one) => one.startsWith('来源：'))
    assert.ok(source, '纸上要有来源行')
    assert.match(source, pattern, '来源行里的链接要能被转 Word 那一步认出来')
    // 模型照着写：提示里说的就是原样留着这一段
    assert.match(t('newsHint'), /\[标题\]\(链接\)/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
