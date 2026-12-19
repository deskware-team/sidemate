// bot 范围插件：bot 只能改自己的工作区和共用的 USER.md，别的地方一律拒。
// 测法：把插件源码写进临时目录 import() 进来，给一个假的 ctx（钩子、工作目录、可写目录登记），
// 直接调钩子看放行还是拒绝。

import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, symlinkSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import test, { after } from 'node:test'
import { botScopePatchYaml, botScopePluginSource, writeBotScopePlugin } from '../../app/dsh/bot-scope-plugin.mjs'

const roots = []

function scratch(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  roots.push(dir)
  return dir
}

after(() => {
  for (const dir of roots) { try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* Windows 上进程刚收掉还占着文件：删不掉就留给系统清 */ } }
})

// 把插件源码写进临时目录，import() 进来（dsh 就是这么加载它的）
async function loadPlugin() {
  const dir = scratch('sidemate-bot-scope-')
  const file = join(dir, 'bot-scope-plugin.mjs')
  writeFileSync(file, botScopePluginSource(), 'utf8')
  return import(pathToFileURL(file).href)
}

// 假的 ctx：钩子记下来，工作目录按会话给，可写目录登记记下来
function fakeCtx(cwd) {
  const hooks = new Map()
  const granted = []
  const ctx = {
    hooks,
    granted,
    on(event, fn) { hooks.set(event, fn) },
    workingDirectory: { get() { return cwd } },
    // 现在还登记着的（撤了就从这里删掉）
    live: new Set(),
    sandboxPolicy: {
      registerWritableRoot(session, dir) {
        const one = { session, dir }
        granted.push(one)
        ctx.live.add(one)
        return () => ctx.live.delete(one)
      },
    },
  }
  return ctx
}

// 照 dsh 的顺序调一次：先 pre-execute 定放不放行（next 是「不管，交给 dsh 自己处理」），
// 放行了再走 tools/execute，工具体在它的 next 里跑；liveDuring 是工具体跑的那一刻还登记着几个
async function callHook(ctx, exec, body = () => 'ran') {
  let passed = false
  let liveDuring = 0
  const result = await ctx.hooks.get('tools/pre-execute')(exec, () => { passed = true; return 'next' })
  if (passed) await ctx.hooks.get('tools/execute')(exec, async () => { liveDuring = ctx.live.size; return body() })
  return { result, passed, liveDuring }
}

// 照 dsh 的管线走一遍带审批的：pre-execute 回 { kind: 'ask' } 就是发了一次「要用户点允许」的审批；
// 用户拒了命令不跑，点了「允许一次」管线才接着派发（tools/execute 那道照跑）；不用问的直捷跑
async function approvalFlow(ctx, exec, decision = 'reject') {
  let passed = false
  let ran = false
  const gate = await ctx.hooks.get('tools/pre-execute')(exec, () => { passed = true; return 'next' })
  if (passed) {
    await ctx.hooks.get('tools/execute')(exec, async () => { ran = true; return 'ran' })
    return { gate, passed, ran }
  }
  if (gate && typeof gate === 'object' && gate.kind === 'ask' && decision === 'allow') {
    await ctx.hooks.get('tools/execute')(exec, async () => { ran = true; return 'ran' })
  }
  return { gate, passed, ran }
}

function toolExec(name, session, args) {
  return { name, arguments: args, agent: { session } }
}

// 检索范围存成空的：默认那三个（文档、桌面、下载）盖着临时目录，不先清掉拒不了
const emptyScopes = (root) => {
  const file = join(root, 'ability.json')
  writeFileSync(file, `${JSON.stringify({ findScopes: [] })}\n`, 'utf8')
  return file
}

