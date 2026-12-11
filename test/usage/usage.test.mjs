// 用量记录：格式化（万）、合计公式、按月合计、跨月、最近 10 条、
// 记录文件坏了不崩、写不进不崩，以及 run.mjs 那一处调用真的落到文件上。

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import test, { after } from 'node:test'
import { amountText, bindUsageStore, createUsageStore, formatCount, monthKey, noteUsage, taskTitle, usageTotal, usageView } from '../../app/usage/index.mjs'
import { createRunner } from '../../app/task/run.mjs'
import { t } from '../../app/copy/copy.mjs'

const roots = []

function scratch(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  roots.push(dir)
  return dir
}

after(() => {
  bindUsageStore(null)
  for (const dir of roots) { try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* Windows 上进程刚收掉还占着文件：删不掉就留给系统清 */ } }
})

const at = (year, month, day, hour = 12) => new Date(year, month - 1, day, hour).getTime()
const NOV = at(2026, 11, 8)
const row = (extra = {}) => ({ name: '汇成本周周报', at: NOV, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, searches: 0, ...extra })

test('合计公式：输入（没命中）+ 缓存读 + 缓存写 + 输出，四项全加', () => {
  assert.equal(usageTotal({ inputTokens: 1000, outputTokens: 200, cacheReadTokens: 300, cacheWriteTokens: 50 }), 1550)
  assert.equal(usageTotal({ inputTokens: 1000, outputTokens: 200 }), 1200)
  assert.equal(usageTotal(null), 0)
  assert.equal(usageTotal({ inputTokens: -5, outputTokens: 'x', cacheReadTokens: null }), 0)
})

test('格式化：不到一万写原数，过万写「万」保留一位小数，整数不带 .0', () => {
  assert.equal(formatCount(0), '0')
  assert.equal(formatCount(9999), '9999')
  assert.equal(formatCount(10000), '1 万')
  assert.equal(formatCount(20000), '2 万')
  assert.equal(formatCount(31000), '3.1 万')
  assert.equal(formatCount(1246000), '124.6 万')
  assert.equal(formatCount(10500), '1.1 万')
  assert.equal(formatCount(99999), '10 万')
})

test('任务名：用户那句话前 20 字，换行折成空格', () => {
  assert.equal(taskTitle('汇成本周周报'), '汇成本周周报')
  assert.equal(taskTitle(''), '')
  assert.equal(taskTitle(null), '')
  const flat = '把这份 范本 和材料 整理成周报，今天下班前要交的那种，拜托了'
  assert.equal(taskTitle('  把这份\n范本\t和材料  整理成周报，今天下班前要交的那种，拜托了  '), flat.slice(0, 20))
  assert.equal(taskTitle('一'.repeat(25)).length, 20)
})

test('月份用本地时间；用量带单位（词元，不写 token）', () => {
  assert.equal(monthKey(NOV), '2026-11')
  assert.equal(amountText(1246000), '124.6 万词元')
  assert.equal(amountText(3000), '3000 词元')
  assert.equal(amountText(0), '0 词元')
})

// 12-04：不算钱、只记词元；工具按名字记次数，用量页列「用到的工具」
test('用到的工具：联网搜索、读网页（含读打不开的网页）、识别扫描件、外部工具按用户起的名字；读写文件这些不列；老记录的 searches 算联网搜索', () => {
  const records = [
    row({ at: at(2026, 11, 2), inputTokens: 1000, tools: { web_search: 2, web_fetch: 1, read: 9, write: 3, pwsh: 4 } }),
    row({ at: at(2026, 11, 3), inputTokens: 1000, tools: { 'mcp__sidemate-tools__fetch_blocked_page': 2, 'mcp__sidemate-tools__read_scanned_file': 1, mcp__amap__weather: 3, mcp__amap__route: 2, mcp__gone__x: 1 } }),
    row({ at: at(2026, 11, 4), inputTokens: 1000, searches: 4 }), // 0.4.3 以前的记录：只有 searches
    row({ at: at(2026, 10, 4), inputTokens: 1000, tools: { web_search: 7 } }), // 上个月的不算进来
  ]
  const view = usageView(records, at(2026, 11, 15), { serverNames: { amap: '高德地图' } })
  const nov = view.months.at(-1)
  assert.deepEqual(nov.tools.map((one) => [one.name, one.tag, one.times]), [
    ['联网搜索', '', '6 次'],
    ['高德地图', '外部工具（MCP）', '5 次'], // 小标跟能力页那块同一个叫法（12-10 写明 MCP）
    ['读网页', '', '3 次'],
    ['识别扫描件', '', '1 次'],
    ['gone', '外部工具（MCP）', '1 次'], // 删掉了的外部工具：写服务名
  ])
  assert.equal(view.months.at(-2).tools[0].times, '7 次')
  assert.deepEqual(view.months[0].tools, [], '没用过的月不列')
  // 界面上不再有钱
  assert.equal(/¥|约 /.test(JSON.stringify(view)), false)
})

