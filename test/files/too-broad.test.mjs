// 范围太大不给加（app/files/too-broad.mjs）：盘根、系统目录、整个用户目录都拦；
// 里面具体的那一层放行。

import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import test from 'node:test'
import { tooBroad } from '../../app/files/too-broad.mjs'

const HOME = 'C:\\Users\\u'

test('盘根：都拦', () => {
  for (const one of ['C:\\', 'D:\\', 'c:/', 'C:', 'D:/']) {
    assert.equal(tooBroad(one, { home: HOME }), true, one)
  }
})

test('系统目录：拦（连它底下的也拦）', () => {
  for (const one of ['C:\\Windows', 'C:\\Windows\\System32', 'C:\\Program Files', 'C:\\Program Files (x86)', 'C:\\ProgramData']) {
    assert.equal(tooBroad(one, { home: HOME }), true, one)
  }
})

test('整个用户目录：拦', () => {
  for (const one of ['C:\\Users', 'C:\\Users\\u']) {
    assert.equal(tooBroad(one, { home: HOME }), true, one)
  }
})

test('里面具体的那一层：放行', () => {
  for (const one of ['C:\\Users\\u\\Documents', 'C:\\Users\\u\\Desktop\\项目', 'D:\\合同', 'D:\\项目\\2026', '\\\\nas\\share\\财务']) {
    assert.equal(tooBroad(one, { home: HOME }), false, one)
  }
})

test('用户自己的家目录：拦；它底下的：放行', () => {
  assert.equal(tooBroad(HOME, { home: HOME }), true)
  assert.equal(tooBroad('C:\\Users\\u\\Documents', { home: HOME }), false)
  assert.equal(tooBroad(homedir(), {}), true, '不给 home 时按本机用户目录算')
})
