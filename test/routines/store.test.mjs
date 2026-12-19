// 存例行的两个文件：坏了怎么办、改名被占着、往期文件只留最近的一部分。

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { appendRun, readRoutines, readRunRows, renameWithRetry, runsFile, writeRoutines } from '../../app/routines/store.mjs'

function makeDir() {
  return mkdtempSync(join(tmpdir(), 'sidemate-store-'))
}

test('writeRoutines / readRoutines：存得回来', () => {
  const dir = makeDir()
  try {
    writeRoutines(dir, { routines: [{ id: 'r_1' }], lastRuns: { r_1: 123 } })
    const state = readRoutines(dir)
    assert.equal(state.routines.length, 1)
    assert.equal(state.lastRuns.r_1, 123)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('routines.json 没有：就是还没有例行', () => {
  const dir = makeDir()
  try {
    assert.deepEqual(readRoutines(dir), { routines: [], lastRuns: {} })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('routines.json 坏了：改名留底再当空的', () => {
  const dir = makeDir()
  try {
    writeFileSync(join(dir, 'routines.json'), '{"routines": [{"id": "r_1"')
    const state = readRoutines(dir)
    assert.deepEqual(state, { routines: [], lastRuns: {} })
    const bad = readdirSync(dir).filter((one) => one.startsWith('routines.json.bad-'))
    assert.equal(bad.length, 1, '坏文件改名留底了')
    assert.ok(readFileSync(join(dir, bad[0]), 'utf8').includes('r_1'), '坏文件里的东西还在')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('routines.json 读不了（不是没有）：抛出去，调用方别写盘', () => {
  const dir = makeDir()
  try {
    mkdirSync(join(dir, 'routines.json'))
    assert.throws(() => readRoutines(dir))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('routines.json：lastRuns 里夹着对象（toString/valueOf 都是 null）也不抛，只丢那一个', () => {
  const dir = makeDir()
  try {
    writeFileSync(join(dir, 'routines.json'), '{"version":1,"routines":[{"id":"r_1"}],"lastRuns":{"r_1":123,"r_2":{"toString":null,"valueOf":null},"r_3":"456"}}')
    assert.deepEqual(readRoutines(dir).lastRuns, { r_1: 123, r_3: 456 })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('改名被占着：重试几次；别的错不重试', () => {
  let tries = 0
  renameWithRetry(() => {
    tries += 1
    if (tries < 3) {
      const error = new Error('busy')
      error.code = 'EBUSY'
      throw error
    }
  }, 'a', 'b')
  assert.equal(tries, 3, '占着的时候隔一下再试')

  let others = 0
  assert.throws(() => renameWithRetry(() => {
    others += 1
    const error = new Error('no such file')
    error.code = 'ENOENT'
    throw error
  }, 'a', 'b'))
  assert.equal(others, 1, '别的错不重试')
})

test('runs.jsonl：上一行没换行（上次崩了）先补一个，别跟下一行粘在一起', () => {
  const dir = makeDir()
  try {
    writeFileSync(runsFile(dir), '{"runId":"r1"}')
    appendRun(dir, { runId: 'r2', startedAt: 1 })
    const lines = readFileSync(runsFile(dir), 'utf8').split('\n').filter((one) => one.trim())
    assert.equal(lines.length, 2)
    assert.equal(readRunRows(dir).length, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('runs.jsonl：坏 runId / 坏 routineId 的行单独跳过，好行都在，文件一字不改', () => {
  const dir = makeDir()
  try {
    const lines = [
      '{"runId":"r1","routineId":"r_a","startedAt":1,"status":"done","day":"2026-12-05"}',
      '{"runId":{"toString":null,"valueOf":null},"routineId":"r_a","startedAt":2}',
      '{"runId":["x"],"routineId":"r_a"}',
      '{"runId":"","routineId":"r_a"}',
      '{"runId":"r_badroutine","routineId":{"toString":null,"valueOf":null}}',
      '{"runId":"r2","routineId":"r_b","startedAt":{"toString":null,"valueOf":null},"day":{"valueOf":null},"text":["?"],"status":"failed"}',
      '{"runId":"r3","routineId":"r_b","startedAt":3}',
    ]
    const raw = `${lines.join('\n')}\n`
    writeFileSync(runsFile(dir), raw)
    const rows = readRunRows(dir)
    assert.deepEqual(rows.map((one) => one.runId), ['r1', 'r2', 'r3'])
    const r2 = rows.find((one) => one.runId === 'r2')
    assert.equal(r2.startedAt, undefined, '对象时间戳去掉')
    assert.equal(r2.day, undefined)
    assert.equal(r2.text, undefined)
    assert.equal(r2.status, 'failed')
    // 好行能照常拿去 String()/Number()
    for (const one of rows) assert.doesNotThrow(() => `${String(one.runId)}${Number(one.startedAt ?? 0)}${String(one.day ?? '')}${String(one.text ?? '')}`)
    assert.equal(readFileSync(runsFile(dir), 'utf8'), raw, '文件不改写，历史不删')
    // 再记一行也不抛，坏行原样留在文件里
    appendRun(dir, { runId: 'r4', routineId: 'r_a', startedAt: 4 })
    assert.equal(readRunRows(dir).length, 4)
    assert.ok(readFileSync(runsFile(dir), 'utf8').startsWith(raw))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('runs.jsonl：只留最近 90 天、最多 2000 行', () => {
  const dir = makeDir()
  try {
    const now = Date.now()
    const old = { runId: 'old', startedAt: now - 91 * 24 * 60 * 60 * 1000, routineId: 'r_x' }
    const many = Array.from({ length: 2001 }, (_, i) => ({ runId: `r${i}`, startedAt: now, routineId: 'r_x' }))
    writeFileSync(runsFile(dir), `${[old, ...many].map((one) => JSON.stringify(one)).join('\n')}\n`)
    appendRun(dir, { runId: 'r_new', startedAt: now, routineId: 'r_x' })
    const kept = readRunRows(dir)
    assert.equal(kept.some((one) => one.runId === 'old'), false, '90 天以前的丢了')
    assert.ok(kept.length <= 2000, `还剩 ${kept.length} 行`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
