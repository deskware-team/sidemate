// 新闻入口的纯逻辑：日子标签、条数、已读、未读、「新闻订阅」菜单模板。全程只碰临时目录。

import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  MENU_DAYS,
  countPaperItems,
  dayLabel,
  markNewsRead,
  newsMenuTemplate,
  readNewsRead,
  unreadDate,
  unreadTopics,
} from '../../app/news/entry.mjs'

// 临时目录，用完删掉
function tempDir() {
  return mkdtempSync(join(tmpdir(), 'sidemate-news-entry-'))
}

// 一份排好的新闻 .md（runner 那边 layoutPaper 的样子）
const PAPER = `# AI 行业 · 2026-11-11 新闻

今天的事不少。

## 今天

**新模型发布**

来源：站点 [原标题](https://a.example/1)

**价格降了一半**

来源：站点 [原标题](https://a.example/2)
来源：站点 [原标题](https://a.example/3)

## 进展

**征求意见有了新进展**

来源：站点 [原标题](https://a.example/4)

共参考 4 个来源
`

test('日子标签：今天、昨天、更早的只写月日', () => {
  assert.equal(dayLabel('2026-11-11', '2026-11-11'), '今天 11-11')
  assert.equal(dayLabel('2026-11-10', '2026-11-11'), '昨天 11-10')
  assert.equal(dayLabel('2026-11-09', '2026-11-11'), '11-09')
  // 跨月：10-31 是 11-01 的昨天
  assert.equal(dayLabel('2026-10-31', '2026-11-01'), '昨天 10-31')
  assert.equal(dayLabel('2026-11-25', '2026-11-11'), '11-25')
  // 今天没给：都当更早的写
  assert.equal(dayLabel('2026-11-11', ''), '11-11')
})

test('数条数：只数「今天」「进展」两节里整行粗体的标题', () => {
  assert.equal(countPaperItems(PAPER), 3)
  // 只有「进展」一节
  assert.equal(countPaperItems('# x\n\n## 进展\n\n**一条**\n'), 1)
  // 节里一条都没有
  assert.equal(countPaperItems('## 今天\n\n（空）\n'), 0)
})

test('数不出来：两节都没有就不给数（菜单里不写条数）', () => {
  // 「今日无新内容」那份长这样
  assert.equal(countPaperItems('# AI · 2026-11-11 新闻\n\n今日无新内容\n'), null)
  assert.equal(countPaperItems(''), null)
  assert.equal(countPaperItems(null), null)
  // 粗体不是整行（比如正文里带的）不算一条
  assert.equal(countPaperItems('## 今天\n\n一句里带 **粗体** 的话\n'), 0)
})

test('已读文件：读出来只留 合法id: 合法日期（老文件只记日子：那天整天算看过）', () => {
  const dir = tempDir()
  const file = join(dir, '新闻-已读.json')
  writeFileSync(file, JSON.stringify({
    't-ai': '2026-11-10',
    't-new': { date: '2026-11-11', at: 1000 },
    bad: '不是日期',
    't-x': 123,
    't-y': { date: '坏的', at: 1 },
    '': '2026-11-10',
  }), 'utf8')
  assert.deepEqual(readNewsRead(file), { 't-ai': { date: '2026-11-10', at: Infinity }, 't-new': { date: '2026-11-11', at: 1000 } })
  // 坏了的文件当什么都没看过
  writeFileSync(file, '{oops', 'utf8')
  assert.deepEqual(readNewsRead(file), {})
  assert.deepEqual(readNewsRead(join(dir, '没有.json')), {})
  rmSync(dir, { recursive: true, force: true })
})

test('已读文件：看过一份就把那个主题推到那一天、那一刻；老的只记日子的照旧写日子', () => {
  const dir = tempDir()
  const file = join(dir, '新闻-已读.json')
  writeFileSync(file, JSON.stringify({ 't-old': '2026-11-01' }), 'utf8')
  markNewsRead(file, 't-ai', '2026-11-11', 5000)
  markNewsRead(file, 't-med', '2026-11-10', 6000)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), {
    't-old': '2026-11-01',
    't-ai': { date: '2026-11-11', at: 5000 },
    't-med': { date: '2026-11-10', at: 6000 },
  })
  // 再看旧的一份：日期不往回退由调用方管，这里只按写的来
  markNewsRead(file, 't-ai', '2026-11-09', 7000)
  assert.deepEqual(readNewsRead(file)['t-ai'], { date: '2026-11-09', at: 7000 })
  // 日期不合法就不动
  markNewsRead(file, 't-ai', '11-11')
  assert.equal(readNewsRead(file)['t-ai'].date, '2026-11-09')
  // 不给时刻就记现在
  const before = Date.now()
  markNewsRead(file, 't-now', '2026-11-12')
  assert.ok(readNewsRead(file)['t-now'].at >= before)
  rmSync(dir, { recursive: true, force: true })
})

