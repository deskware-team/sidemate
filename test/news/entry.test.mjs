// 数一份 0.4 新闻 .md 里「今天」「进展」两节的条目：任务窗「全部对话」里新闻那行写「N 条」。
// 纯函数（app/news/entry.mjs）。

import assert from 'node:assert/strict'
import test from 'node:test'

import { countPaperItems } from '../../app/news/entry.mjs'

const PAPER = [
  '# AI 行业 2026-11-11 新闻',
  '',
  '## 今天',
  '',
  '**第一条**',
  '',
  '内容。',
  '',
  '**第二条**',
  '',
  '**第三条**',
  '',
  '## 进展',
  '',
  '**以前那条**',
  '',
  '来源：站 [题](https://e.example/a)',
].join('\n')

test('数条数：只数「今天」「进展」两节里整行粗体的标题', () => {
  assert.equal(countPaperItems(PAPER), 4)
  assert.equal(countPaperItems('# x\n\n## 进展\n\n**一条**\n'), 1)
  assert.equal(countPaperItems('## 今天\n\n（空）\n'), 0)
})

test('数不出来：两节都没有就不给数（那一行改写时间）', () => {
  assert.equal(countPaperItems('# AI · 2026-11-11 新闻\n\n今日无新内容\n'), null)
  assert.equal(countPaperItems(''), null)
  assert.equal(countPaperItems(null), null)
})

test('整行一对粗体才算一条：句子里夹粗体的不算', () => {
  assert.equal(countPaperItems('## 今天\n\n一句里带 **粗体** 的话\n'), 0)
})

// 一期新闻第一行该是「# 主题名 YYYY-MM-DD 新闻」：模型漏了就补（12-11：打开不知道是哪个主题、哪天的）
test('标题行：漏了补上；是标题没日期换成规定的；已经对的不动；主题名里有「新闻」不再接一个', async () => {
  const { paperTitle, withPaperTitle } = await import('../../app/news/entry.mjs')
  assert.equal(paperTitle('AI 行业', '2026-12-11'), '# AI 行业 2026-12-11 新闻')
  assert.equal(paperTitle('AI 新闻早报', '2026-12-11'), '# AI 新闻早报 2026-12-11')
  assert.equal(paperTitle('', '2026-12-11'), '# 2026-12-11 新闻')
  const body = '今天动静不大。\n\n## 今天\n\n**一条**\n'
  assert.equal(withPaperTitle(body, { topic: 'AI 行业', day: '2026-12-11' }), `# AI 行业 2026-12-11 新闻\n\n${body}`)
  assert.equal(withPaperTitle('\n\n## 今天\n', { topic: 'AI 行业', day: '2026-12-11' }), '# AI 行业 2026-12-11 新闻\n\n## 今天\n')
  assert.equal(withPaperTitle('# 今日新闻\n\n正文', { topic: 'AI 行业', day: '2026-12-11' }), '# AI 行业 2026-12-11 新闻\n\n正文')
  const ok = '# AI 行业 2026-12-11 新闻\n\n正文'
  assert.equal(withPaperTitle(ok, { topic: 'AI 行业', day: '2026-12-11' }), ok)
  assert.equal(withPaperTitle('', { topic: 'AI 行业', day: '2026-12-11' }), '', '空文件不动')
})
