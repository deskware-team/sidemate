// 新闻入口在壳这头的接线：红点亮不亮的判断、「新闻订阅」菜单现读现算、
// 未读和已读、生成时记下的对话编号。全程只碰临时目录。

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { createNewsEntry, newsDotOf } from '../../app/pet/news.mjs'
import { t } from '../../app/copy/copy.mjs'
import { resetStatus, startRun } from '../../app/news/status.mjs'

// 临时目录，用完删掉
function tempRoot() {
  return mkdtempSync(join(tmpdir(), 'sidemate-pet-news-'))
}

// 造一个主题 + 它的几期新闻（照内部目录的样子摆：<low>/新闻/<主题id>/<日期>/新闻.md，条数从里面数）
function makeTopic(root, topicsFile, topic, dates, counts = {}) {
  const topics = JSON.parse(readFileSync(topicsFile, 'utf8').trim() || '{"topics":[]}').topics || []
  writeFileSync(topicsFile, JSON.stringify({ version: 1, topics: [...topics, topic] }, null, 2), 'utf8')
  for (const date of dates) {
    const dir = join(root, topic.id, date)
    mkdirSync(dir, { recursive: true })
    const count = counts[date] ?? 2
    const items = Array.from({ length: count }, (_, i) => `**第 ${i + 1} 条**\n\n来源：站 [题](https://e.example/${i})\n`)
    // 第一行标题照 runner 写的样子拼（report.title 的模板），拆当时的名字靠它
    writeFileSync(join(dir, '新闻.md'), `# ${t('report.title', { topic: topic.name, date })}\n\n## 今天\n\n${items.join('')}\n`, 'utf8')
  }
}

function entry() {
  const root = tempRoot()
  const topicsFile = join(root, 'news.json')
  writeFileSync(topicsFile, JSON.stringify({ version: 1, topics: [] }), 'utf8')
  return { root, topicsFile, news: createNewsEntry({ root, low: root, topicsFile }) }
}

test('红点：有没看的新闻才亮；正在干活的先等，活干完再亮', () => {
  assert.deepEqual(newsDotOf({ pending: true, busy: false }), { dot: true, hold: false })
  assert.deepEqual(newsDotOf({ pending: true, busy: true }), { dot: false, hold: true })
  assert.deepEqual(newsDotOf({ pending: false, busy: false }), { dot: false, hold: false })
  assert.deepEqual(newsDotOf({ pending: false, busy: true }), { dot: false, hold: false })
})

test('未读：出过一期没看过就算有；看过最新那期就没有了', () => {
  const { root, topicsFile, news } = entry()
  makeTopic(root, topicsFile, { id: 't-ai', name: 'AI 行业' }, ['2026-11-11', '2026-11-10'])
  assert.equal(news.hasUnread(), true)
  assert.deepEqual(news.latest(), { topicId: 't-ai', name: 'AI 行业', date: '2026-11-11', historyId: '' })
  news.markRead('t-ai', '2026-11-11')
  assert.equal(news.hasUnread(), false)
  assert.equal(news.latest(), null)
  // 已读写进了 data/news-read.json（就在程序数据根下）：那一天、看的那一刻
  const saved = JSON.parse(readFileSync(join(root, 'data', 'news-read.json'), 'utf8'))
  assert.equal(saved['t-ai'].date, '2026-11-11')
  assert.equal(typeof saved['t-ai'].at, 'number')
  rmSync(root, { recursive: true, force: true })
})

test('未读：空的那期、没生成成的那期不亮红点，也不算没看', () => {
  const { root, topicsFile, news } = entry()
  // 10 号那期有两条，看过了；11 号那期是空的（今日无新内容）
  makeTopic(root, topicsFile, { id: 't-ai', name: 'AI 行业' }, ['2026-11-10'])
  news.markRead('t-ai', '2026-11-10')
  const empty = join(root, 't-ai', '2026-11-11')
  mkdirSync(empty, { recursive: true })
  writeFileSync(join(empty, '新闻.md'), `# AI 行业 2026-11-11 新闻\n\n${t('newsPage.nothing')}\n`, 'utf8')
  // 12 号那期没生成成：只有文件夹，没有那页
  mkdirSync(join(root, 't-ai', '2026-11-12'), { recursive: true })
  assert.equal(news.hasUnread(), false)
  assert.equal(news.latest(), null)
  assert.equal(news.menu({ today: '2026-11-12' })[0].dot, false)
  // 一份都没看过、又只有空的：也不亮
  const other = entry()
  makeTopic(other.root, other.topicsFile, { id: 't-x', name: '空主题' }, ['2026-11-11'], { '2026-11-11': 0 })
  assert.equal(other.news.hasUnread(), false)
  rmSync(root, { recursive: true, force: true })
  rmSync(other.root, { recursive: true, force: true })
})

test('未读：同一天又生成了一期，看过第一期也照样亮红点', () => {
  const { root, topicsFile, news } = entry()
  makeTopic(root, topicsFile, { id: 't-ai', name: 'AI 行业' }, ['2026-11-11'])
  news.markRead('t-ai', '2026-11-11')
  assert.equal(news.hasUnread(), false)
  // 第二期写成的时刻比看第一期晚（文件时间往后拨一分钟，免得同一毫秒里分不出先后）
  const paper = join(root, 't-ai', '2026-11-11', '新闻.md')
  writeFileSync(paper, readFileSync(paper, 'utf8'), 'utf8')
  const later = new Date(Date.now() + 60_000)
  utimesSync(paper, later, later)
  assert.equal(news.hasUnread(), true)
  assert.equal(news.latest().date, '2026-11-11')
  assert.equal(news.menu({ today: '2026-11-11' })[0].dot, true)
  // 再看一遍：看的就是第二期，不亮了（文件时间比现在还晚也一样）
  news.markRead('t-ai', '2026-11-11')
  assert.equal(news.hasUnread(), false)
  rmSync(root, { recursive: true, force: true })
})

