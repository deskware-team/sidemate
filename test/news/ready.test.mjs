// 能不能生成新闻：现在联网搜索走得通（桌伴通行证或 DeepSeek 钥匙）才成（11-29：登了通行证「立即生成」也是灰的）。

import assert from 'node:assert/strict'
import test from 'node:test'
import { NOT_READY_TEXT, newsReady } from '../../app/news/ready.mjs'
import { newsView as buildNewsView } from '../../app/settings/news.mjs'

test('联网搜索走通行证或 DeepSeek：能生成', () => {
  assert.equal(newsReady({ search: 'sidepass' }).ok, true)
  assert.equal(newsReady({ search: 'deepseek' }).ok, true)
})

test('没有联网搜索：不能生成，给出该怎么做', () => {
  const ready = newsReady({ search: null })
  assert.equal(ready.ok, false)
  assert.equal(ready.code, 'Si104')
  assert.equal(ready.text, '要登录桌伴通行证或配好 DeepSeek 密钥，才能联网找新闻')
  assert.equal(ready.text, NOT_READY_TEXT)
})

test('缺参数、乱写的也算没有', () => {
  assert.equal(newsReady().ok, false)
  assert.equal(newsReady({}).ok, false)
  assert.equal(newsReady({ search: 'yes' }).ok, false)
})

test('新闻页：登着通行证（没有 DeepSeek 钥匙）不提「搜不到新闻」，「立即生成」能点', async () => {
  const { mkdtempSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'news-ready-'))
  const file = join(dir, 'news.json')
  writeFileSync(file, JSON.stringify({ topics: [{ id: 'n1', name: 'AI', want: 'AI 行业动态', at: '08:00', days: 'daily', enabled: true }] }))
  const pass = buildNewsView(file, { search: 'sidepass', hasKey: false, hasSearchTool: false, low: dir, runs: { lastRuns: {}, delivered: {} }, status: () => null })
  assert.deepEqual([pass.ready, pass.notice], [true, ''])
  const none = buildNewsView(file, { search: null, hasKey: false, hasSearchTool: false, low: dir, runs: { lastRuns: {}, delivered: {} }, status: () => null })
  assert.equal(none.ready, false)
  assert.match(none.notice, /可能搜不到新闻/)
})