test('未读：空的、没生成成的那期不算没看，也不亮红点', () => {
  const papers = {
    '2026-11-12': { at: 300, items: 0 },
    '2026-11-11': null,
    '2026-11-10': { at: 100, items: 2 },
  }
  const paperOf = (date) => papers[date]
  const dates = ['2026-11-12', '2026-11-11', '2026-11-10']
  // 10 号那期看过了：后面空的、没生成成的都不算新的
  assert.equal(unreadDate(dates, { date: '2026-11-10', at: 150 }, paperOf), null)
  // 10 号那期没看过：红点给它，不给空的那份
  assert.equal(unreadDate(dates, { date: '2026-11-09', at: 0 }, paperOf), '2026-11-10')
  assert.equal(unreadDate(dates, undefined, paperOf), '2026-11-10')
  // 只有空的：什么都不算
  assert.equal(unreadDate(['2026-11-12'], undefined, paperOf), null)
})

test('未读：同一天又出了一期，比看的时候晚就算新的', () => {
  const paperOf = () => ({ at: 2000, items: 3 })
  // 看第一期在 1000，第二期 2000 写成：又算没看
  assert.equal(unreadDate(['2026-11-12'], { date: '2026-11-12', at: 1000 }, paperOf), '2026-11-12')
  // 看过第二期（3000）：不算了
  assert.equal(unreadDate(['2026-11-12'], { date: '2026-11-12', at: 3000 }, paperOf), null)
  // 老文件只记了那一天：那天整天都算看过
  assert.equal(unreadDate(['2026-11-12'], '2026-11-12', paperOf), null)
  // 主题层面也一样
  const topics = [{ id: 't-ai', name: 'AI 行业' }]
  const read = { 't-ai': { date: '2026-11-12', at: 1000 } }
  assert.deepEqual(unreadTopics({ topics, datesOf: () => ['2026-11-12'], read, paperOf: (topic, date) => paperOf(date) }), [
    { topicId: 't-ai', name: 'AI 行业', date: '2026-11-12' },
  ])
})

test('未读：有比「最后看过」新的期就有未读', () => {
  assert.equal(unreadDate(['2026-11-11', '2026-11-10'], '2026-11-10'), '2026-11-11')
  assert.equal(unreadDate(['2026-11-11', '2026-11-10'], '2026-11-11'), null)
  // 没记过已读：最早那份也算没看过，红点给最新那份
  assert.equal(unreadDate(['2026-11-11', '2026-11-10'], undefined), '2026-11-11')
  // 乱序给进来也能找
  assert.equal(unreadDate(['2026-11-10', '2026-11-12'], '2026-11-11'), '2026-11-12')
})

test('有未读的主题：按没看到的日期从新到旧排', () => {
  const topics = [
    { id: 't-old', name: '旧主题' },
    { id: 't-ai', name: 'AI 行业' },
    { id: 't-med', name: '中医药政策' },
    { id: '', name: '坏的' },
  ]
  const datesOf = (topic) => ({
    't-old': ['2026-11-08'],
    't-ai': ['2026-11-11', '2026-11-10'],
    't-med': ['2026-11-11'],
  }[topic.id] ?? [])
  const read = { 't-ai': '2026-11-10', 't-med': '2026-11-11' }
  assert.deepEqual(unreadTopics({ topics, datesOf, read }), [
    { topicId: 't-ai', name: 'AI 行业', date: '2026-11-11' },
    { topicId: 't-old', name: '旧主题', date: '2026-11-08' },
  ])
  // 都看过了：空
  assert.deepEqual(unreadTopics({ topics, datesOf, read: { 't-old': '2026-11-08', 't-ai': '2026-11-11', 't-med': '2026-11-11' } }), [])
})

test('菜单：一个主题都没有时只有「添加主题…」', () => {
  const calls = []
  const items = newsMenuTemplate({ topics: [], datesOf: () => [], onManage: () => calls.push('manage') })
  assert.equal(items.length, 1)
  assert.equal(items[0].label, '添加主题…')
  items[0].click()
  assert.deepEqual(calls, ['manage'])
})

