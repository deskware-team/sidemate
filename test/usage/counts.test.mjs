// node --test test/usage/counts.test.mjs
// 每天的次数：只认固定的几个键；按北京时间分天、留 8 天；首次运行只往前走；出错归类、输出文件归类
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bindCounts, count, createCounts, errorKind, featureOfFile, noteFirstRun } from '../../app/usage/counts.mjs'

const fresh = (now) => {
  const file = join(mkdtempSync(join(tmpdir(), 'counts-')), 'counts.json')
  return { file, counts: createCounts({ file, now }) }
}

test('只认固定的几个键：别的（带名字、带路径的）一律不记', () => {
  const { file, counts } = fresh(() => Date.UTC(2026, 10, 30, 2))
  assert.equal(counts.count('result.sidepass.done'), true)
  assert.equal(counts.count('feature.doc', 2), true)
  assert.equal(counts.count('feature.C:\\Users\\me\\周报.docx'), false)
  assert.equal(counts.count('result.sidepass.error.ECONNRESET'), false)
  assert.equal(counts.count('stable.crash', -1), false)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).days, { '2026-11-30': { 'result.sidepass.done': 1, 'feature.doc': 2 } })
})

test('按北京时间分天；发的时候只带最近 7 天，存的留 8 天', () => {
  let t = Date.UTC(2026, 10, 20, 15, 59) // 北京时间 11-20 23:59
  const { counts } = fresh(() => t)
  counts.count('feature.drop')
  t += 2 * 60_000 // 过了北京时间的零点
  counts.count('feature.drop')
  assert.deepEqual(counts.snapshot().counts.map((one) => one.day), ['2026-11-20', '2026-11-21'])
  t += 7 * 86_400_000
  counts.count('stable.hang')
  assert.deepEqual(counts.snapshot().counts.map((one) => one.day), ['2026-11-28'], '7 天以前的不再发')
})

test('分享统计数据关了又打开：只带打开那天及以后的；没有那一天照旧带最近 7 天', () => {
  let t = Date.UTC(2026, 10, 26, 2)
  const { counts } = fresh(() => t)
  counts.count('feature.doc')
  t += 2 * 86_400_000
  counts.count('feature.doc')
  t += 86_400_000
  counts.count('stable.crash')
  assert.deepEqual(counts.snapshot().counts.map((one) => one.day), ['2026-11-26', '2026-11-28', '2026-11-29'])
  assert.deepEqual(counts.snapshot({ since: '2026-11-28' }).counts.map((one) => one.day), ['2026-11-28', '2026-11-29'])
  assert.deepEqual(counts.snapshot({ since: '2026-11-30' }).counts, [])
})

test('首次运行：只往前走；选了哪条记哪条；走完报过就不再带，再记也不变', () => {
  const { counts } = fresh(() => Date.UTC(2026, 10, 30, 2))
  assert.equal(counts.snapshot().firstRun, null, '没跑过首次运行（老用户升级上来）：不带')
  counts.firstRun('opened')
  assert.deepEqual(counts.snapshot().firstRun, { route: 'none', step: 'opened' })
  counts.firstRun('model', 'deepseek')
  counts.firstRun('model', 'sidepass')
  counts.firstRun('opened')
  assert.deepEqual(counts.snapshot().firstRun, { route: 'sidepass', step: 'model' }, '换了线路记后选的；步骤不往回退')
  counts.firstRun('done')
  counts.sent({ route: 'sidepass', step: 'done' })
  assert.equal(counts.snapshot().firstRun, null)
  counts.firstRun('model', 'custom')
  assert.equal(counts.snapshot().firstRun, null)
})

test('出错归类、输出文件归类', () => {
  assert.deepEqual(['network', 'key', 'busy', 'server', 'noreply', 'quota', 'crash', undefined].map((one) => errorKind(one)), ['net', 'key', 'rate', 'server', 'timeout', 'other', 'other', 'other'])
  assert.deepEqual(['a.docx', 'B.XLSX', 'c.csv', 'd.pptx', 'e.png', 'f.md', ''].map(featureOfFile), ['doc', 'sheet', 'sheet', 'slides', 'chart', '', ''])
})

test('出错归类：先看 HTTP 状态码，再看 reason；只出那六类', () => {
  assert.equal(errorKind('pass'), 'key', '通行证退出了（app/task/pass-out.mjs）跟密钥一类')
  assert.equal(errorKind('network', 401), 'key')
  assert.equal(errorKind('network', 403), 'key')
  assert.equal(errorKind('busy', 429), 'rate')
  assert.equal(errorKind('network', 500), 'server')
  assert.equal(errorKind('network', 503), 'server')
  assert.equal(errorKind('network', 599), 'server')
  assert.equal(errorKind('network', 408), 'timeout')
  // 状态码不在表里：照 reason 分
  assert.equal(errorKind('network', 400), 'net')
  assert.equal(errorKind('busy', 0), 'rate')
  assert.equal(errorKind('noreply', 0), 'timeout')
  assert.equal(errorKind('crash', 500), 'server')
  // 只出那六类
  for (const one of [errorKind('whatever', 401), errorKind('whatever', 404), errorKind('whatever', 0)]) {
    assert.equal(['net', 'key', 'rate', 'server', 'timeout', 'other'].includes(one), true, one)
  }
})

test('没绑文件：各处记一下什么都不做；绑了就记到那个文件', () => {
  bindCounts(null)
  assert.equal(count('feature.doc'), false)
  noteFirstRun('opened')
  const file = join(mkdtempSync(join(tmpdir(), 'counts-')), 'counts.json')
  bindCounts(file)
  assert.equal(count('feature.doc'), true)
  noteFirstRun('opened')
  const saved = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(Object.values(saved.days)[0]['feature.doc'], 1)
  assert.equal(saved.firstRun.step, 'opened')
  bindCounts(null)
})

test('0.5 起的次数：浏览器、登录、接管、例行、发信、下一步、建 bot；现成伙伴 12-10 去掉了，preset.<key> 一个都不认', async () => {
  const mod = await import('../../app/usage/counts.mjs')
  for (const key of ['browser', 'login', 'takeover', 'routine', 'mail', 'next', 'botNew']) assert.ok(mod.KEYS.has(`feature.${key}`), key)
  assert.equal('PRESET_KEYS' in mod, false, '现成伙伴的名单删了')
  assert.deepEqual([...mod.KEYS].filter((key) => key.includes('preset')), [])
})