test('插件源码：名字、注入的工具、拒绝的话都在；读范围那套是嵌进来的', () => {
  const source = botScopePluginSource()
  assert.match(source, /export const name = 'sidemate-bot-scope'/)
  assert.match(source, /export const inject = \['tools', 'sandboxPolicy', 'workingDirectory'\]/)
  assert.match(source, /ctx\.on\('tools\/pre-execute'/)
  assert.match(source, /ctx\.on\('tools\/execute'/)
  assert.match(source, /registerWritableRoot\(exec\.agent\.session, seen\.grant\)/)
  assert.match(source, /USER\.md/)
  // 读范围那套纯函数嵌在插件源码里（app/dsh/read-scope.mjs），读被拒的话也在
  assert.match(source, /export function readRoots/)
  assert.match(source, /export function canRead/)
  assert.match(source, /readInspect/)
  assert.match(source, /是桌伴自己管的/)
  assert.match(source, /不在你能读的地方/, '读外面的要问用户（12-16）')
  // 跑命令那三档的认值嵌着（app/dsh/exec-mode.mjs），「每次都问 / 从不」两档发起审批或拒的口子也在；
  // 命令路径判断那套（exec-scope）不再嵌进插件
  assert.match(source, /export function execModeOf/)
  assert.match(source, /execInspect/)
  assert.match(source, /execModeNow/)
  assert.match(source, /EXEC_DENY/)
  assert.equal(/execVerdict|readScriptHead|grantedNow/.test(source), false, '命令路径判断那套不再嵌进插件')
  // 只 import node: 的内置模块（dsh 进程里加载它）
  for (const line of source.split('\n')) {
    if (/^\s*import\s/.test(line)) assert.match(line, /from 'node:(fs|os|path)'/, line)
  }
  // 不许出现钥匙
  assert.equal(/api[_-]?key/i.test(source), false)
})

test('bot 会话：改共用的 USER.md 放行；sidemate 根目录只在这一次工具调用期间可写，做完就撤', async () => {
  const mod = await loadPlugin()
  const root = resolve(scratch('sidemate-bot-scope-root-'))
  const desk = join(root, 'bots', 'desk')
  const session = { id: 's1' }
  const ctx = fakeCtx(desk)
  mod.apply(ctx, { sidemateRoot: root, sharedFiles: ['USER.md'] })

  const userFile = join(root, 'USER.md')
  const first = await callHook(ctx, toolExec('edit', session, { file_path: userFile }))
  assert.equal(first.passed, true, JSON.stringify(first.result))
  assert.deepEqual(ctx.granted.map((one) => one.dir), [realpathSync.native(root)], '写 USER.md 要登记 sidemate 根目录')
  assert.equal(first.liveDuring, 1, '工具跑的时候登记着')
  assert.equal(ctx.live.size, 0, '做完就撤')

  // 第二次写：再登记一次、再撤
  const second = await callHook(ctx, toolExec('edit', session, { file_path: userFile }))
  assert.equal(second.passed, true, JSON.stringify(second.result))
  assert.equal(second.liveDuring, 1)
  assert.equal(ctx.live.size, 0)

  // 工具出错也要撤
  await assert.rejects(callHook(ctx, toolExec('edit', session, { file_path: userFile }), () => { throw new Error('boom') }))
  assert.equal(ctx.live.size, 0, '出错也撤')
  // pre-execute 这一步只定放不放行，不登记（沙箱的写检查在工具真跑的时候）
  await ctx.hooks.get('tools/pre-execute')(toolExec('edit', session, { file_path: userFile }), () => 'next')
  assert.equal(ctx.live.size, 0)

  // 写了 USER.md 以后，同一个会话的别的写（自己工作区）不再带着根目录的放行
  const own = await callHook(ctx, toolExec('write', session, { file_path: join(desk, 'a.md') }))
  assert.equal(own.liveDuring, 0)
})

test('bot 会话：改别的 bot 的文件、任务文件夹都拒，话说清楚为什么', async () => {
  const mod = await loadPlugin()
  const root = resolve(scratch('sidemate-bot-scope-root-'))
  const desk = join(root, 'bots', 'desk')
  const session = { id: 's1' }
  const ctx = fakeCtx(desk)
  mod.apply(ctx, { sidemateRoot: root, sharedFiles: ['USER.md'] })

  const news = await callHook(ctx, toolExec('write', session, { file_path: join(root, 'bots', 'news', 'MEMORY.md') }))
  assert.equal(news.passed, false, '别的 bot 的文件不该放行')
  assert.equal(news.result.kind, 'deny')
  assert.match(news.result.reason, /USER\.md/)

  const task = await callHook(ctx, toolExec('write', session, { file_path: join(root, 'tasks', 't1', 'a.txt') }))
  assert.equal(task.passed, false, '任务文件夹不该放行')
  assert.equal(task.result.kind, 'deny')
})

// 0.5 定稿：工作目录是 bot 文件夹里的「资料」，bot 自己的规矩、名片、记忆在上一层
test('在「资料」里干：成品照常写；上一层的记忆能改（只在这一次登记 bot 文件夹）；规矩、名片锁着', async () => {
  const mod = await loadPlugin()
  const root = resolve(scratch('sidemate-bot-scope-root-'))
  const home = join(root, 'bots', 'desk')
  const work = join(home, 'files')
  mkdirSync(work, { recursive: true })
  const session = { id: 's1' }
  const ctx = fakeCtx(work)
  mod.apply(ctx, { sidemateRoot: root, sharedFiles: ['USER.md'] })
  const realHome = realpathSync.native(home)

  const product = await callHook(ctx, toolExec('write', session, { file_path: join(work, '周报.docx') }))
  assert.equal(product.passed, true)
  assert.equal(product.liveDuring, 0, '「资料」里的成品不用登记')

  for (const rel of ['MEMORY.md', 'memory/2026-12-07.md', 'routines/r1/reported.md', 'BOOTSTRAP.md']) {
    ctx.granted.length = 0
    const one = await callHook(ctx, toolExec('edit', session, { file_path: join(work, '..', rel) }))
    assert.equal(one.passed, true, rel + ' ' + JSON.stringify(one.result))
    assert.deepEqual(ctx.granted.map((g) => g.dir), [realHome], rel + '：只登记 bot 自己的文件夹')
    assert.equal(one.liveDuring, 1)
    assert.equal(ctx.live.size, 0, rel + '：做完就撤')
  }
  // 问完删掉 BOOTSTRAP.md：apply_patch 的 Delete File
  const bootstrap = await callHook(ctx, toolExec('apply_patch', session, { input: '*** Begin Patch\n*** Delete File: ../BOOTSTRAP.md\n*** End Patch' }))
  assert.equal(bootstrap.passed, true)

  for (const rel of ['AGENTS.md', 'IDENTITY.md', 'agents.md', '.sidemate/conversation.json', 'routines.md']) {
    const one = await callHook(ctx, toolExec('write', session, { file_path: join(work, '..', rel) }))
    assert.equal(one.passed, false, rel + ' 不该放行')
    assert.equal(one.result.kind, 'deny')
  }
  const locked = await callHook(ctx, toolExec('edit', session, { file_path: join(home, 'AGENTS.md') }))
  assert.match(locked.result.reason, /桌伴替用户管/)
  assert.match(locked.result.reason, /MEMORY\.md/)

  // 共用的 USER.md：从「资料」往上三层，照旧登记 sidemate 根目录
  ctx.granted.length = 0
  const user = await callHook(ctx, toolExec('edit', session, { file_path: join(work, '..', '..', '..', 'USER.md') }))
  assert.equal(user.passed, true)
  assert.deepEqual(ctx.granted.map((g) => g.dir), [realpathSync.native(root)])
})

test('在「资料」里干：根上不许写 AGENTS.md、MEMORY.md 这几个名字（dsh 会当规矩读），子文件夹里的不管', async () => {
  const mod = await loadPlugin()
  const root = resolve(scratch('sidemate-bot-scope-root-'))
  const work = join(root, 'bots', 'desk', 'files')
  mkdirSync(work, { recursive: true })
  const session = { id: 's1' }
  const ctx = fakeCtx(work)
  mod.apply(ctx, { sidemateRoot: root, sharedFiles: ['USER.md'] })
  for (const name of ['MEMORY.md', 'AGENTS.md', 'identity.md', 'BOOTSTRAP.md', 'USER.md']) {
    const one = await callHook(ctx, toolExec('write', session, { file_path: join(work, name) }))
    assert.equal(one.passed, false, name)
    assert.match(one.result.reason, /\.\.\/MEMORY\.md/)
  }
  const nested = await callHook(ctx, toolExec('write', session, { file_path: join(work, '模板', 'AGENTS.md') }))
  assert.equal(nested.passed, true, '子文件夹里的不归这条管')
  const fine = await callHook(ctx, toolExec('write', session, { file_path: join(work, '会议纪要.md') }))
  assert.equal(fine.passed, true)
})

test('在「资料」里干：别的 bot 的「资料」、别的 bot 的记忆都拒', async () => {
  const mod = await loadPlugin()
  const root = resolve(scratch('sidemate-bot-scope-root-'))
  const work = join(root, 'bots', 'desk', 'files')
  mkdirSync(work, { recursive: true })
  const session = { id: 's1' }
  const ctx = fakeCtx(work)
  mod.apply(ctx, { sidemateRoot: root, sharedFiles: ['USER.md'] })
  for (const target of [join(root, 'bots', 'news', 'files', 'a.md'), join(root, 'bots', 'news', 'MEMORY.md'), join(root, 'bots', 'AGENTS.md')]) {
    const one = await callHook(ctx, toolExec('write', session, { file_path: target }))
    assert.equal(one.passed, false, target)
  }
})

test('bot 会话：改自己文件夹里的文件照常放行，也不登记什么', async () => {
  const mod = await loadPlugin()
  const root = resolve(scratch('sidemate-bot-scope-root-'))
  const desk = join(root, 'bots', 'desk')
  const session = { id: 's1' }
  const ctx = fakeCtx(desk)
  mod.apply(ctx, { sidemateRoot: root, sharedFiles: ['USER.md'] })

  const own = await callHook(ctx, toolExec('write', session, { file_path: join(desk, 'MEMORY.md') }))
  assert.equal(own.passed, true, JSON.stringify(own.result))
  assert.equal(ctx.granted.length, 0, '自己的工作区不用登记')
})

test('bot 会话：sidemate 外面的地方不拦，交给 dsh 的沙箱', async () => {
  const mod = await loadPlugin()
  const root = resolve(scratch('sidemate-bot-scope-root-'))
  const desk = join(root, 'bots', 'desk')
  const session = { id: 's1' }
  const ctx = fakeCtx(desk)
  mod.apply(ctx, { sidemateRoot: root, sharedFiles: ['USER.md'] })

  const outside = await callHook(ctx, toolExec('write', session, { file_path: resolve('C:/other/x.txt') }))
  assert.equal(outside.passed, true, 'sidemate 外面不归这个插件管')
})

test('bot 会话：通过目录联接指向别的 bot 的文件也拒', async () => {
  const mod = await loadPlugin()
  const root = resolve(scratch('sidemate-bot-scope-root-'))
  const desk = join(root, 'bots', 'desk')
  const news = join(root, 'bots', 'news')
  mkdirSync(desk, { recursive: true })
  mkdirSync(news, { recursive: true })
  // 在自己文件夹里建一个指向别的 bot 文件夹的联接（Windows 上用 junction，不用管理员权限）
  symlinkSync(news, join(desk, 'link'), 'junction')
  const session = { id: 's1' }
  const ctx = fakeCtx(desk)
  mod.apply(ctx, { sidemateRoot: root, sharedFiles: ['USER.md'] })

  const viaLink = await callHook(ctx, toolExec('write', session, { file_path: join(desk, 'link', 'MEMORY.md') }))
  assert.equal(viaLink.passed, false, '走联接写到别的 bot 的文件不该放行')
  assert.equal(viaLink.result.kind, 'deny')
})

test('bot 会话：目标文件还不存在（新建）时判断照样对', async () => {
  const mod = await loadPlugin()
  const root = resolve(scratch('sidemate-bot-scope-root-'))
  const desk = join(root, 'bots', 'desk')
  mkdirSync(desk, { recursive: true })
  const session = { id: 's1' }
  const ctx = fakeCtx(desk)
  mod.apply(ctx, { sidemateRoot: root, sharedFiles: ['USER.md'] })

  const own = await callHook(ctx, toolExec('write', session, { file_path: join(desk, '还没建的.md') }))
  assert.equal(own.passed, true, JSON.stringify(own.result))

  const other = await callHook(ctx, toolExec('write', session, { file_path: join(root, 'bots', 'news', '还没建的.md') }))
  assert.equal(other.passed, false, '新建到别的 bot 的文件夹不该放行')
  assert.equal(other.result.kind, 'deny')
})

test('没有 sidemate 根：什么都不做（不挂钩子）', async () => {
  const mod = await loadPlugin()
  const root = resolve(scratch('sidemate-bot-scope-root-'))
  const desk = join(root, 'bots', 'desk')
  mkdirSync(desk, { recursive: true })
  const session = { id: 's1' }
  const ctx = fakeCtx(desk)
  mod.apply(ctx, { sidemateRoot: '' })

  assert.equal(ctx.hooks.has('tools/pre-execute'), false, 'sidemate 根为空就不该挂钩子')
  assert.equal(ctx.granted.length, 0)
})

test('bot 会话：apply_patch 的输入里写了别的 bot 的文件也拒', async () => {
  const mod = await loadPlugin()
  const root = resolve(scratch('sidemate-bot-scope-root-'))
  const desk = join(root, 'bots', 'desk')
  const session = { id: 's1' }
  const ctx = fakeCtx(desk)
  mod.apply(ctx, { sidemateRoot: root, sharedFiles: ['USER.md'] })

  const patched = await callHook(ctx, toolExec('apply_patch', session, { input: '*** Update File: ..\\news\\MEMORY.md\n+一行' }))
  assert.equal(patched.passed, false, '补丁里改了别的 bot 的文件不该放行')
  assert.equal(patched.result.kind, 'deny')
  assert.match(patched.result.reason, /USER\.md/)
})

test('bot 会话：USER.md 大小写不同也认得是共用文件', async () => {
  const mod = await loadPlugin()
  const root = resolve(scratch('sidemate-bot-scope-root-'))
  const desk = join(root, 'bots', 'desk')
  const session = { id: 's1' }
  const ctx = fakeCtx(desk)
  mod.apply(ctx, { sidemateRoot: root, sharedFiles: ['USER.md'] })

  const lower = await callHook(ctx, toolExec('write', session, { file_path: join(root, 'user.md') }))
  assert.equal(lower.passed, true, JSON.stringify(lower.result))
  assert.deepEqual(ctx.granted.map((one) => one.dir), [realpathSync.native(root)])
})

test('普通任务会话（cwd 不在 bots 下）：写哪儿都不管', async () => {
  const mod = await loadPlugin()
  const root = resolve(scratch('sidemate-bot-scope-root-'))
  const task = join(root, 'tasks', 't1')
  const session = { id: 's1' }
  const ctx = fakeCtx(task)
  mod.apply(ctx, { sidemateRoot: root, sharedFiles: ['USER.md'] })

  const one = await callHook(ctx, toolExec('write', session, { file_path: join(root, 'bots', 'news', 'MEMORY.md') }))
  assert.equal(one.passed, true, '普通任务会话不归这个插件管')
  assert.equal(ctx.granted.length, 0)
})

test('读别的伙伴（12-16 用户：照 OpenClaw，伙伴之间能互相看）：资料、记忆、规矩、对话记录直接读；放行清单、删掉的伙伴、bots 外的桌伴数据照旧拦；写照旧拦', async () => {
  const mod = await loadPlugin()
  const root = resolve(scratch('sidemate-bot-scope-root-'))
  const work = join(root, 'bots', 'desk', 'files')
  mkdirSync(work, { recursive: true })
  const news = join(root, 'bots', 'news')
  mkdirSync(join(news, 'files'), { recursive: true })
  mkdirSync(join(news, 'memory'), { recursive: true })
  mkdirSync(join(news, '.sidemate', 'archive'), { recursive: true })
  const gone = join(root, 'bots', 'bmold01')
  mkdirSync(join(gone, 'files'), { recursive: true })
  writeFileSync(join(gone, '.removed'), '{}')
  const session = { id: 's1' }
  const ctx = fakeCtx(work)
  mod.apply(ctx, { sidemateRoot: root, sharedFiles: ['USER.md'], findScopesFile: emptyScopes(root) })

  for (const target of [join(news, 'MEMORY.md'), join(news, 'memory', '2026-12-16.md'), join(news, 'files', '早报.docx'), join(news, '.sidemate', 'archive', 'a.json'), join(news, 'IDENTITY.md'), join(news, 'AGENTS.md')]) {
    const one = await callHook(ctx, toolExec('read', session, { file_path: target }))
    assert.equal(one.passed, true, target + ' 别的伙伴的该读得到')
  }
  const searched = await callHook(ctx, toolExec('glob', session, { pattern: '**/*.md', path: join(news, 'files') }))
  assert.equal(searched.passed, true, '在别的伙伴的资料里搜也行')
  // 放行清单（谁的都一样）：直接拒，说是桌伴自己管的
  for (const target of [join(news, 'grants.json'), join(news, 'grants-once.json')]) {
    const one = await callHook(ctx, toolExec('read', session, { file_path: target }))
    assert.equal(one.passed, false, target + ' 该拦')
    assert.equal(one.result.kind, 'deny', target + ' 不弹卡')
    assert.match(one.result.reason, /是桌伴自己管的/)
  }
  // 对着别的伙伴文件夹根列文件名（glob）：放行（12-16 x18 P3-2）；grep 会读内容，照旧拦
  const listed = await callHook(ctx, toolExec('glob', session, { pattern: 'memory/*.md', path: news }))
  assert.equal(listed.passed, true, '对着别的伙伴文件夹根 glob 该放行')
  // 删掉的伙伴、伙伴文件夹根上不在那几样里的、对着别的伙伴文件夹根 grep、删掉的伙伴根、整个 bots 文件夹：也直接拒，
  // 但那句话说能读的是哪几处，不说「伙伴不能看」（12-16 x15 P2）
  for (const exec of [
    toolExec('read', session, { file_path: join(gone, 'files', 'a.md') }),
    toolExec('read', session, { file_path: join(news, 'secret.txt') }),
    toolExec('grep', session, { pattern: 'x', path: news }),
    toolExec('glob', session, { pattern: '**/*.md', path: gone }),
    toolExec('glob', session, { pattern: '**/grants.json', path: join(root, 'bots') }),
  ]) {
    const one = await callHook(ctx, exec)
    assert.equal(one.passed, false, JSON.stringify(exec.arguments) + ' 该拦')
    assert.equal(one.result.kind, 'deny', JSON.stringify(exec.arguments) + ' 不弹卡')
    assert.match(one.result.reason, /不能整个读、整个搜.*files、MEMORY\.md、memory/)
    assert.doesNotMatch(one.result.reason, /伙伴不能看/)
  }
  // 写别的伙伴的照旧拦
  const write = await callHook(ctx, toolExec('write', session, { file_path: join(news, 'MEMORY.md'), content: 'x' }))
  assert.equal(write.passed, false, '只能看、不能改')

  const own = await callHook(ctx, toolExec('read', session, { file_path: join(work, 'a.md') }))
  assert.equal(own.passed, true, '自己工作区里的照常读')
  const rel = await callHook(ctx, toolExec('read', session, { file_path: 'a.md' }))
  assert.equal(rel.passed, true, '相对路径也认（按会话现在的目录算）')
})

test('读闸：没给的地方拒下，那句话里带着文件夹名；自己的记忆、共用的 USER.md、留的版本照常读', async () => {
  const mod = await loadPlugin()
  const root = resolve(scratch('sidemate-bot-scope-root-'))
  const home = join(root, 'bots', 'desk')
  const work = join(home, 'files')
  mkdirSync(work, { recursive: true })
  mkdirSync(join(home, '.sidemate', 'versions', '1'), { recursive: true })
  const session = { id: 's1' }
  const ctx = fakeCtx(work)
  mod.apply(ctx, { sidemateRoot: root, sharedFiles: ['USER.md'], findScopesFile: emptyScopes(root) })

  for (const rel of ['../MEMORY.md', '../memory/2026-12-13.md', '../.sidemate/versions/1/周报.docx', '../../../USER.md', '../../../bots/AGENTS.md', '../../../bots/sidemate-guide.md']) {
    const one = await callHook(ctx, toolExec('read', session, { file_path: rel }))
    assert.equal(one.passed, true, rel + ' 该读得到')
  }
  // 桌伴自己的数据（别的伙伴、记录、放行清单、钥匙）：照旧直接拒，权限卡也放行不了
  for (const target of [join(root, 'dsh', '.credentials.yaml'), join(home, 'grants.json'), join(root, 'data', 'usage.json')]) {
    const one = await callHook(ctx, toolExec('read', session, { file_path: target }))
    assert.equal(one.passed, false, target + ' 该拦')
    assert.equal(one.result.kind, 'deny')
    assert.match(one.result.reason, /是桌伴自己管的/)
  }
  // 别处没给的（12-16 用户：别一口拒）：发起审批、对话里弹卡问用户，那句话里带着文件夹名
  for (const target of ['C:/Windows/win.ini', resolve('C:/Users/别的用户/.ssh/id_rsa')]) {
    const one = await callHook(ctx, toolExec('read', session, { file_path: target }))
    assert.equal(one.passed, false, target + ' 不能直接读')
    assert.equal(one.result.kind, 'ask', target + ' 要问用户')
  }
  const asked = await callHook(ctx, toolExec('read', session, { file_path: 'C:/Windows/win.ini' }))
  assert.match(asked.result.reason, /「Windows」不在你能读的地方/)
  // read_image、office 那几个、编辑器的 view 都在同一道闸里
  for (const exec of [toolExec('read_image', session, { file_path: 'C:/Windows/a.png' }), toolExec('office_convert', session, { input: 'C:/Windows/a.doc', format: 'pdf' }), toolExec('str_replace_editor', session, { command: 'view', path: 'C:/Windows/a.txt' })]) {
    const one = await callHook(ctx, exec)
    assert.equal(one.passed, false, exec.name + ' 该拦')
  }
  // 编辑器不是看（改）的照旧走写那道，不在这里重复判
  const edit = await callHook(ctx, toolExec('str_replace_editor', session, { command: 'str_replace', path: join(work, 'a.txt'), old_str: 'a', new_str: 'b' }))
  assert.equal(edit.passed, true, '自己工作区里改文件照旧')
})

test('读闸：glob / grep 的搜索根也在闸里（没给 path 就是会话目录）；working_directory 的 cd 挪不出去', async () => {
  const mod = await loadPlugin()
  const root = resolve(scratch('sidemate-bot-scope-root-'))
  const work = join(root, 'bots', 'desk', 'files')
  mkdirSync(work, { recursive: true })
  const session = { id: 's1' }
  const ctx = fakeCtx(work)
  mod.apply(ctx, { sidemateRoot: root, sharedFiles: ['USER.md'], findScopesFile: emptyScopes(root) })

  assert.equal((await callHook(ctx, toolExec('glob', session, { pattern: '**/*.md' }))).passed, true, '搜索根是会话目录：照常')
  assert.equal((await callHook(ctx, toolExec('glob', session, { pattern: '**/*.md', path: join(work, '模板') }))).passed, true, '工作区里子文件夹：照常')
  assert.equal((await callHook(ctx, toolExec('glob', session, { pattern: '**/*.md', path: 'C:\\Windows' }))).passed, false, '搜索根指到系统目录：拦')
  assert.equal((await callHook(ctx, toolExec('grep', session, { pattern: 'x', path: 'C:/Users' }))).passed, false, 'grep 指到用户目录：拦')
  assert.equal((await callHook(ctx, toolExec('working_directory', session, { cd: 'C:\\Windows' }))).passed, false, 'cd 到外面：拦')
  assert.equal((await callHook(ctx, toolExec('working_directory', session, { cd: join(work, '模板') }))).passed, true, 'cd 到工作区里：照常')
  assert.equal((await callHook(ctx, toolExec('working_directory', session, {}))).passed, true, '光看目录（没给 cd）：不管')
})

test('读闸：用户中途加了文件夹、改了检索范围，下一次调用就生效（FOLDERS.md、范围文件每次现读）', async () => {
  const mod = await loadPlugin()
  const root = resolve(scratch('sidemate-bot-scope-root-'))
  const home = join(root, 'bots', 'desk')
  const work = join(home, 'files')
  mkdirSync(work, { recursive: true })
  const given = scratch('sidemate-given-')
  writeFileSync(join(given, '范文.txt'), '范文', 'utf8')
  const scopesFile = emptyScopes(root)
  const session = { id: 's1' }
  const ctx = fakeCtx(work)
  mod.apply(ctx, { sidemateRoot: root, sharedFiles: ['USER.md'], findScopesFile: scopesFile })
  const read = () => callHook(ctx, toolExec('read', session, { file_path: join(given, '范文.txt') }))

  assert.equal((await read()).passed, false, '还没给：读不到')
  // 「资料」里给了：FOLDERS.md 一写，下一次就能读
  writeFileSync(join(home, 'FOLDERS.md'), `# 你能看的文件夹\n\n- ${given}\n`, 'utf8')
  assert.equal((await read()).passed, true, '给了：读得到')
  // 收回了（FOLDERS.md 删了）：又读不到
  rmSync(join(home, 'FOLDERS.md'))
  assert.equal((await read()).passed, false, '收回了：又读不到')
  // 检索范围里加了：同样下一次就生效
  writeFileSync(scopesFile, `${JSON.stringify({ findScopes: [given] }, null, 2)}\n`, 'utf8')
  assert.equal((await read()).passed, true, '检索范围里加了：读得到')
  // 清空了：读不到
  writeFileSync(scopesFile, `${JSON.stringify({ findScopes: [] }, null, 2)}\n`, 'utf8')
  assert.equal((await read()).passed, false, '清空了：读不到')
})

test('撤销的文件夹记进排除名单（.sidemate\\folders-out.json）：检索范围盖着也读不到；同范围别的照常；重新加回又读得到', async () => {
  const mod = await loadPlugin()
  const root = resolve(scratch('sidemate-bot-scope-root-'))
  const home = join(root, 'bots', 'desk')
  const work = join(home, 'files')
  mkdirSync(work, { recursive: true })
  mkdirSync(join(home, '.sidemate'), { recursive: true })
  const desk = scratch('sidemate-desk-') // 当「桌面」
  const rec = join(desk, '录音稿')
  mkdirSync(rec, { recursive: true })
  writeFileSync(join(rec, 'x.txt'), 'x', 'utf8')
  writeFileSync(join(desk, '别的.txt'), 'x', 'utf8')
  const scopesFile = join(root, 'ability.json')
  writeFileSync(scopesFile, `${JSON.stringify({ findScopes: [desk] }, null, 2)}\n`, 'utf8')
  const session = { id: 's1' }
  const ctx = fakeCtx(work)
  mod.apply(ctx, { sidemateRoot: root, sharedFiles: ['USER.md'], findScopesFile: scopesFile })
  const read = (file) => callHook(ctx, toolExec('read', session, { file_path: file }))

  // 检索范围（当「桌面」）盖着它：没撤销之前读得到——撤销了还读得到就是问题（12-14 测试报告 P1-4）
  assert.equal((await read(join(rec, 'x.txt'))).passed, true, '范围里盖着：读得到')
  // 撤销（removeFolder 就是这么做的）：记进排除名单（检索范围盖着的也扣）
  writeFileSync(join(home, '.sidemate', 'folders-out.json'), `${JSON.stringify([{ path: rec, at: 1 }])}\n`, 'utf8')
  assert.equal((await read(join(rec, 'x.txt'))).passed, false, '撤销了（桌面还盖着它）：读不到')
  assert.equal((await read(join(desk, '别的.txt'))).passed, true, '桌面下别的文件：照常读')
  // 重新加回（addFolder 从名单里去掉）：又读得到
  rmSync(join(home, '.sidemate', 'folders-out.json'))
  assert.equal((await read(join(rec, 'x.txt'))).passed, true, '重新加回：又读得到')
})

// —— 「伙伴在我电脑上跑命令」那三档（设置 · 能力 · 权限页顶；0.5.2 第三批）——
// 存 ability.json 的 execMode（跟检索范围 findScopes 同一份文件），插件每次判断时现读：改了档，下一条命令就变
test('三档：照常＝命令直捷跑（不进权限卡，明写外面路径的也一样）；每次都问＝给了的文件夹里也问；从不＝一律拒、命令没跑、读文件照常', async () => {
  const mod = await loadPlugin()
  const root = resolve(scratch('sidemate-bot-scope-root-'))
  const work = join(root, 'bots', 'desk', 'files')
  mkdirSync(work, { recursive: true })
  writeFileSync(join(work, 'a.md'), '内容', 'utf8')
  const scopesFile = emptyScopes(root)
  const session = { id: 's1' }
  const ctx = fakeCtx(work)
  mod.apply(ctx, { sidemateRoot: root, sharedFiles: ['USER.md'], findScopesFile: scopesFile })
  const list = () => approvalFlow(ctx, toolExec('pwsh', session, { command: 'Get-ChildItem .\\模板' }))
  const outside = () => approvalFlow(ctx, toolExec('pwsh', session, { command: 'Get-Content C:/Users/别的用户/a.txt' }))
  const read = () => callHook(ctx, toolExec('read', session, { file_path: join(work, 'a.md') }))

  // 没存过（照常）：工作目录里的命令照常跑
  assert.equal((await list()).passed, true)
  // 照常档不拦命令：命令里明写没给的路径也直捷跑（读什么不拦了，写交给 dsh 的沙箱，越界由模型升权再问）
  const plain = await outside()
  assert.equal(plain.passed, true, '照常档：明写外面路径的命令也直捷跑（不回 ask）')
  assert.equal(plain.ran, true)
  // 每次都问：给了的文件夹（自己的工作区）里的 Get-ChildItem 也回 ask；没点允许不跑
  writeFileSync(scopesFile, `${JSON.stringify({ findScopes: [], execMode: 'always' })}\n`, 'utf8')
  const asked = await list()
  assert.equal(asked.gate.kind, 'ask', '每次都问：照常档里直捷跑的也要问')
  assert.ok(typeof asked.gate.reason === 'string' && asked.gate.reason !== '', '审批带着理由（用户在设置里把跑命令设成了每次都问）')
  assert.equal(asked.ran, false)
  // 用户点了「允许一次」：这一条接着跑（下一句照问）
  const allowed = await approvalFlow(ctx, toolExec('pwsh', session, { command: 'Get-ChildItem .\\模板' }), 'allow')
  assert.equal(allowed.ran, true)
  // 从不：一律拒，那句话里说清是用户关的、去哪打开；命令没跑；读文件照常
  writeFileSync(scopesFile, `${JSON.stringify({ findScopes: [], execMode: 'never' })}\n`, 'utf8')
  const denied = await list()
  assert.equal(denied.gate.kind, 'deny')
  assert.match(denied.gate.reason, /关掉了跑命令/)
  assert.match(denied.gate.reason, /设置/)
  assert.equal(denied.ran, false, '从不：命令没跑')
  assert.equal((await read()).passed, true, '读文件照常')
  // 坏文件、不认得的值：当「照常」
  writeFileSync(scopesFile, '不是 json', 'utf8')
  assert.equal((await list()).passed, true, '坏文件当照常')
  writeFileSync(scopesFile, `${JSON.stringify({ execMode: '别的' })}\n`, 'utf8')
  assert.equal((await list()).passed, true, '不认得的值当照常')
})

test('三档：点过「以后这类都允许」的不再让命令跳过「每次都问」（升权不吃放行清单）', async () => {
  const mod = await loadPlugin()
  const root = resolve(scratch('sidemate-bot-scope-root-'))
  const home = join(root, 'bots', 'desk')
  const work = join(home, 'files')
  mkdirSync(work, { recursive: true })
  const given = scratch('sidemate-given-')
  const scopesFile = emptyScopes(root)
  const session = { id: 's1' }
  const ctx = fakeCtx(work)
  mod.apply(ctx, { sidemateRoot: root, sharedFiles: ['USER.md'], findScopesFile: scopesFile })
  writeFileSync(join(home, 'grants.json'), `${JSON.stringify([{ id: 'g1', act: 'change', folder: given, at: 1, uses: 0 }])}\n`, 'utf8')
  const one = () => approvalFlow(ctx, toolExec('pwsh', session, { command: `Get-ChildItem "${given}"` }))

  assert.equal((await one()).passed, true, '照常档：本来就不问（点过没点过都直捷跑）')
  writeFileSync(scopesFile, `${JSON.stringify({ findScopes: [], execMode: 'always' })}\n`, 'utf8')
  assert.equal((await one()).gate.kind, 'ask', '每次都问：点过「始终允许」的也照问')
})

test('三档：普通任务文件夹的会话——「每次都问」也问、「从不」也拒；照常档不管它们；文件工具照旧不归插件管', async () => {
  const mod = await loadPlugin()
  const root = resolve(scratch('sidemate-bot-scope-root-'))
  const plain = join(root, 'tasks', 't1')
  mkdirSync(plain, { recursive: true })
  const scopesFile = emptyScopes(root)
  const session = { id: 's2' }
  const ctx = fakeCtx(plain)
  mod.apply(ctx, { sidemateRoot: root, sharedFiles: ['USER.md'], findScopesFile: scopesFile })
  const one = () => approvalFlow(ctx, toolExec('pwsh', session, { command: 'Get-ChildItem' }))

  assert.equal((await one()).passed, true, '照常：普通任务会话不归命令闸管（交给 dsh 自己的沙箱）')
  writeFileSync(scopesFile, `${JSON.stringify({ findScopes: [], execMode: 'always' })}\n`, 'utf8')
  assert.equal((await one()).gate.kind, 'ask', '每次都问：普通任务会话的命令也问')
  writeFileSync(scopesFile, `${JSON.stringify({ findScopes: [], execMode: 'never' })}\n`, 'utf8')
  const denied = await one()
  assert.equal(denied.gate.kind, 'deny', '从不：普通任务会话的命令也拒')
  assert.equal(denied.ran, false)
  // 这两档只管命令：普通任务会话的文件工具照旧不归插件管
  const written = await callHook(ctx, toolExec('write', session, { file_path: join(root, 'bots', 'news', 'MEMORY.md') }))
  assert.equal(written.passed, true, '普通任务会话写文件不归插件管（照旧）')
})

// 补丁文字里值都是 JSON.stringify 写的，所以按行找 key、值用 JSON.parse 解回来就行（不引 YAML 解析器）。
function patchEntry(text) {
  const line = (key) => {
    const found = text.split('\n').find((one) => one.trim().startsWith(key + ':'))
    assert.ok(found, '补丁里没有 ' + key + ' 这一行：\n' + text)
    return JSON.parse(found.trim().slice(key.length + 1).trim())
  }
  return { name: line('name'), sidemateRoot: line('sidemateRoot'), sharedFiles: line('sharedFiles'), appRoots: line('appRoots'), findScopesFile: line('findScopesFile'), tempRoot: line('tempRoot') }
}

test('补丁：插一行自己的插件，路径用 JSON 写法（反斜杠、中文都不出错）；读闸要的三样也进 config', () => {
  const text = botScopePatchYaml('C:\\Users\\梁工\\patches\\bot-scope-plugin.mjs', {
    sidemateRoot: 'C:\\Users\\梁工\\sidemate',
    sharedFiles: ['USER.md'],
    appRoots: ['C:\\Program Files\\Sidemate\\resources\\app\\app\\skills'],
    findScopesFile: 'C:\\Users\\梁工\\sidemate\\ability.json',
    tempRoot: 'C:\\Users\\梁工\\sidemate\\temp',
  })
  assert.match(text, /- insert:/)
  assert.match(text, /id: sidemate-bot-scope/)
  const entry = patchEntry(text)
  assert.equal(entry.name, 'C:\\Users\\梁工\\patches\\bot-scope-plugin.mjs')
  assert.equal(entry.sidemateRoot, 'C:\\Users\\梁工\\sidemate')
  assert.deepEqual(entry.sharedFiles, ['USER.md'])
  assert.deepEqual(entry.appRoots, ['C:\\Program Files\\Sidemate\\resources\\app\\app\\skills'])
  assert.equal(entry.findScopesFile, 'C:\\Users\\梁工\\sidemate\\ability.json')
  assert.equal(entry.tempRoot, 'C:\\Users\\梁工\\sidemate\\temp')
})

test('补丁：共用文件可以多写几个；读闸那三样没给就空着（插件自己退回数据根下的常规位置）', () => {
  const text = botScopePatchYaml('C:/tmp/patches/bot-scope-plugin.mjs', {
    sidemateRoot: 'C:/tmp/sidemate',
    sharedFiles: ['USER.md', '共同约定.md'],
  })
  const entry = patchEntry(text)
  assert.deepEqual(entry.sharedFiles, ['USER.md', '共同约定.md'])
  assert.deepEqual(entry.appRoots, [])
  assert.equal(entry.findScopesFile, '')
  assert.equal(entry.tempRoot, '')
})

test('写到 <家>/patches/ 下：插件和补丁一起给出；写不动就返回 null', () => {
  const home = scratch('sidemate-bot-scope-home-')
  const root = resolve(join(home, 'sidemate'))
  const written = writeBotScopePlugin({ home, sidemateRoot: root })
  assert.ok(written, '插件没写出来')
  assert.equal(written.pluginPath, join(home, 'patches', 'bot-scope-plugin.mjs'))
  assert.match(readFileSync(written.pluginPath, 'utf8'), /sidemate-bot-scope/)
  const entry = patchEntry(written.patchText)
  assert.equal(entry.name, written.pluginPath)
  assert.equal(entry.sidemateRoot, root)
  // 家目录不对就写不了
  assert.equal(writeBotScopePlugin({ home: '', sidemateRoot: root }), null)
  assert.equal(writeBotScopePlugin({ home, sidemateRoot: '' }), null)
})