test('用到的工具：bot 的内置浏览器写「内置浏览器」、不打外部工具标（不显示服务名 browser）；信箱那套（同事发信、下一步）不列', () => {
  const records = [row({ at: at(2026, 11, 2), inputTokens: 1000, tools: { mcp__browser__browser_navigate: 5, mcp__browser__browser_click: 3, mcp__sidemate__send_to_bot: 2, mcp__sidemate__suggest_next: 4 } })]
  const nov = usageView(records, at(2026, 11, 15)).months.at(-1)
  assert.deepEqual(nov.tools.map((one) => [one.name, one.tag, one.times]), [['内置浏览器', '', '8 次']])
})

test('记录文件：tools 存下来（名字截 80 字、次数取整、不认的扔掉），没有就不写这个字段', () => {
  const store = createUsageStore({ file: join(scratch('sidemate-usage-tools-'), 'usage.json') })
  store.add({ at: NOV, inputTokens: 1, tools: { web_search: 2, ['x'.repeat(100)]: 1.4, bad: -1, nan: 'a' } }, '一')
  store.add({ at: NOV, inputTokens: 1 }, '二')
  const rows = store.read()
  assert.deepEqual(rows[0].tools, { web_search: 2, ['x'.repeat(80)]: 1 })
  assert.equal('tools' in rows[1], false)
})

test('按月合计只算当前月，跨月的不算', () => {
  const records = [
    row({ at: at(2026, 10, 31), inputTokens: 900000 }),
    row({ at: at(2026, 11, 1), inputTokens: 500000, cacheReadTokens: 500000 }),
    row({ at: at(2026, 11, 30, 23), outputTokens: 246000 }),
    row({ at: at(2026, 12, 1), inputTokens: 700000 }),
  ]
  const view = usageView(records, at(2026, 11, 15))
  // 标题说清楚这个数是什么：模型用量（输入加输出）
  assert.equal(view.heading, '11 月模型用量合计（输入加输出）')
  assert.equal(view.total, '124.6 万词元') // 11 月两条：100 万 + 24.6 万
})

test('按月看：最近 6 个月一月一根柱子；每月的组成（缓存命中 / 没命中 / 输出）、联网次数、按模型分', () => {
  const records = [
    row({ at: at(2026, 5, 10), inputTokens: 1000 }), // 5 月：不在最近 6 个月那排柱子里
    row({ at: at(2026, 9, 3), inputTokens: 20000, outputTokens: 5000 }), // 老记录：没记线路和模型
    row({ at: at(2026, 11, 2), inputTokens: 10000, cacheWriteTokens: 2000, cacheReadTokens: 60000, outputTokens: 8000, searches: 2, route: 'sidepass', model: 'deepseek-flash' }),
    row({ at: at(2026, 11, 5), inputTokens: 5000, cacheReadTokens: 10000, outputTokens: 5000, route: 'deepseek', model: 'deepseek-chat' }),
    row({ at: at(2026, 11, 6), inputTokens: 1000, outputTokens: 1000, searches: 1, route: 'sidepass', model: 'deepseek-flash' }),
  ]
  const view = usageView(records, at(2026, 11, 15))
  assert.deepEqual(view.months.map((m) => m.label), ['6 月', '7 月', '8 月', '9 月', '10 月', '11 月'])
  assert.deepEqual(view.months.map((m) => m.current), [false, false, false, false, false, true])
  assert.equal(view.months[0].raw, 0, '5 月那条不算进 6 月')
  const nov = view.months.at(-1)
  assert.equal(nov.raw, 102000)
  assert.equal(nov.total, '10.2 万词元')
  assert.equal(view.total, nov.total)
  assert.equal(nov.height, 100, '最高那个月顶满')
  assert.equal(view.months[3].height, 25)
  assert.equal(nov.rounds, 3)
  assert.equal(nov.searches, 3)
  // 组成：缓存命中 7 万、没命中（含缓存写）1.8 万、输出 1.4 万
  assert.deepEqual(nov.parts.map((p) => [p.id, p.value, p.share]), [['hit', '7 万词元', 68.6], ['miss', '1.8 万词元', 17.6], ['output', '1.4 万词元', 13.7]])
  // 按模型：通行证那条线路只写「桌伴通行证」；自己的 DeepSeek 写模型名 + 线路小标
  assert.deepEqual(nov.models.map((m) => [m.name, m.route, m.total, m.share, m.rounds]), [
    ['桌伴通行证', '', '8.2 万词元', 80.4, 2],
    ['deepseek-chat', 'DeepSeek', '2 万词元', 19.6, 1],
  ])
  assert.equal(view.months[3].models[0].name, '更早的记录（没记模型）')
  assert.equal(view.months[4].rounds, 0)
})

