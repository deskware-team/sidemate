// 0.4 升 0.5 的搬家：把 news.json 里的主题搬成新闻 bot 的例行。搬了、只搬一次、不重复、
// 原来的 news.json 和 news\ 目录一概不动。全程只碰临时目录，例行引擎用真的（不起定时器：
// 引擎没 start() 就不会到点跑）。

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { NEWS_BOT_ID, movedRoutineTask, moveNewsTopics, routineDays } from '../../app/news/migrate.mjs'
import { createRoutines } from '../../app/routines/engine.mjs'

// 临时目录，用完删掉：root 当程序数据根（news.json 在根上，data\ 在 root\data）
function tempRoot() {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-move-'))
  mkdirSync(join(root, 'data'), { recursive: true })
  return root
}

// 例行引擎：存到 root\routines（跟真的一样在数据根下）；run 不会被调（没 start）
function engine(root, events = []) {
  return createRoutines({ dir: join(root, 'routines'), run: async () => ({}), onEvent: (event) => events.push(event) })
}

// 0.4 的 news.json：三个主题（开着的每天、每周一、停用的工作日），prefs 关了补跑
function seed04(root, { prefs = { catchUp: false, notify: true }, topics } = {}) {
  const list = topics ?? [
    { id: 't-ai', name: 'AI 行业', nameOf: '大模型和智能体的新产品', want: '大模型和智能体的新产品', at: '09:00', days: 'daily', permission: 'deny', enabled: true },
    { id: 't-zy', name: '中医药', nameOf: '国家和本省的新规定', want: '国家和本省的新规定', at: '07:30', days: 'weekdays', permission: 'deny', enabled: false },
    { id: 't-ch', name: '查一处', nameOf: '每周一看看我们市有没有新政策', want: '每周一看看我们市有没有新政策', at: '', days: 'monday', permission: 'deny', enabled: true },
  ]
  const file = join(root, 'news.json')
  writeFileSync(file, `${JSON.stringify({ version: 2, topics: list, prefs }, null, 2)}\n`, 'utf8')
  // 0.4 生成的老新闻：news\<主题id>\<日期>\新闻.md
  const dir = join(root, 'news', 't-ai', '2026-12-01')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, '新闻.md'), '# AI 行业 2026-12-01 新闻\n', 'utf8')
  return { file, raw: readFileSync(file, 'utf8') }
}

const movedFile = (root) => join(root, 'data', 'news-moved.json')

