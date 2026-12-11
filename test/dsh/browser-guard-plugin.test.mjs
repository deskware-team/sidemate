// 浏览器工具闸：dsh 小插件（拒危险工具、新开页签提示、人接管时等着）+ 接管标记文件路径 + 补丁文字。
// 测法：把插件源码写进临时目录 import()，给一个假的 ctx（记下 guard 和 tools/pre-execute 的回调），直接调。

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import test, { after } from 'node:test'
import {
  browserGuardPatchYaml,
  browserGuardPluginSource,
  takeoverFlag,
  takeoverBotFlag,
  takeoverFlagName,
  writeBrowserGuardPlugin,
} from '../../app/dsh/browser-guard-plugin.mjs'

const roots = []

function scratch(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  roots.push(dir)
  return dir
}

after(() => {
  for (const dir of roots) { try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* Windows 上进程刚收掉还占着文件：删不掉就留给系统清 */ } }
})

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// 把插件源码写进临时目录再 import()：跟真起 dsh 时一样是按路径加载的
async function loadPlugin() {
  const dir = scratch('sidemate-guard-')
  const file = join(dir, 'browser-guard-plugin.mjs')
  writeFileSync(file, browserGuardPluginSource(), 'utf8')
  const module = await import(pathToFileURL(file).href + '?t=' + Date.now() + '-' + Math.random())
  return module
}

// 假的 ctx：记下 guard 的回调和 tools/pre-execute 的回调；cwd 是会话的工作目录（按 bot 认接管标记用）
function fakeCtx(cwd = 'C:\\tasks\\one') {
  const state = { guards: [], handlers: [] }
  const ctx = {
    tools: { guard: (fn) => state.guards.push(fn) },
    on: (event, fn) => { state.handlers.push({ event, fn }) },
    workingDirectory: { get: () => cwd },
  }
  return { ctx, state }
}

async function setup(config = {}, cwd) {
  const module = await loadPlugin()
  const { ctx, state } = fakeCtx(cwd)
  module.apply(ctx, config)
  const guard = state.guards[0]
  const handler = state.handlers.find((one) => one.event === 'tools/pre-execute').fn
  return { guard, handler }
}

function execOf(name, args = {}, sessionId = 's1') {
  return { name, arguments: args, agent: { session: { id: sessionId } } }
}

test('插件源码：名字对，工具名前缀认 mcp__browser__', async () => {
  const source = browserGuardPluginSource()
  assert.match(source, /export const name = 'sidemate-browser-guard'/)
  assert.match(source, /export const inject = \['tools', 'workingDirectory'\]/)
  assert.match(source, /mcp__browser__/)
  // 不许出现钥匙
  assert.equal(/api[_-]?key/i.test(source), false)
})

test('必须拒的两个工具被拒：run_code_unsafe、file_upload；navigate 不拒', async () => {
  const { guard } = await setup()
  assert.match(guard(execOf('mcp__browser__browser_run_code_unsafe')), /browser_run_code_unsafe/)
  assert.match(guard(execOf('mcp__browser__browser_file_upload')), /browser_file_upload/)
  assert.match(guard(execOf('mcp__browser__browser_drop')), /browser_drop/, 'drop 也收本机文件路径')
  assert.equal(guard(execOf('mcp__browser__browser_navigate')), undefined)
  assert.equal(guard(execOf('mcp__browser__browser_snapshot')), undefined)
})

test('别的 MCP 里同名的工具不管', async () => {
  const { guard } = await setup()
  assert.equal(guard(execOf('mcp__other__browser_file_upload')), undefined)
  assert.equal(guard(execOf('mcp__other__browser_run_code_unsafe')), undefined)
})

test('新开页签：直接拒，并说清楚在当前页签打开', async () => {
  const { handler } = await setup()
  let called = 0
  const next = () => { called += 1; return 'NEXT' }
  const res = await handler(execOf('mcp__browser__browser_tabs', { action: 'new' }), next)
  assert.equal(res.kind, 'deny')
  assert.match(res.reason, /当前页签/)
  assert.equal(called, 0)
})

test('列页签：放行', async () => {
  const { handler } = await setup()
  let called = 0
  const next = () => { called += 1; return 'NEXT' }
  const res = await handler(execOf('mcp__browser__browser_tabs', { action: 'list' }), next)
  assert.equal(res, 'NEXT')
  assert.equal(called, 1)
})

test('只剩一个页签时别关页签', async () => {
  const { handler } = await setup()
  const next = () => 'NEXT'
  const res = await handler(execOf('mcp__browser__browser_tabs', { action: 'close' }), next)
  assert.equal(res.kind, 'deny')
})