test('视图对坏行和没名字的行不崩', () => {
  const view = usageView([null, { at: 'x' }, { at: NOV }, { at: NOV, name: '', inputTokens: 12345 }], at(2026, 11, 9))
  assert.equal(view.total, '1.2 万词元')
  // 认不出是哪个伙伴的并成「其他」；用量 0 的那轮不单列
  assert.deepEqual(view.months.at(-1).bots, [{ name: '其他', total: '1.2 万词元', share: 100, rounds: 2 }])
})

test('记录文件：add 落成 JSON，read 读回，searches 也存着', () => {
  const dir = scratch('sidemate-usage-')
  const store = createUsageStore({ file: join(dir, 'usage.json') })
  assert.equal(store.read().length, 0)
  assert.equal(store.add({ at: NOV, inputTokens: 1000, outputTokens: 200, cacheReadTokens: 300, cacheWriteTokens: 50, searches: 2 }, '汇成本周周报'), true)
  assert.equal(store.add({ at: at(2026, 11, 9), inputTokens: 100 }, '第二句话'), true)
  const rows = store.read()
  assert.equal(rows.length, 2)
  assert.deepEqual(rows[0], { name: '汇成本周周报', at: NOV, inputTokens: 1000, outputTokens: 200, cacheReadTokens: 300, cacheWriteTokens: 50, searches: 2 })
  assert.equal(rows[1].searches, 0)
  assert.equal(usageTotal(rows[0]), 1550)
})

test('0.4.1 下线的那条线路留下的老记录：线路和模型都丢掉，统计里算「没记」；认得的三类照旧', () => {
  const file = join(scratch('sidemate-usage-'), 'usage.json')
  const records = [
    row({ inputTokens: 3000, route: 'kilo', model: 'kilo-auto/free' }),
    row({ inputTokens: 1000, route: 'sidepass', model: 'deepseek-flash' }),
    row({ inputTokens: 1000, route: 'deepseek', model: 'deepseek-chat' }),
    row({ inputTokens: 1000, route: 'custom', model: 'qwen-max' }),
  ]
  writeFileSync(file, JSON.stringify({ version: 1, records }), 'utf8')
  const rows = createUsageStore({ file }).read()
  assert.equal(rows.length, 4, '老记录本身留着，用量照算')
  assert.equal('route' in rows[0], false)
  assert.equal('model' in rows[0], false)
  assert.equal(rows[0].inputTokens, 3000)
  assert.deepEqual(rows.slice(1).map((one) => [one.route, one.model]), [['sidepass', 'deepseek-flash'], ['deepseek', 'deepseek-chat'], ['custom', 'qwen-max']])
  const nov = usageView(rows, at(2026, 11, 15)).months.at(-1)
  assert.deepEqual(nov.models.map((m) => [m.name, m.route]), [
    ['更早的记录（没记模型）', ''],
    ['桌伴通行证', ''],
    ['deepseek-chat', 'DeepSeek'],
    ['qwen-max', '自定义'],
  ])
})

