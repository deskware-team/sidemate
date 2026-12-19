// 名字的规矩（app/bots/name.mjs）：页面和主进程共用的一套。
// 长度按字算（一个表情算 1 个字），重名不看首尾空格、全角半角、大小写。

import assert from 'node:assert/strict'
import test from 'node:test'
import { NAME_MAX, flatName, nameChars, nameIssue, nameKey, nameLength, sameName } from '../../app/bots/name.mjs'

test('名字有几个字：按字形簇算，一个表情算 1 个字', () => {
  assert.equal(NAME_MAX, 12)
  assert.equal(nameLength('👋'.repeat(12)), 12, '12 个表情是 12 个字')
  assert.equal(nameChars('👋').length, 1)
  assert.equal(nameLength('周报助手'), 4)
  assert.equal(nameLength('a👋b'), 3)
})

test('名字压成一行：中间的空白并成一个、去首尾', () => {
  assert.equal(flatName('  周报  助手 '), '周报 助手')
  assert.equal(flatName('　周报　'), '周报', '全角空格也算空白')
})

test('算重名：去首尾空格、全角半角、大小写一样都算同一个', () => {
  assert.equal(nameKey(' 新闻 '), nameKey('新闻'))
  assert.equal(nameKey('ＡＢＣ'), nameKey('abc'))
  assert.equal(sameName('周报', '周报'), true)
  assert.equal(sameName('周报', '周报助手'), false)
})

test('名字有没有问题：空、超长、重名', () => {
  assert.equal(nameIssue('', { taken: [] }), 'empty')
  assert.equal(nameIssue('   ', { taken: [] }), 'empty')
  assert.equal(nameIssue('周报助手这个名字真的太长了吧', { taken: [] }), 'long')
  assert.equal(nameIssue('周报', { taken: ['周报'] }), 'taken')
  assert.equal(nameIssue(' 周报 ', { taken: ['周报'] }), 'taken')
  assert.equal(nameIssue('周报', { taken: ['周报助手'] }), '')
})