test('关页签时带了 index：说明有那么多页签，放行', async () => {
  const { handler } = await setup()
  let called = 0
  const next = () => { called += 1; return 'NEXT' }
  const res = await handler(execOf('mcp__browser__browser_tabs', { action: 'close', index: 1 }), next)
  assert.equal(res, 'NEXT')
  assert.equal(called, 1)
})

test('切到第 2 个页签，关一个，再关就被拒', async () => {
  const { handler } = await setup()
  const next = () => 'NEXT'
  assert.equal(await handler(execOf('mcp__browser__browser_tabs', { action: 'select', index: 1 }), next), 'NEXT')
  assert.equal(await handler(execOf('mcp__browser__browser_tabs', { action: 'close' }), next), 'NEXT')
  const res = await handler(execOf('mcp__browser__browser_tabs', { action: 'close' }), next)
  assert.equal(res.kind, 'deny')
  assert.match(res.reason, /只剩一个页签/)
})

test('没切过页签就关：拒', async () => {
  const { handler } = await setup()
  let called = 0
  const next = () => { called += 1; return 'NEXT' }
  const res = await handler(execOf('mcp__browser__browser_tabs', { action: 'close' }), next)
  assert.equal(res.kind, 'deny')
  assert.equal(called, 0)
})

test('人在接管时：挂着等，标记一撤就接着做', async () => {
  const dir = scratch('sidemate-takeover-')
  const flag = takeoverFlag(dir, 's1')
  writeFileSync(flag, '', 'utf8')
  const { handler } = await setup({ takeoverDir: dir })
  let called = 0
  const next = () => { called += 1; return 'NEXT' }
  const pending = handler(execOf('mcp__browser__browser_navigate', { url: 'https://example.com' }), next)
  await sleep(200)
  assert.equal(called, 0, '人还在接管：不许动')
  rmSync(flag, { force: true })
  const res = await pending
  assert.equal(res, 'NEXT')
  assert.equal(called, 1)
})

test('人接管太久还没交还：这一步拒掉', async () => {
  const dir = scratch('sidemate-takeover-')
  writeFileSync(takeoverFlag(dir, 's1'), '', 'utf8')
  const { handler } = await setup({ takeoverDir: dir, waitMs: 500 })
  const next = () => 'NEXT'
  const res = await handler(execOf('mcp__browser__browser_navigate', { url: 'https://example.com' }), next)
  assert.equal(res.kind, 'deny')
  assert.match(res.reason, /交还/)
})

test('接管中这一步被取消了：返回取消', async () => {
  const dir = scratch('sidemate-takeover-')
  writeFileSync(takeoverFlag(dir, 's1'), '', 'utf8')
  const { handler } = await setup({ takeoverDir: dir })
  const controller = new AbortController()
  const exec = execOf('mcp__browser__browser_navigate', { url: 'https://example.com' })
  exec.signal = controller.signal
  const pending = handler(exec, () => 'NEXT')
  setTimeout(() => controller.abort(), 100)
  const res = await pending
  assert.equal(res.kind, 'cancel')
})

test('标记是别的会话的：不挡这一会话', async () => {
  const dir = scratch('sidemate-takeover-')
  writeFileSync(takeoverFlag(dir, 'other-session'), '', 'utf8')
  const { handler } = await setup({ takeoverDir: dir })
  const res = await handler(execOf('mcp__browser__browser_navigate', { url: 'https://example.com' }, 's1'), () => 'NEXT')
  assert.equal(res, 'NEXT')
})

test('按 bot 的接管标记：这个 bot 的任何会话（例行单独开的那段也算）都等；别的 bot、普通任务不挡', async () => {
  const dir = scratch('sidemate-takeover-')
  const flag = takeoverBotFlag(dir, 'news')
  assert.equal(flag, join(dir, 'bot-news'))
  writeFileSync(flag, '', 'utf8')
  // 新闻 bot 例行开的会话（会话号跟用户那段不一样）：等到标记撤掉才接着
  const news = await setup({ takeoverDir: dir }, 'C:\\Users\\x\\AppData\\Local\\sidemate\\bots\\news')
  let done = false
  const waiting = news.handler(execOf('mcp__browser__browser_click', {}, 'routine-run-1'), () => { done = true; return 'NEXT' })
  await sleep(400)
  assert.equal(done, false, '人在接管：先等着')
  rmSync(flag)
  assert.equal(await waiting, 'NEXT')
  // 现在 bot 在它的 files\ 里干：照样认得出是新闻 bot，照样等
  writeFileSync(flag, '', 'utf8')
  const inFiles = await setup({ takeoverDir: dir }, 'C:\\Users\\x\\AppData\\Local\\sidemate\\bots\\news\\files')
  let filesDone = false
  const filesWaiting = inFiles.handler(execOf('mcp__browser__browser_click', {}, 'news-files-1'), () => { filesDone = true; return 'NEXT' })
  await sleep(400)
  assert.equal(filesDone, false, '在 files 里干的会话：人在接管也先等着')
  rmSync(flag)
  assert.equal(await filesWaiting, 'NEXT')
  // 别的 bot、普通任务文件夹：不挡
  writeFileSync(flag, '', 'utf8')
  const desk = await setup({ takeoverDir: dir }, 'C:\\Users\\x\\AppData\\Local\\sidemate\\bots\\desk')
  assert.equal(await desk.handler(execOf('mcp__browser__browser_click', {}, 's9'), () => 'NEXT'), 'NEXT')
  const task = await setup({ takeoverDir: dir }, 'D:\\材料\\news')
  assert.equal(await task.handler(execOf('mcp__browser__browser_click', {}, 's9'), () => 'NEXT'), 'NEXT')
})