test('菜单：正在生成的那一天灰着写「生成中…」，不能点开', () => {
  resetStatus()
  const { root, topicsFile, news } = entry()
  makeTopic(root, topicsFile, { id: 't-ai', name: 'AI 行业', want: 'AI 行业' }, ['2026-11-11', '2026-11-10'])
  startRun('t-ai', 'AI 行业', 'now', new Date(2026, 10, 11, 8, 0).getTime())
  const days = news.menu({ today: '2026-11-11' })[0].submenu
  assert.deepEqual(days[0], { label: '今天 11-11 生成中…', enabled: false })
  assert.equal(typeof days[1].click, 'function')
  resetStatus()
  rmSync(root, { recursive: true, force: true })
})

test('菜单：日子、红点都从内部目录里现算；只写日子，不写条数', () => {
  const { root, topicsFile, news } = entry()
  makeTopic(root, topicsFile, { id: 't-ai', name: 'AI 行业' }, ['2026-11-11', '2026-11-10'], { '2026-11-11': 3, '2026-11-10': 0 })
  const items = news.menu({ today: '2026-11-11' })
  assert.equal(items.length, 3, '一个主题 + 分隔 + 管理订阅')
  assert.deepEqual([items[0].label, items[0].dot], ['AI 行业', true])
  const days = items[0].submenu
  assert.equal(days[0].label, '今天 11-11')
  assert.equal(days[1].label, '昨天 11-10')
  // 看过最新一期再算：不亮红点
  news.markRead('t-ai', '2026-11-11')
  assert.equal(news.menu({ today: '2026-11-11' })[0].dot, false)
  rmSync(root, { recursive: true, force: true })
})

test('菜单：订阅改过名，旧那几期的日子后面带当时的名字', () => {
  const { root, topicsFile, news } = entry()
  makeTopic(root, topicsFile, { id: 't-ai', name: 'AI 行业' }, ['2026-11-11', '2026-11-10'])
  // 后来用户把这张卡改成新名字：还是同一个 id、同一个文件夹，但菜单里旧那几期得带当时的名字
  const all = JSON.parse(readFileSync(topicsFile, 'utf8'))
  all.topics[0].name = '网络安全的新产品'
  writeFileSync(topicsFile, JSON.stringify(all, null, 2), 'utf8')
  const days = news.menu({ today: '2026-11-11' })[0].submenu
  assert.equal(days[0].label, '今天 11-11 · AI 行业')
  assert.equal(days[1].label, '昨天 11-10 · AI 行业')
  rmSync(root, { recursive: true, force: true })
})

test('生成时给的对话编号记下来：点开不用再翻对话记录', () => {
  const { root, topicsFile, news } = entry()
  makeTopic(root, topicsFile, { id: 't-ai', name: 'AI 行业' }, ['2026-11-11'])
  news.onGenerated({ topicId: 't-ai', date: '2026-11-11', historyId: '20261111-080000-123' })
  assert.equal(news.latest().historyId, '20261111-080000-123')
  assert.equal(news.issueOf('t-ai', '2026-11-11').historyId, '20261111-080000-123')
  // 没给编号的（比如重跑盖过一次）：空串，壳那边自己去对话记录里找
  news.onGenerated({ topicId: 't-ai', date: '2026-11-12' })
  makeTopic(root, topicsFile, { id: 't-ai', name: 'AI 行业' }, ['2026-11-12'])
  assert.equal(news.latest().historyId, '')
  rmSync(root, { recursive: true, force: true })
})

test('要打开的那一天：给足主题名和日期', () => {
  const { root, topicsFile, news } = entry()
  makeTopic(root, topicsFile, { id: 't-med', name: '中医药政策' }, ['2026-11-10'])
  assert.deepEqual(news.issueOf('t-med', '2026-11-10'), {
    topicId: 't-med', name: '中医药政策', date: '2026-11-10', historyId: '',
  })
  // 没这个主题或日期不合法：不给
  assert.equal(news.issueOf('t-没', '2026-11-10'), null)
  assert.equal(news.issueOf('t-med', ''), null)
  rmSync(root, { recursive: true, force: true })
})

test('好几个主题：各算各的未读；菜单里正在生成的那一项名字后面写「生成中」', () => {
  resetStatus()
  const { root, topicsFile, news } = entry()
  makeTopic(root, topicsFile, { id: 't-med', name: '中医药政策', want: '中医药政策' }, ['2026-11-10'])
  makeTopic(root, topicsFile, { id: 't-ai', name: 'AI 行业', want: 'AI 行业' }, ['2026-11-11'])
  assert.deepEqual(news.unread().map((one) => one.topicId).sort(), ['t-ai', 't-med'])
  startRun('t-ai', 'AI 行业', 'now')
  const labels = news.menu({ today: '2026-11-12' }).map((one) => one.label)
  assert.ok(labels.some((label) => label.startsWith('AI 行业 生成中')), labels.join(' / '))
  assert.ok(labels.some((label) => label.startsWith('中医药政策') && !label.includes('生成中')))
  resetStatus()
  rmSync(root, { recursive: true, force: true })
})