test('记录文件坏了不崩：当没有，下一轮把它写成好的', () => {
  const file = join(scratch('sidemate-usage-'), 'usage.json')
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, '{不是 JSON', 'utf8')
  const store = createUsageStore({ file })
  assert.deepEqual(store.read(), [])
  assert.equal(store.add({ at: NOV, inputTokens: 7 }, '修好它'), true)
  assert.equal(store.read().length, 1)
  // 内容合法但形状不对（records 不是数组）：也当没有
  writeFileSync(file, '{"version": 1, "records": "nope"}', 'utf8')
  assert.deepEqual(store.read(), [])
})

test('写不进不崩：目标位置有个同名文件堵着，add 只回 false', () => {
  const dir = scratch('sidemate-usage-')
  const wall = join(dir, 'wall')
  writeFileSync(wall, '我是一个文件，不是目录', 'utf8')
  const store = createUsageStore({ file: join(wall, 'usage.json') })
  assert.equal(store.add({ at: NOV, inputTokens: 1 }, '写不进'), false)
  assert.deepEqual(store.read(), [])
})

test('bindUsageStore 之后 noteUsage 记进去，没绑过就什么都不记', () => {
  const store = bindUsageStore(scratch('sidemate-usage-'))
  assert.equal(noteUsage('这句话特别长特别长特别长特别长特别长', { at: NOV, inputTokens: 1000, outputTokens: 246000, searches: 1 }), true)
  const rows = store.read()
  assert.equal(rows.length, 1)
  assert.equal(rows[0].name, '这句话特别长特别长特别长特别长特别长'.slice(0, 20))
  assert.equal(rows[0].searches, 1)
  assert.equal(usageView(rows, at(2026, 11, 9)).total, '24.7 万词元')
  bindUsageStore(null)
  assert.equal(noteUsage('没绑', { at: NOV, inputTokens: 1 }), false)
  bindUsageStore(dirname(store.file))
})

test('run.mjs 那一处调用：一轮结束真的写进 userData 下的 usage.json', async () => {
  const home = scratch('sidemate-userdata-')
  bindUsageStore(home)
  const root = scratch('sidemate-run-')
  const workspace = join(root, 'task-ws')
  const runner = createRunner({
    root: () => join(root, '桌伴'),
    // 开工前要算得出模型：算不通这一轮直接失败，所以这里给一条算得通的
    model: () => ({ ok: true, apiKey: 'test-key', env: {}, patchTexts: [], model: { value: 'deepseek/chat', effort: null }, vendor: '测试通道', free: false }),
    extensions: ['.docx', '.txt'],
    recent: [],
    log: () => {},
    prepareTask: () => ({ kind: 'none', workspace, copied: [], skipped: [], originals: [], snapshot: [] }),
    finishTask: () => ({ ok: true, changed: [], snapshot: [], outputs: [] }),
    deliverOutput: (input) => ({ to: join(root, '产出', input.name), name: input.name, locked: false }),
    clearWorkspace: () => {},
    snapshotWorkspace: () => [],
    runTask: (options) => {
      options.onEvent({ type: 'usage', taskId: options.taskId, at: NOV, inputTokens: 500000, outputTokens: 200000, cacheReadTokens: 300000, cacheWriteTokens: 246000, searches: 3 })
      return { sessionId: 's1', cancel() {}, done: Promise.resolve({ type: 'end', taskId: options.taskId, at: 9, status: 'done' }) }
    },
  })
  runner.act({ type: 'send', text: '把这份范本和三份材料汇成本周周报，语气照着范本来' })
  for (let i = 0; i < 400 && runner.view().phase !== 'done'; i += 1) await new Promise((done) => setTimeout(done, 5))
  assert.equal(runner.view().phase, 'done')
  const rows = JSON.parse(readFileSync(join(home, 'usage.json'), 'utf8')).records
  assert.equal(rows.length, 1)
  assert.equal(rows[0].name, '把这份范本和三份材料汇成本周周报，语气照')
  assert.equal(rows[0].searches, 3)
  const view = usageView(rows, at(2026, 11, 8))
  assert.equal(view.total, '124.6 万词元')
  assert.equal(view.months.at(-1).rounds, 1)
})

test('usage.json 存的形状一眼能看懂', () => {
  const dir = scratch('sidemate-usage-')
  const store = createUsageStore({ file: join(dir, 'usage.json') })
  store.add({ at: NOV, inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4, searches: 5 }, '一个任务')
  const text = readFileSync(store.file, 'utf8')
  assert.equal(basename(store.file), 'usage.json')
  assert.match(text, /"name": "一个任务"/)
  assert.match(text, /"searches": 5/)
})

