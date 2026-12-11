// 0.4 新闻主题存取：读、默认、路径、整页的设置。0.5 里 0.4 的新闻后台停了，
// 这份只管升级搬家（./migrate.test.mjs）和列以前的那几期要读的东西。全程只碰临时目录。

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  DEFAULT_AT,
  DEFAULT_DAYS,
  issueDates,
  issueDir,
  loadNewsPrefs,
  loadTopics,
  normalizeTopic,
  TOPICS_VERSION,
  saveTopics,
  topicDir,
} from '../../app/news/topics.mjs'

// 临时目录，用完删掉。
function tempRoot() {
  return mkdtempSync(join(tmpdir(), 'sidemate-news-'))
}

function baseInput(overrides = {}) {
  return {
    name: '科技早报',
    want: 'AI 和硬件的新消息',
    ...overrides,
  }
}

// 造一个主题（0.4 的清单里存的就是这样的）。
function mkTopic(overrides = {}) {
  const src = baseInput(overrides)
  // nameOf 跟 want 一致：名字是照这句话起好的（不然读的时候按本地规则重起）
  return normalizeTopic({ nameOf: src.want, ...src, id: 't-' + (src.name || 'x') })
}

test('名字跟着那句话：nameOf 对不上（含老数据没有这一项）就按本地规则重起，对得上就留着', () => {
  assert.equal(normalizeTopic({ name: 'AI 行业', want: '网络安全的新产品' }).name, '网络安全新产品')
  assert.equal(normalizeTopic({ name: 'AI 行业', nameOf: '大模型', want: '网络安全的新产品' }).name, '网络安全新产品')
  assert.equal(normalizeTopic({ name: '安全新品', nameOf: '网络安全的新产品', want: '网络安全的新产品' }).name, '安全新品')
  // 那句话空着：名字不动
  assert.equal(normalizeTopic({ name: '旧名字', want: '' }).name, '旧名字')
})

test('名字是用户自己改的：那句话换了也不自动重起', () => {
  const one = normalizeTopic({ name: '安全新品', nameBy: 'user', nameOf: '', want: '网络安全的新产品' })
  assert.equal(one.name, '安全新品')
  assert.equal(one.nameBy, 'user')
  // 那句话换了：还是用户起的那个
  const two = normalizeTopic({ name: '安全新品', nameBy: 'user', nameOf: '', want: '完全换了的一句话' })
  assert.equal(two.name, '安全新品')
  assert.equal(two.nameBy, 'user')
  // 没写 nameBy 的老数据：还是自动的
  assert.equal(normalizeTopic({ name: '安全新品', nameOf: '旧的那句', want: '网络安全的新产品' }).name, '网络安全新产品')
  assert.equal(normalizeTopic({ name: '安全新品', want: '网络安全的新产品' }).nameBy, 'auto')
})

test('老主题里带过的来源、output 读到就丢掉，不报错', () => {
  assert.equal(normalizeTopic(baseInput({ output: 'docx' })).output, undefined)
  const loaded = normalizeTopic({ id: 't-old', name: '老主题', want: 'x', sources: { search: true, rss: [{ url: 'https://a.example.com/rss' }], mcp: [] } })
  assert.equal(loaded.sources, undefined)
})

test('新主题的默认值', () => {
  const topic = mkTopic({ name: '财经', want: '市场动态' })
  assert.equal(topic.at, DEFAULT_AT)
  assert.equal(topic.at, '08:00')
  assert.equal(topic.enabled, true)
  assert.ok(topic.createdAt)
  // 时间写错的按默认来（搬家时这一条照样能搬）
  assert.equal(normalizeTopic({ name: 'a', want: 'x', at: '25:00' }).at, '08:00')
})

