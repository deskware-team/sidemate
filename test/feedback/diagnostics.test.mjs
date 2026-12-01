// node --test test/feedback/diagnostics.test.mjs
// 诊断信息：六块都在、该有的没有（任务名、路径、密钥、模型地址、电脑名）、10 KB 上限、导出文件
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { collectDiagnostics, diagChoice, diagnosticsText, exportDiagnostics, DIAGNOSTICS_MAX_BYTES, SHOWN_DIAG_MAX_AGE_MS } from '../../app/feedback/diagnostics.mjs'

const write = (dir, name, data) => {
  const file = join(dir, name)
  writeFileSync(file, typeof data === 'string' ? data : `${JSON.stringify(data)}\n`, 'utf8')
  return file
}

const base = () => mkdtempSync(join(tmpdir(), 'diag-'))

const deps = (dir, over = {}) => ({
  version: '0.4.2',
  os: { release: '10.0.19045', arch: 'x64' },
  totalMemBytes: 16 * 1024 * 1024 * 1024,
  freeDiskBytes: 10 * 1024 * 1024 * 1024,
  paths: {
    usage: join(dir, 'usage.json'),
    counts: join(dir, 'counts.json'),
    taskLog: join(dir, 'task.log'),
    newsLog: join(dir, 'news.log'),
    petLog: join(dir, 'pet.log'),
    settingsLog: join(dir, 'settings.log'),
    model: join(dir, 'model.json'),
    mcp: join(dir, 'mcp.json'),
  },
  abilities: { skills: 3, skillsOn: 2, mcps: 2, mcpsOn: 1 },
  searchOn: true,
  fetchImpl: async () => ({ status: 200, json: async () => ({}) }),
  proxy: async () => true,
  now: () => Date.UTC(2026, 10, 30, 2, 0, 0),
  ...over,
})

test('六块都有：环境、线路、任务、出错、能力、联网', async () => {
  const dir = base()
  write(dir, 'usage.json', {
    version: 1,
    rounds: [
      { at: 1000, task: 't-1', route: 'sidepass', outcome: 'done', ms: 1200 },
      { at: 2000, task: 't-1', route: 'sidepass', outcome: 'error', errorKind: 'rate', status: 429, ms: 800 },
      { at: 3000, task: 't-2', route: 'custom', outcome: 'refused', ms: 300 },
    ],
    records: [
      { at: 1000, task: 't-1', route: 'sidepass', inputTokens: 10, outputTokens: 2 },
    ],
  })
  write(dir, 'model.json', {
    default: { entry: 'c-mine' },
    entries: [{ id: 'c-mine', kind: 'custom', protocol: 'openai', baseUrl: 'https://example.com/v1', models: [{ id: 'm' }] }],
  })
  write(dir, 'mcp.json', { mcpStatus: { a: { ok: false }, b: { ok: true }, c: { ok: false } } })
  write(dir, 'task.log', [
    JSON.stringify({ t: 500, event: 'start', detail: 1 }),
    JSON.stringify({ t: 600, event: 'failed', code: 'Si401', status: 401 }),
    JSON.stringify({ t: 700, event: 'usage', ms: 12 }),
  ].join('\n'))
  write(dir, 'news.log', JSON.stringify({ t: 800, event: 'news-crash', code: 'Si500' }))
  write(dir, 'pet.log', '')
  write(dir, 'settings.log', JSON.stringify({ t: 900, event: 'save-failed' }))

  const obj = await collectDiagnostics(deps(dir))

  assert.deepEqual(Object.keys(obj), ['env', 'route', 'tasks', 'errors', 'abilities', 'net'])
  assert.deepEqual(obj.env, { version: '0.4.2', os: '10.0.19045', arch: 'x64', memGB: 16, lowDisk: false })
  assert.equal(obj.route.default, 'custom')
  assert.deepEqual(obj.route.custom, { format: 'openai', lastTestOk: null })
  assert.equal(obj.route.search, true)
  assert.deepEqual(obj.abilities, { skills: 3, skillsOn: 2, mcps: 2, mcpsOn: 1, mcpsFailed: 2 })
  assert.equal(obj.net.proxy, true)
  assert.equal(obj.net.deskware.ok, true)
  assert.equal(obj.net.deepseek.ok, true)

  // 任务：同一个编号的几轮算一个任务
  assert.equal(obj.tasks.length, 2)
  const first = obj.tasks[0]
  assert.deepEqual(first, { at: 3000, route: 'custom', result: 'refused', ms: 300, turns: 1 })
  const second = obj.tasks[1]
  assert.equal(second.task, undefined)
  assert.equal(second.result, 'error')
  assert.equal(second.errorKind, 'rate')
  assert.equal(second.status, 429)
  assert.equal(second.turns, 2)
  assert.equal(second.ms, 2000)

  // 出错记录：只挑出错的，别的字段不抄
  assert.equal(obj.errors.length, 3)
  assert.deepEqual(obj.errors[0], { t: 900, area: 'settings', event: 'save-failed' })
  assert.deepEqual(obj.errors[1], { t: 800, area: 'news', event: 'news-crash', code: 'Si500' })
  assert.deepEqual(obj.errors[2], { t: 600, area: 'task', event: 'failed', code: 'Si401', status: 401 })
})