test('任务数、轮数、任务结果：同一个任务的几轮记同一个本机任务编号；每轮收场记一次结果，出错按哪一类记', async () => {
  const { bindCounts } = await import('../../app/usage/counts.mjs')
  const home = scratch('sidemate-userdata-')
  bindUsageStore(home)
  const countsFile = join(scratch('sidemate-counts-'), 'counts.json')
  bindCounts(countsFile)
  const root = scratch('sidemate-run-')
  const workspace = join(root, 'task-ws')
  let mode = 'ok'
  const runner = createRunner({
    root: () => join(root, '桌伴'),
    model: () => ({ ok: true, apiKey: 'test-key', env: {}, patchTexts: [], model: { value: 'deepseek/chat', effort: null }, vendor: 'DeepSeek', free: false, route: 'deepseek', modelId: 'deepseek-chat' }),
    extensions: ['.docx', '.txt'],
    recent: [],
    log: () => {},
    prepareTask: () => ({ kind: 'none', workspace, copied: [], skipped: [], originals: [], snapshot: [] }),
    finishTask: () => ({ ok: true, changed: [], snapshot: [], outputs: [] }),
    deliverOutput: (input) => ({ to: join(root, '产出', input.name), name: input.name, locked: false }),
    clearWorkspace: () => {},
    snapshotWorkspace: () => [],
    runTask: (options) => {
      if (mode === 'busy') {
        options.onEvent({ type: 'error', taskId: options.taskId, at: NOV, reason: 'busy', dshCode: 'RATE_LIMIT', status: 429 })
        return { sessionId: 's1', cancel() {}, done: Promise.resolve({ type: 'end', taskId: options.taskId, at: 9, status: 'error' }) }
      }
      options.onEvent({ type: 'usage', taskId: options.taskId, at: NOV, inputTokens: 10, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, searches: 0 })
      return { sessionId: 's1', cancel() {}, done: Promise.resolve({ type: 'end', taskId: options.taskId, at: 9, status: 'done' }) }
    },
  })
  const settle = async () => { for (let i = 0; i < 400 && runner.view().phase === 'working'; i += 1) await new Promise((done) => setTimeout(done, 5)) }
  const counted = () => { try { return Object.values(JSON.parse(readFileSync(countsFile, 'utf8')).days)[0] || {} } catch { return {} } }
  runner.act({ type: 'send', text: '写个周报' })
  for (let i = 0; i < 400 && !counted()['result.deepseek.done']; i += 1) await new Promise((done) => setTimeout(done, 5))
  await settle()
  runner.act({ type: 'send', text: '再短一点' })
  for (let i = 0; i < 400 && counted()['result.deepseek.done'] !== 2; i += 1) await new Promise((done) => setTimeout(done, 5))
  await settle()
  mode = 'busy'
  runner.act({ type: 'send', text: '再来一版' })
  for (let i = 0; i < 400 && !counted()['result.deepseek.error']; i += 1) await new Promise((done) => setTimeout(done, 5))
  const rows = JSON.parse(readFileSync(join(home, 'usage.json'), 'utf8')).records
  assert.equal(rows.length, 2)
  assert.ok(rows[0].task && rows[0].task === rows[1].task, '同一个任务的两轮是同一个编号')
  assert.deepEqual(counted(), { 'result.deepseek.done': 2, 'result.deepseek.error': 1, 'result.deepseek.error.rate': 1 })
  bindCounts(null)
})

