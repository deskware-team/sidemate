// 内部机器（团队自己的开发/测试机）的判断：三种情况各自成立、都不成立、SIDEMATE_INTERNAL=0 不算
import test from 'node:test'
import assert from 'node:assert/strict'
import { isInternal } from '../../app/main/internal.mjs'

const root = 'C:/data/sidemate'

test('开发环境里跑的（app.isPackaged 为 false）：算内部', () => {
  assert.equal(isInternal({ packaged: false, env: {}, root, exists: () => false }), true)
})

test('环境变量 SIDEMATE_INTERNAL=1：算内部', () => {
  assert.equal(isInternal({ packaged: true, env: { SIDEMATE_INTERNAL: '1' }, root, exists: () => false }), true)
})

test('数据根里有 .internal 文件：算内部', () => {
  const seen = []
  const one = isInternal({ packaged: true, env: {}, root, exists: (p) => { seen.push(p); return String(p).endsWith('.internal') } })
  assert.equal(one, true)
  assert.equal(seen.length, 1, '只查数据根里那一个文件')
  assert.equal(String(seen[0]).includes('.internal'), true, '查的是 .internal')
})

test('三条都不成立：不算内部（正式版 + 没设环境变量 + 没有 .internal）', () => {
  assert.equal(isInternal({ packaged: true, env: {}, root, exists: () => false }), false)
})

test('SIDEMATE_INTERNAL=0：不算内部', () => {
  assert.equal(isInternal({ packaged: true, env: { SIDEMATE_INTERNAL: '0' }, root, exists: () => false }), false)
})