test('内存档位和低磁盘：<6→4、<12→8、<24→16、其余 32；剩不到 2 GB 算低', async () => {
  const dir = base()
  const mem = async (bytes) => (await collectDiagnostics(deps(dir, { totalMemBytes: bytes }))).env.memGB
  assert.equal(await mem(4 * 1024 ** 3), 4)
  assert.equal(await mem(8 * 1024 ** 3), 8)
  assert.equal(await mem(16 * 1024 ** 3), 16)
  assert.equal(await mem(32 * 1024 ** 3), 32)
  const low = await collectDiagnostics(deps(dir, { freeDiskBytes: 1024 * 1024 * 1024 }))
  assert.equal(low.env.lowDisk, true)
})

test('该带的一样都不带：任务名、文件夹名、路径、密钥、模型地址、技能名、电脑名', async () => {
  const dir = base()
  write(dir, 'usage.json', {
    version: 1,
    rounds: [
      { at: 1000, task: 't-1', route: 'custom', outcome: 'done', ms: 10 },
      { at: 2000, task: 't-2', route: 'custom', outcome: 'error', errorKind: 'net', ms: 10 },
    ],
    records: [
      { at: 1000, task: 't-1', name: '给 slow 做周报', route: 'custom', model: 'sk-secret-key', inputTokens: 1 },
      { at: 2000, task: 't-2', name: 'C:\\Users\\slow\\Desktop\\周报', route: 'custom', model: 'sk-secret-key' },
    ],
  })
  write(dir, 'model.json', {
    default: { entry: 'c-mine' },
    entries: [{ id: 'c-mine', kind: 'custom', protocol: 'anthropic', baseUrl: 'https://api.example.com/v1', models: [{ id: 'glm' }] }],
  })
  write(dir, 'mcp.json', { mcpStatus: { slow: { ok: false, url: 'http://127.0.0.1:9000/mcp' } } })
  write(dir, 'task.log', JSON.stringify({ t: 600, event: 'failed', code: 'Si401', detail: 'C:\\Users\\slow\\Desktop\\周报.docx', name: 'my-skill' }))

  const text = diagnosticsText(await collectDiagnostics(deps(dir)))
  for (const secret of ['slow', '周报', 'sk-', 'sk-secret-key', 'example.com', 'my-skill', 'Users', 'Desktop']) {
    assert.equal(text.includes(secret), false, `不该出现：${secret}`)
  }
})

test('整段不超过 10 KB：超了先砍出错记录', async () => {
  const dir = base()
  const long = 'x'.repeat(300)
  const lines = []
  for (let i = 0; i < 60; i += 1) lines.push(JSON.stringify({ t: 1000 + i, event: `failed-${long}` }))
  write(dir, 'task.log', lines.join('\n'))
  const obj = await collectDiagnostics(deps(dir))
  const text = diagnosticsText(obj)
  assert.equal(Buffer.byteLength(text, 'utf8') <= DIAGNOSTICS_MAX_BYTES, true)
  assert.equal(obj.errors.length < 60, true)
})

test('超 10 KB 时砍的是最老的：留下的是 t 最大的那些，整段不超过 10 KB', async () => {
  const dir = base()
  const long = 'x'.repeat(300)
  const lines = []
  for (let i = 0; i < 60; i += 1) lines.push(JSON.stringify({ t: 1000 + i, event: `failed-${long}` }))
  write(dir, 'task.log', lines.join('\n'))
  const obj = await collectDiagnostics(deps(dir))
  const text = diagnosticsText(obj)
  assert.equal(Buffer.byteLength(text, 'utf8') <= DIAGNOSTICS_MAX_BYTES, true)
  assert.equal(obj.errors.length > 0, true)
  assert.equal(obj.errors.length < 60, true)
  // 留的是最新的那批：t 从大到小，砍掉的是最老的
  assert.equal(obj.errors[0].t, 1059)
  const ts = obj.errors.map((one) => one.t)
  assert.deepEqual(ts, [...ts].sort((a, b) => b - a))
  assert.equal(Math.max(...ts), 1059)
  assert.equal(ts.includes(1000), false)
})