test('搬主题：每个主题一条例行，时间、频率、开关、补跑都照 0.4；记号写下了', () => {
  const root = tempRoot()
  try {
    const { file, raw } = seed04(root)
    const routines = engine(root)
    const back = moveNewsTopics({ routines, topicsFile: file, movedFile: movedFile(root) })
    assert.equal(back.ok, true)
    assert.equal(back.moved, 3)

    const list = routines.list(NEWS_BOT_ID)
    assert.equal(list.length, 3)
    const byTopic = Object.fromEntries(list.map((one) => [one.task, one]))
    const want = (id) => movedRoutineTask({ id, name: { 't-ai': 'AI 行业', 't-zy': '中医药', 't-ch': '查一处' }[id], want: { 't-ai': '大模型和智能体的新产品', 't-zy': '国家和本省的新规定', 't-ch': '每周一看看我们市有没有新政策' }[id] })
    // task 写完整：主题名、用户那句话、按 sidemate-news 出一期
    for (const id of ['t-ai', 't-zy', 't-ch']) {
      const task = want(id)
      assert.ok(byTopic[task], `没建 ${id} 那一条`)
      assert.ok(task.includes('AI 行业') || id !== 't-ai')
    }
    assert.ok(want('t-ai').includes('sidemate-news'))
    assert.ok(want('t-ai').includes('大模型和智能体的新产品'))
    // 时间、频率、开关、补跑
    assert.equal(byTopic[want('t-ai')].at, '09:00')
    assert.equal(byTopic[want('t-ai')].days, 'daily')
    assert.equal(byTopic[want('t-ai')].enabled, true)
    assert.equal(byTopic[want('t-ai')].catchUp, false, 'prefs 里关了补跑')
    // 0.4 的 monday 变成 [1]
    assert.deepEqual(byTopic[want('t-ch')].days, [1])
    assert.equal(byTopic[want('t-ch')].at, '08:00', '没写时间按 08:00')
    // 停用的主题：关着的例行
    assert.equal(byTopic[want('t-zy')].enabled, false)
    assert.equal(byTopic[want('t-zy')].days, 'weekdays')

    // 记号：data\news-moved.json，写搬了哪几个主题 id → 例行 id
    const mark = JSON.parse(readFileSync(movedFile(root), 'utf8'))
    assert.equal(mark.version, 1)
    assert.deepEqual(Object.keys(mark.moved).sort(), ['t-ai', 't-ch', 't-zy'])
    for (const [topicId, routineId] of Object.entries(mark.moved)) {
      assert.ok(list.some((one) => one.id === routineId), `${topicId} 记的例行 id 得真在`)
    }
    // 原来的 news.json 和 news\ 一概没动
    assert.equal(readFileSync(file, 'utf8'), raw)
    assert.equal(readFileSync(join(root, 'news', 't-ai', '2026-12-01', '新闻.md'), 'utf8'), '# AI 行业 2026-12-01 新闻\n')
    assert.deepEqual(readdirSync(join(root, 'news')), ['t-ai'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('只搬一次：记号在就不再搬', () => {
  const root = tempRoot()
  try {
    const { file } = seed04(root)
    const routines = engine(root)
    const first = moveNewsTopics({ routines, topicsFile: file, movedFile: movedFile(root) })
    assert.equal(first.moved, 3)
    const again = moveNewsTopics({ routines, topicsFile: file, movedFile: movedFile(root) })
    assert.equal(again.ok, true)
    assert.equal(again.moved, 0)
    assert.equal(routines.list(NEWS_BOT_ID).length, 3, '没再多建')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('不重复：记号丢了再搬，已经有同样 task 的例行不再建一条', () => {
  const root = tempRoot()
  try {
    const { file } = seed04(root)
    const routines = engine(root)
    moveNewsTopics({ routines, topicsFile: file, movedFile: movedFile(root) })
    rmSync(movedFile(root), { force: true })
    const back = moveNewsTopics({ routines, topicsFile: file, movedFile: movedFile(root) })
    assert.equal(back.moved, 3)
    assert.equal(routines.list(NEWS_BOT_ID).length, 3, '还是三条，没翻倍')
    // 记号重新记上，对的就是原来那几条例行
    const mark = JSON.parse(readFileSync(movedFile(root), 'utf8'))
    for (const routineId of Object.values(mark.moved)) {
      assert.ok(routines.list(NEWS_BOT_ID).some((one) => one.id === routineId))
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('一个主题都没有：不建例行，也不写记号（以后装回 0.4 订了再升上来还能搬）', () => {
  const root = tempRoot()
  try {
    const file = join(root, 'news.json')
    writeFileSync(file, JSON.stringify({ version: 2, topics: [] }), 'utf8')
    const routines = engine(root)
    const back = moveNewsTopics({ routines, topicsFile: file, movedFile: movedFile(root) })
    assert.equal(back.ok, true)
    assert.equal(back.moved, 0)
    assert.equal(routines.list(NEWS_BOT_ID).length, 0)
    assert.throws(() => readFileSync(movedFile(root), 'utf8'), /ENOENT/, '没写记号')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('0.4 的 days 写法换成例行的', () => {
  assert.equal(routineDays('daily'), 'daily')
  assert.equal(routineDays('weekdays'), 'weekdays')
  assert.deepEqual(routineDays('monday'), [1])
  assert.equal(routineDays(undefined), 'daily')
  assert.equal(routineDays('每天'), 'daily', '写错的按每天')
})

test('引擎没给全（加不了例行）：不算搬成，也不写记号', () => {
  const root = tempRoot()
  try {
    const { file } = seed04(root)
    const back = moveNewsTopics({ routines: { list: () => [] }, topicsFile: file, movedFile: movedFile(root) })
    assert.equal(back.ok, false)
    assert.throws(() => readFileSync(movedFile(root), 'utf8'), /ENOENT/, '没写记号：下次还能搬')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