test('存和读主题清单', () => {
  const root = tempRoot()
  try {
    const file = join(root, 'topics.json')
    const topic = mkTopic()
    saveTopics(file, [topic])
    const loaded = loadTopics(file)
    assert.equal(loaded.length, 1)
    assert.equal(loaded[0].name, '科技早报')
    assert.equal(loaded[0].id, topic.id)
    assert.equal(loaded[0].sources, undefined)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// ————————————————— 0.4 升级：0.3 的几个主题原样留着 —————————————————

// 0.3 写的清单（version 1）：两个主题，各有名字和想看什么
function oldTopics() {
  return [
    { id: 't-ai', name: 'AI 行业', want: '大模型和智能体的新产品', at: '09:00', days: 'daily', permission: 'deny', enabled: true },
    { id: 't-zy', name: '中医药', want: '国家和本省的新规定', at: '07:30', days: 'weekdays', permission: 'allow', enabled: false },
  ]
}

test('读清单：0.3 的几个主题都留着，那句话写成「名字：想看什么」，名字用原来的；原来的备份成 bak-0.4', () => {
  const root = tempRoot()
  try {
    const file = join(root, 'news.json')
    const raw = { version: 1, topics: oldTopics(), prefs: { catchUp: false, notify: true } }
    writeFileSync(file, JSON.stringify(raw), 'utf8')
    const loaded = loadTopics(file)
    assert.equal(loaded.length, 2, '两个都在')
    assert.deepEqual(loaded.map((one) => one.want), ['AI 行业：大模型和智能体的新产品', '中医药：国家和本省的新规定'])
    assert.deepEqual(loaded.map((one) => one.name), ['AI 行业', '中医药'])
    assert.deepEqual(loaded.map((one) => one.nameOf), loaded.map((one) => one.want), '名字是照新那句话的，不用再总结')
    // 时间、频率、开关、权限各自原样
    assert.deepEqual(loaded.map((one) => [one.at, one.days, one.enabled, one.permission]), [['09:00', 'daily', true, 'deny'], ['07:30', 'weekdays', false, 'allow']])
    // 写回成新的版本，prefs 还在
    const after = JSON.parse(readFileSync(file, 'utf8'))
    assert.equal(after.version, TOPICS_VERSION)
    assert.equal(after.topics.length, 2)
    assert.equal(after.prefs.catchUp, false)
    // 原来的清单备份了
    const backup = join(root, 'news.json.bak-0.4')
    assert.equal(JSON.parse(readFileSync(backup, 'utf8')).topics[0].want, '大模型和智能体的新产品')
    // 再读一遍：不再拼第二次
    assert.equal(loadTopics(file)[0].want, 'AI 行业：大模型和智能体的新产品')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('读清单：0.4 测试版合并过的（bak-0.4 已经在）：不拼名字，名字按那句话重起', () => {
  const root = tempRoot()
  try {
    const file = join(root, 'news.json')
    writeFileSync(join(root, 'news.json.bak-0.4'), JSON.stringify({ version: 1, topics: oldTopics() }), 'utf8')
    // 测试版合并后用户又把那句话改了，名字还是 0.3 留下的
    writeFileSync(file, JSON.stringify({ version: 1, topics: [{ id: 't-ai', name: 'AI 行业', want: '网络安全的新产品', at: '08:30', permission: 'allow', enabled: true }] }), 'utf8')
    const loaded = loadTopics(file)
    assert.equal(loaded.length, 1)
    assert.equal(loaded[0].want, '网络安全的新产品', '那句话不动')
    assert.equal(loaded[0].name, '网络安全新产品', '名字照那句话重起（本地规则）')
    assert.equal(loaded[0].id, 't-ai', 'id 不变：已经生成的那几期还在原来的文件夹')
    assert.equal(JSON.parse(readFileSync(join(root, 'news.json.bak-0.4'), 'utf8')).topics.length, 2, '备份没被盖掉')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('读清单：老文件里只有一个主题、也没有 bak-0.4：分不清是不是用户改过的，不拼名字，名字按那句话重起', () => {
  const root = tempRoot()
  try {
    const file = join(root, 'news.json')
    // 11-26 真机上碰到过：0.3 只订了一个，0.4 测试版里把那句话改成了别的，名字还是 0.3 的
    writeFileSync(file, JSON.stringify({ version: 1, topics: [{ id: 't-ai', name: 'AI 行业', want: '网络安全的新产品', at: '08:30', permission: 'allow', enabled: true }] }), 'utf8')
    const loaded = loadTopics(file)
    assert.equal(loaded[0].want, '网络安全的新产品', '那句话不动')
    assert.equal(loaded[0].name, '网络安全新产品')
    assert.equal(existsSync(join(root, 'news.json.bak-0.4')), false, '没改写就不备份')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('读清单：新版本写的（version 2）原样读，不当老数据再拼', () => {
  const root = tempRoot()
  try {
    const file = join(root, 'news.json')
    const topics = [normalizeTopic({ id: 't-a', name: '甲', nameOf: '甲：甲的事', want: '甲：甲的事' })]
    saveTopics(file, topics)
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).version, TOPICS_VERSION)
    assert.equal(loadTopics(file)[0].want, '甲：甲的事')
    assert.equal(existsSync(join(root, 'news.json.bak-0.4')), false, '新版本不备份')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('坏文件当空清单', () => {
  const root = tempRoot()
  try {
    const file = join(root, 'topics.json')
    writeFileSync(file, '{ 这不是 json', 'utf8')
    assert.deepEqual(loadTopics(file), [])
    assert.deepEqual(loadTopics(join(root, '没有这个文件.json')), [])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('主题目录和每期的目录：都在桌伴数据目录下，按主题 id 分文件夹', () => {
  const root = tempRoot()
  try {
    const topic = mkTopic()
    assert.equal(topicDir(root, topic), join(root, topic.id))
    assert.equal(issueDir(root, topic, '2026-11-12'), join(root, topic.id, '2026-11-12'))

    mkdirSync(issueDir(root, topic, '2026-11-10'), { recursive: true })
    mkdirSync(issueDir(root, topic, '2026-11-12'), { recursive: true })
    mkdirSync(join(topicDir(root, topic), '2026-13-99'), { recursive: true })
    mkdirSync(join(topicDir(root, topic), '随便一个'), { recursive: true })

    const dates = issueDates(root, topic)
    assert.deepEqual(dates, ['2026-11-12', '2026-11-10'])
    // 没有目录的时候给空数组。
    assert.deepEqual(issueDates(root, { id: 't-没有的' }), [])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('频率：缺省是每天，旧文件里没有这一项也当每天；写错的按每天', () => {
  assert.equal(normalizeTopic(baseInput()).days, DEFAULT_DAYS)
  assert.equal(normalizeTopic(baseInput({ days: 'weekdays' })).days, 'weekdays')
  assert.equal(normalizeTopic(baseInput({ days: 'monday' })).days, 'monday')

  const root = tempRoot()
  try {
    const file = join(root, '新闻.json')
    writeFileSync(file, JSON.stringify({ version: 1, topics: [{ id: 't-old', name: '老主题', want: 'x', sources: { search: true }, at: '08:00' }] }), 'utf8')
    const list = loadTopics(file)
    assert.equal(list.length, 1)
    assert.equal(list[0].days, 'daily')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('整页的设置：缺省是错过补一份、好了说一声；老文件里带过的 output 读到就忽略', () => {
  const root = tempRoot()
  try {
    const file = join(root, '新闻.json')
    assert.deepEqual(loadNewsPrefs(file), { catchUp: true, notify: true, permission: 'deny' })

    // 老文件里带过的 output（交成什么）不再用，读进来不报错也不带出去
    writeFileSync(file, JSON.stringify({ version: 1, topics: [], prefs: { output: 'docx', catchUp: true, notify: true } }), 'utf8')
    assert.deepEqual(loadNewsPrefs(file), { catchUp: true, notify: true, permission: 'deny' })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