test('自定义线路的「测试」结果：ok→true、failed→false、没记→null', async () => {
  const dir = base()
  const model = (lastTest) => ({
    default: { entry: 'c-mine' },
    entries: [{ id: 'c-mine', kind: 'custom', protocol: 'openai', baseUrl: 'https://example.com/v1', models: [{ id: 'm' }], ...(lastTest ? { lastTest } : {}) }],
  })
  write(dir, 'model.json', model('ok'))
  assert.equal((await collectDiagnostics(deps(dir))).route.custom.lastTestOk, true)
  write(dir, 'model.json', model('failed'))
  assert.equal((await collectDiagnostics(deps(dir))).route.custom.lastTestOk, false)
  write(dir, 'model.json', model(null))
  assert.equal((await collectDiagnostics(deps(dir))).route.custom.lastTestOk, null)
})

test('导出：文件名带北京时间，内容一字不差', () => {
  const dir = base()
  const text = '{"env":{"version":"0.4.2"}}\n'
  const file = exportDiagnostics({ dir, text, now: () => Date.UTC(2026, 10, 30, 2, 3, 4) })
  assert.equal(file, join(dir, 'sidemate-diagnostics-20261130-100304.json'))
  assert.equal(existsSync(file), true)
  assert.equal(readFileSync(file, 'utf8'), text)
})

test('没配模型、默认那条找不到：线路报 none，不冒充 DeepSeek', async () => {
  const dir = base()
  assert.equal((await collectDiagnostics(deps(dir))).route.default, 'none', '没有清单')
  write(dir, 'model.json', { default: { entry: 'gone' }, entries: [{ id: 'deepseek', kind: 'deepseek' }] })
  assert.equal((await collectDiagnostics(deps(dir))).route.default, 'none', '默认那条不在清单里')
  write(dir, 'model.json', { default: { entry: 'deepseek' }, entries: [{ id: 'deepseek', kind: 'deepseek' }] })
  assert.equal((await collectDiagnostics(deps(dir))).route.default, 'deepseek')
})

test('任务窗崩溃、放弃重开、未响应也算出错记录：只带事件名和固定的 reason，不带退出码和路径；正常退出不算', async () => {
  const dir = base()
  write(dir, 'task.log', [
    JSON.stringify({ t: 100, event: 'render-gone', reason: 'crashed', exitCode: -1073741819 }),
    JSON.stringify({ t: 200, event: 'render-reload', reason: 'crashed', exitCode: 1, count: 1 }),
    JSON.stringify({ t: 300, event: 'render-gone', reason: 'clean-exit', exitCode: 0 }),
    JSON.stringify({ t: 400, event: 'render-gave-up', reason: 'oom', exitCode: 1, count: 3 }),
    JSON.stringify({ t: 500, event: 'render-gone', reason: 'C:\\Users\\me\\周报.docx' }),
    JSON.stringify({ t: 600, event: 'unresponsive' }),
  ].join('\n'))
  const obj = await collectDiagnostics(deps(dir))
  assert.deepEqual(obj.errors, [
    { t: 600, area: 'task', event: 'unresponsive' },
    { t: 500, area: 'task', event: 'render-gone' },
    { t: 400, area: 'task', event: 'render-gave-up', reason: 'oom' },
    { t: 100, area: 'task', event: 'render-gone', reason: 'crashed' },
  ])
  assert.doesNotMatch(diagnosticsText(obj), /Users|周报|exitCode|1073741819/)
})

test('提交时附带哪份诊断信息：看过详情且 10 分钟内收的才发那一份，别的勾了都现收，没勾不带', () => {
  const now = 1_000_000_000
  const shown = { text: '{"env":{}}', at: now - 60_000 }
  assert.equal(diagChoice('shown', shown, now), 'shown')
  assert.equal(diagChoice('shown', { ...shown, at: now - SHOWN_DIAG_MAX_AGE_MS }, now), 'shown', '正好 10 分钟还算')
  assert.equal(diagChoice('shown', { ...shown, at: now - SHOWN_DIAG_MAX_AGE_MS - 1 }, now), 'fresh', '超过 10 分钟：现收')
  assert.equal(diagChoice('shown', { ...shown, at: now - 3 * 86_400_000 }, now), 'fresh', '几天前点开的那份：现收')
  assert.equal(diagChoice('shown', null, now), 'fresh', '主进程手上没有：现收')
  assert.equal(diagChoice('shown', { text: '', at: now }, now), 'fresh')
  assert.equal(diagChoice('shown', { text: shown.text }, now), 'fresh', '没记收的时间：现收')
  assert.equal(diagChoice('shown', { ...shown, at: now + 60_000 }, now), 'fresh', '时间对不上（往后的）：现收')
  assert.equal(diagChoice(true, shown, now), 'fresh', '勾了没点开详情：现收，不拿之前那份')
  assert.equal(diagChoice(false, shown, now), 'none')
  assert.equal(diagChoice(undefined, shown, now), 'none')
  assert.equal(diagChoice('yes', shown, now), 'none', '认不得的值：不带')
})

test('导出：目录还没有就建一个', () => {
  const dir = join(base(), '桌面上', '诊断')
  const file = exportDiagnostics({ dir, text: '{}', now: () => 0 })
  assert.equal(existsSync(file), true)
})