test('菜单（11-28）：每个主题一项，有未读的标红点（dot，不写「● 新」），最后是「管理订阅…」；主题里按天（只写日子，不写条数）', () => {
  const opened = []
  const managed = []
  const items = newsMenuTemplate({
    topics: [
      { id: 't-ai', name: 'AI 行业' },
      { id: 't-med', name: '中医药政策' },
    ],
    datesOf: (topic) => (topic.id === 't-ai' ? ['2026-11-11', '2026-11-10', '2026-11-09'] : ['2026-11-11']),
    read: { 't-ai': '2026-11-10', 't-med': '2026-11-11' },
    today: '2026-11-11',
    onOpenIssue: (topicId, date) => opened.push([topicId, date]),
    onManage: () => managed.push(1),
  })
  assert.deepEqual(items.slice(0, 2).map((one) => [one.label, one.dot]), [['AI 行业', true], ['中医药政策', false]])
  assert.equal(items[2].type, 'separator')
  assert.equal(items[3].label, '管理订阅…')
  items[3].click()
  assert.deepEqual(managed, [1])
  const days = items[0].submenu
  assert.deepEqual(days.map((one) => one.label), ['今天 11-11', '昨天 11-10', '11-09'], '不到 5 期没有「更多…」，也不再有管理订阅')
  days[0].click()
  assert.deepEqual(opened, [['t-ai', '2026-11-11']])
})

test('菜单：一份都没有的主题子菜单里只有一项灰的「无新闻」', () => {
  const items = newsMenuTemplate({
    topics: [{ id: 't-new', name: '新主题' }],
    datesOf: () => [],
    read: {},
    today: '2026-11-11',
  })
  assert.deepEqual(items[0].submenu, [{ label: '无新闻', enabled: false }])
  assert.equal(items[0].dot, false)
})

test('菜单（11-28）：每个主题最多列最近 5 期，更早的还有就加「更多…」，点了交给 onMore(主题 id)', () => {
  const dates = Array.from({ length: 9 }, (_, i) => `2026-11-${String(11 - i).padStart(2, '0')}`)
  const more = []
  const items = newsMenuTemplate({
    topics: [{ id: 't-ai', name: 'AI 行业' }],
    datesOf: () => dates,
    read: {},
    today: '2026-11-11',
    onMore: (id) => more.push(id),
  })
  assert.equal(MENU_DAYS, 5)
  const sub = items[0].submenu
  assert.deepEqual(sub.slice(0, MENU_DAYS).map((one) => one.label), ['今天 11-11', '昨天 11-10', '11-09', '11-08', '11-07'])
  assert.equal(sub[MENU_DAYS].type, 'separator')
  assert.equal(sub[MENU_DAYS + 1].label, '更多…')
  sub[MENU_DAYS + 1].click()
  assert.deepEqual(more, ['t-ai'])
  // 正好 5 期：没有「更多…」
  const five = newsMenuTemplate({ topics: [{ id: 't-ai', name: 'AI 行业' }], datesOf: () => dates.slice(0, 5), today: '2026-11-11' })
  assert.equal(five[0].submenu.length, 5)
})

test('菜单：正在生成的主题名字后面写「生成中」，这时不亮红点', () => {
  const items = newsMenuTemplate({ topics: [{ id: 't-ai', name: 'AI 行业' }], datesOf: () => ['2026-11-11'], read: {}, today: '2026-11-11', busyId: 't-ai' })
  assert.deepEqual([items[0].label, items[0].dot], ['AI 行业 生成中', false])
})

test('菜单：正在生成的那一天灰着写「生成中…」，点不开半成品；别的天照旧能点', () => {
  const opened = []
  const items = newsMenuTemplate({
    topics: [{ id: 't-ai', name: 'AI 行业' }, { id: 't-med', name: '中医药政策' }],
    datesOf: () => ['2026-11-11', '2026-11-10'],
    read: {},
    today: '2026-11-11',
    busyId: 't-ai',
    busyDate: '2026-11-11',
    onOpenIssue: (topicId, date) => opened.push([topicId, date]),
  })
  const days = items[0].submenu
  assert.deepEqual(days[0], { label: '今天 11-11 生成中…', enabled: false })
  days[1].click()
  assert.deepEqual(opened, [['t-ai', '2026-11-10']])
  // 不在生成的主题：同一天照旧能点
  assert.equal(items[1].submenu[0].label, '今天 11-11')
  assert.equal(typeof items[1].submenu[0].click, 'function')
})