test('接管标记文件：会话号里的怪字符去掉，跑不出接管目录', () => {
  const dir = 'C:/Users/桌伴/接管'
  const flag = takeoverFlag(dir, '../../x')
  assert.equal(flag.includes('..'), false)
  assert.equal(flag, join(dir, 'x'))
  assert.equal(takeoverFlagName('../../x'), 'x')
  assert.equal(takeoverFlagName('a b/c:d'), 'abcd')
  assert.equal(takeoverFlagName(''), 'session')
})

test('插件写进 patches/，补丁文字里带着插件路径和接管目录', () => {
  const home = scratch('sidemate-home-')
  const takeoverDir = join(home, '接管')
  const written = writeBrowserGuardPlugin({ home, takeoverDir })
  assert.ok(written)
  assert.match(written.pluginPath, /browser-guard-plugin\.mjs$/)
  assert.match(written.patchText, /sidemate-browser-guard/)
  assert.match(written.patchText, /takeoverDir/)
})

test('补丁文字：解析得回来，路径带反斜杠和中文都对', () => {
  const pluginPath = 'C:\\Users\\桌伴\\AppData\\patches\\browser-guard-plugin.mjs'
  const takeoverDir = 'C:\\Users\\桌伴\\AppData\\接管'
  const text = browserGuardPatchYaml(pluginPath, { takeoverDir, waitMs: 600000 })
  const doc = parseYaml(text)
  const entry = doc[0].insert[0]
  assert.equal(entry.id, 'sidemate-browser-guard')
  assert.equal(entry.name, pluginPath)
  assert.equal(entry.config.takeoverDir, takeoverDir)
  assert.equal(entry.config.waitMs, 600000)
})

// 补丁就这几行结构，仓里没有 YAML 库，这里按缩进读回来（只认我们写出来的那种形状）。
function parseYaml(text) {
  const rows = []
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#')) continue
    rows.push({ indent: line.length - line.trimStart().length, text: trimmed })
  }
  let pos = 0
  const scalar = (raw) => {
    if (raw === '') return null
    if (raw.startsWith('"')) return JSON.parse(raw)
    if (/^-?\d+$/.test(raw)) return Number(raw)
    return raw
  }
  function parseBlock() {
    if (pos >= rows.length) return null
    return rows[pos].text.startsWith('- ') ? parseSeq(rows[pos].indent) : parseMap(rows[pos].indent)
  }
  function parseMap(indent) {
    const map = {}
    while (pos < rows.length && rows[pos].indent === indent && !rows[pos].text.startsWith('- ')) {
      const row = rows[pos]
      const at = row.text.indexOf(':')
      const key = row.text.slice(0, at).trim()
      const rest = row.text.slice(at + 1).trim()
      pos += 1
      map[key] = rest === '' ? parseBlock() : scalar(rest)
    }
    return map
  }
  function parseSeq(indent) {
    const arr = []
    while (pos < rows.length && rows[pos].indent === indent && rows[pos].text.startsWith('- ')) {
      const body = rows[pos].text.slice(2).trim()
      pos += 1
      const at = body.indexOf(':')
      if (at < 0) { arr.push(scalar(body)); continue }
      const map = {}
      const key = body.slice(0, at).trim()
      const rest = body.slice(at + 1).trim()
      map[key] = rest === '' ? parseBlock() : scalar(rest)
      const childIndent = indent + 2
      while (pos < rows.length && rows[pos].indent === childIndent && !rows[pos].text.startsWith('- ')) {
        const row = rows[pos]
        const keyAt = row.text.indexOf(':')
        const name = row.text.slice(0, keyAt).trim()
        const value = row.text.slice(keyAt + 1).trim()
        pos += 1
        map[name] = value === '' ? parseBlock() : scalar(value)
      }
      arr.push(map)
    }
    return arr
  }
  return parseBlock()
}