test('dsh 意外退出（interrupted）：记成中途停止，不记出错类', async () => {
  const { bindCounts } = await import('../../app/usage/counts.mjs')
  const countsFile = join(scratch('sidemate-counts-'), 'counts.json')
  bindCounts(countsFile)
  const root = scratch('sidemate-run-')
  const runner = createRunner({
    root: () => join(root, '桌伴'),
    model: () => ({ ok: true, apiKey: 'test-key', env: {}, patchTexts: [], model: { value: 'deepseek/chat', effort: null }, vendor: 'DeepSeek', free: false, route: 'deepseek', modelId: 'deepseek-chat' }),
    extensions: ['.docx', '.txt'],
    recent: [],
    log: () => {},
    prepareTask: () => ({ kind: 'none', workspace: join(root, 'task-ws'), copied: [], skipped: [], originals: [], snapshot: [] }),
    finishTask: () => ({ ok: true, changed: [], snapshot: [], outputs: [] }),
    clearWorkspace: () => {},
    snapshotWorkspace: () => [],
    runTask: (options) => ({ sessionId: 's1', cancel() {}, done: Promise.resolve({ type: 'end', taskId: options.taskId, at: 9, status: 'interrupted' }) }),
  })
  const counted = () => { try { return Object.values(JSON.parse(readFileSync(countsFile, 'utf8')).days)[0] || {} } catch { return {} } }
  runner.act({ type: 'send', text: '写个周报' })
  for (let i = 0; i < 400 && !counted()['result.deepseek.stopped']; i += 1) await new Promise((done) => setTimeout(done, 5))
  assert.deepEqual(counted(), { 'result.deepseek.stopped': 1 }, '中途停止，不记出错')
  bindCounts(null)
})

test('做出了几个文件：只数模型交稿的，这一轮动过的文件不算', async () => {
  const { bindCounts } = await import('../../app/usage/counts.mjs')
  const countsFile = join(scratch('sidemate-counts-'), 'counts.json')
  bindCounts(countsFile)
  const root = scratch('sidemate-run-')
  const workspace = join(root, 'task-ws')
  mkdirSync(workspace, { recursive: true })
  writeFileSync(join(workspace, '本周周报.docx'), '交稿')
  writeFileSync(join(workspace, '随手记.xlsx'), '动的')
  const runner = createRunner({
    root: () => join(root, '桌伴'),
    model: () => ({ ok: true, apiKey: 'test-key', env: {}, patchTexts: [], model: { value: 'deepseek/chat', effort: null }, vendor: 'DeepSeek', free: false, route: 'deepseek', modelId: 'deepseek-chat' }),
    extensions: ['.docx', '.xlsx'],
    recent: [],
    log: () => {},
    prepareTask: () => ({ kind: 'none', workspace, copied: [], skipped: [], originals: [], snapshot: [] }),
    finishTask: () => ({ ok: true, changed: [], snapshot: [], outputs: [] }),
    clearWorkspace: () => {},
    snapshotWorkspace: () => [],
    runTask: (options) => {
      // 模型交稿一份（docx），另外一份只是这一轮动过的（xlsx）
      options.onEvent({ type: 'present', files: [{ path: '本周周报.docx' }] })
      options.onEvent({ type: 'artifact', path: join(workspace, '随手记.xlsx'), name: '随手记.xlsx' })
      return { sessionId: 's1', cancel() {}, done: Promise.resolve({ type: 'end', taskId: options.taskId, at: 9, status: 'done' }) }
    },
  })
  runner.act({ type: 'send', text: '写个周报' })
  const counted = () => { try { return Object.values(JSON.parse(readFileSync(countsFile, 'utf8')).days)[0] || {} } catch { return {} } }
  for (let i = 0; i < 400 && !counted()['feature.doc']; i += 1) await new Promise((done) => setTimeout(done, 5))
  assert.equal(counted()['feature.doc'], 1, '交稿的那份算一个 Word')
  assert.equal(counted()['feature.sheet'], undefined, '这一轮动过的文件不算交稿')
  bindCounts(null)
})

test('任务编号：传进来的是对话目录的完整路径，只留最后一段，不同任务分得开，也不把用户名记下来', () => {
  const dir = scratch('sm-usage-task-')
  const file = join(dir, 'usage.json')
  const store = createUsageStore({ file, now: () => NOV })
  const base = 'C:\\Users\\zhangsanfeng\\AppData\\Local\\sidemate\\tasks'
  store.add({ inputTokens: 1, task: `${base}\\20261130213831` }, '第一个任务')
  store.add({ inputTokens: 1, task: `${base}\\20261130214502` }, '第二个任务')
  store.add({ inputTokens: 1, task: 't-mfx1abc-q8z2kd' }, '还没记成对话的')
  store.addRound({ outcome: 'done', task: `${base}\\20261130213831` })
  store.addRound({ outcome: 'stopped', task: `${base}/20261130214502/` })
  assert.deepEqual(store.read().map((one) => one.task), ['20261130213831', '20261130214502', 't-mfx1abc-q8z2kd'])
  assert.deepEqual(store.rounds().map((one) => one.task), ['20261130213831', '20261130214502'])
  assert.equal(readFileSync(file, 'utf8').includes('zhangsanfeng'), false, '用户名不落盘')
})

