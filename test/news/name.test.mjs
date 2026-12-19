// 新闻主题的名字：本地规则立刻给一个（0.4 主题搬家还在用）。
import assert from 'node:assert/strict'
import test from 'node:test'

import { localName } from '../../app/news/name.mjs'

test('本地规则：取第一个逗号前那段，去掉开头结尾的套话和「的」，最多 8 个字', () => {
  assert.equal(localName('网络安全的新产品'), '网络安全新产品')
  assert.equal(localName('我想看新能源车和动力电池的消息，挑五条要紧的'), '新能源车动力电池')
  assert.equal(localName('关注中医药政策的新闻'), '中医药政策')
  assert.equal(localName('AI 行业：大模型'), 'AI行业：大模型', '超过 8 个字先去空格')
  assert.equal(localName('AI 行业'), 'AI 行业', '不超过就不动')
  assert.equal(localName('一二三四五六七八九十'), '一二三四五六七八')
  assert.equal(localName(''), '')
  // 名字里不能当路径的字符去掉
  assert.equal(localName('a/b:c'), 'abc')
})