test('菜单：红点照那一期那页算，空的那期不亮', () => {
  const items = newsMenuTemplate({
    topics: [{ id: 't-ai', name: 'AI 行业' }],
    datesOf: () => ['2026-11-11'],
    paperOf: () => ({ at: 100, items: 0 }),
    read: {},
    today: '2026-11-11',
  })
  assert.equal(items[0].dot, false)
  // 空的那期照旧列着、能点（点开看到「今日无新内容」）
  assert.equal(typeof items[0].submenu[0].click, 'function')
})
test('菜单：错过的那几天也在列表里，写明「未生成：桌伴未运行」', () => {
  const items = newsMenuTemplate({
    topics: [{ id: 't-ai', name: 'AI 行业' }],
    datesOf: () => ['2026-11-11'],
    missedOf: () => ['2026-11-10', '2026-11-09'],
    read: {},
    today: '2026-11-11',
  })
  const days = items[0].submenu
  assert.equal(days[0].label, '今天 11-11')
  assert.equal(days[1].label, '昨天 11-10 未生成：桌伴未运行')
  assert.equal(days[2].label, '11-09 未生成：桌伴未运行')
})

test('菜单：只是错过、没生成的那天是灰的、点了没反应', () => {
  const opened = []
  const items = newsMenuTemplate({
    topics: [{ id: 't-ai', name: 'AI 行业' }],
    datesOf: () => ['2026-11-11'],
    missedOf: () => ['2026-11-10'],
    read: {},
    today: '2026-11-11',
    onOpenIssue: (topicId, date) => opened.push([topicId, date]),
  })
  const days = items[0].submenu
  const missedDay = days[1]
  assert.equal(missedDay.enabled, false)
  assert.equal(typeof missedDay.click, 'undefined')
  // 正常出的那天照旧能点
  assert.equal(days[0].enabled, undefined)
  days[0].click()
  assert.deepEqual(opened, [['t-ai', '2026-11-11']])
})

test('菜单：既出过又记着错过的那天照旧能点', () => {
  const opened = []
  const items = newsMenuTemplate({
    topics: [{ id: 't-ai', name: 'AI 行业' }],
    datesOf: () => ['2026-11-10'],
    missedOf: () => ['2026-11-10'],
    read: {},
    today: '2026-11-11',
    onOpenIssue: (topicId, date) => opened.push([topicId, date]),
  })
  const days = items[0].submenu
  assert.equal(days[0].label, '昨天 11-10')
  assert.notEqual(days[0].enabled, false)
  days[0].click()
  assert.deepEqual(opened, [['t-ai', '2026-11-10']])
})

test('菜单：那期生成时的名字跟现在一样、或不知道，都照旧只写日期', () => {
  const items = newsMenuTemplate({
    topics: [{ id: 't-ai', name: 'AI 行业' }],
    datesOf: () => ['2026-11-25', '2026-11-24'],
    // 名字跟现在一样、不知道（null / 空串）
    nameOf: (topic, date) => ({ '2026-11-25': 'AI 行业', '2026-11-24': null }[date] ?? ''),
    read: {},
    today: '2026-12-01',
  })
  assert.deepEqual(items[0].submenu.slice(0, 2).map((one) => one.label), ['11-25', '11-24'])
})

test('菜单：改过名字的那几期写「日期 · 当时的名字」，错过的那几天照旧不带', () => {
  const opened = []
  const items = newsMenuTemplate({
    topics: [{ id: 't-net', name: '网络安全的新产品' }],
    datesOf: () => ['2026-11-25', '2026-11-24', '2026-11-23'],
    missedOf: () => ['2026-11-22'],
    // 当时的名字：11-25 旧名字、11-23 跟现在一样；11-22 只是错过，不该报名字
    nameOf: (topic, date) => ({ '2026-11-25': 'AI 行业', '2026-11-23': '网络安全的新产品', '2026-11-22': 'AI 行业' }[date] ?? ''),
    read: {},
    today: '2026-12-01',
    onOpenIssue: (topicId, date) => opened.push([topicId, date]),
  })
  const days = items[0].submenu
  assert.equal(days[0].label, '11-25 · AI 行业')
  assert.equal(days[1].label, '11-24')
  assert.equal(days[2].label, '11-23')
  assert.equal(days[3].label, '11-22 未生成：桌伴未运行')
  assert.equal(days[3].enabled, false)
  // 带名字的那天照旧能点
  days[0].click()
  assert.deepEqual(opened, [['t-net', '2026-11-25']])
})
