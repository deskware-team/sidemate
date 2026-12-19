// 检索范围（app/files/scopes.mjs）：存、删、恢复默认；范围太大（盘根、系统目录、整个用户目录）不给加。

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { addFindScope, loadFindScopes, removeFindScope, resetFindScopes, scopeRows } from '../../app/files/scopes.mjs'

const roots = []
after(() => { for (const dir of roots) rmSync(dir, { recursive: true, force: true }) })

function lab() {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-scopes-'))
  roots.push(dir)
  const file = join(dir, 'ability.json')
  const scope = join(dir, '材料')
  mkdirSync(scope, { recursive: true })
  return { file, scope }
}

test('加一个：存进 ability.json 的 findScopes；同一个不重复加', () => {
  const { file, scope } = lab()
  const got = addFindScope(file, scope)
  assert.equal(got.ok, true, JSON.stringify(got))
  assert.deepEqual(loadFindScopes(file), [scope])
  const again = addFindScope(file, scope.toUpperCase())
  assert.equal(again.ok, true)
  assert.deepEqual(loadFindScopes(file).length, 1)
})

test('范围太大不给加：盘根、系统目录、整个用户目录', () => {
  const { file } = lab()
  for (const one of ['C:\\', 'C:\\Windows', 'C:\\Program Files', 'C:\\ProgramData', 'C:\\Users']) {
    const got = addFindScope(file, one)
    assert.equal(got.ok, false, one)
    assert.equal(got.why, 'common.tooBroad', one)
  }
  assert.deepEqual(loadFindScopes(file), [], '一个都没存进去')
})

test('恢复默认：范围回到默认那几个', () => {
  const { file, scope } = lab()
  addFindScope(file, scope)
  resetFindScopes(file, ['C:\\Users\\u\\Documents', 'C:\\Users\\u\\Desktop'])
  assert.deepEqual(loadFindScopes(file), ['C:\\Users\\u\\Documents', 'C:\\Users\\u\\Desktop'])
  // 删一个
  removeFindScope(file, 'C:\\Users\\u\\Documents')
  assert.deepEqual(loadFindScopes(file), ['C:\\Users\\u\\Desktop'])
})

test('界面上的一行：短名 + 全路径', () => {
  const rows = scopeRows(['C:\\Users\\u\\Documents'], { 'c:\\users\\u\\documents': '文档' })
  assert.deepEqual(rows, [{ path: 'C:\\Users\\u\\Documents', name: '文档' }])
})