test('用量记录在主进程起来时就绑上，不等设置窗打开（开机自启后没开过设置的任务也要记）', () => {
  const main = readFileSync(new URL('../../app/main/main.mjs', import.meta.url), 'utf8')
  const ready = main.slice(main.indexOf('app.whenReady().then('))
  assert.match(ready.slice(0, 2000), /bindUsageStore\(dataPaths\(\)\.dir\)/)
})

test('用量页看得懂（P2-8）：用量 0 的不列；模型 ID 换成显示名；哪条线路都不算钱', () => {
  const peak = Date.UTC(2026, 10, 2, 2)
  const off = Date.UTC(2026, 10, 7, 2)
  const records = [
    row({ at: peak, inputTokens: 100000, outputTokens: 10000, route: 'deepseek', model: 'deepseek-flash' }),
    row({ at: off, inputTokens: 100000, cacheReadTokens: 500000, route: 'deepseek', model: 'deepseek-flash' }),
    row({ at: off, inputTokens: 20000, route: 'custom', model: 'fake-model' }),
    row({ at: off, route: 'custom', model: 'broken-model' }), // 失败的那轮：用量 0
    row({ at: off, inputTokens: 300000, route: 'sidepass', model: 'deepseek-flash' }),
    row({ at: off + 1000, name: '帮我写一份下周五团建的通知，做成 Wor', inputTokens: 10, route: 'deepseek', model: 'deepseek-flash' }),
  ]
  const names = { 'deepseek|deepseek-flash': 'DeepSeek', 'custom|fake-model': '测试线路' }
  const view = usageView(records, at(2026, 11, 20), { nameOf: (route, model) => names[`${route}|${model}`] || '' })
  const nov = view.months.at(-1)
  assert.deepEqual(nov.models.map((m) => [m.name, m.route, m.total]), [
    ['DeepSeek', '', '71 万词元'],
    ['桌伴通行证', '', '30 万词元'],
    ['测试线路', '自定义', '2 万词元'],
  ])
  assert.equal('cost' in nov, false)
  assert.equal(nov.models.some((m) => 'cost' in m), false)
  assert.equal(nov.models.some((m) => m.name === 'broken-model'), false, '用量 0 的不列')
  // 界面上的字里没有 token
  assert.equal(JSON.stringify(view).toLowerCase().includes('token'), false)
})

test('按伙伴（12-11，替掉最近 10 个任务）：记录里的 task 是伙伴编号，按伙伴合计、用得多的在前；认不出的并成「其他」排最后；每个月各算各的', () => {
  const now = new Date(2026, 11, 11, 10).getTime()
  const rows = [
    { name: '帮我写材料', at: now - 1000, inputTokens: 1000, outputTokens: 0, task: 'b1' },
    { name: '再改一稿', at: now - 1500, inputTokens: 2000, outputTokens: 0, task: 'b1' },
    { name: '团建通知', at: now - 2000, inputTokens: 500, outputTokens: 0, task: 'desk' },
    { name: '老任务', at: now - 3000, inputTokens: 9000, outputTokens: 0, task: 'C:/任务/老任务' },
    { name: '删掉的伙伴', at: now - 4000, inputTokens: 500, outputTokens: 0, task: 'bgone' },
    { name: '上个月的', at: new Date(2026, 10, 3).getTime(), inputTokens: 700, outputTokens: 0, task: 'desk' },
  ]
  const view = usageView(rows, now, { botNames: { b1: '小周', desk: '桌伴' } })
  assert.deepEqual(view.months.at(-1).bots.map((one) => [one.name, one.total, one.share, one.rounds]), [
    ['小周', '3000 词元', 23.1, 2],
    ['桌伴', '500 词元', 3.8, 1],
    ['其他', '9500 词元', 73.1, 2],
  ])
  assert.deepEqual(view.months.at(-2).bots.map((one) => [one.name, one.rounds]), [['桌伴', 1]])
  assert.equal('recent' in view, false, '最下面那个「最近 10 个任务」不要了')
  assert.equal(t('usage.bots'), '按伙伴')
})