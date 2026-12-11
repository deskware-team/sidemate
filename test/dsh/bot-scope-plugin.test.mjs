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

function toolExec(name, session, args) {
  return { name, arguments: args, agent: { session } }
}

test('插件源码：名字、注入的工具、拒绝的话都在', () => {
  const source = botScopePluginSource()
  assert.match(source, /export const name = 'sidemate-bot-scope'/)
  assert.match(source, /export const inject = \['tools', 'sandboxPolicy', 'workingDirectory'\]/)
  assert.match(source, /ctx\.on\('tools\/pre-execute'/)
  assert.match(source, /ctx\.on\('tools\/execute'/)
  assert.match(source, /registerWritableRoot\(exec\.agent\.session, seen\.grant\)/)
  assert.match(source, /USER\.md/)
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

test('不是改文件的工具（read）：不管', async () => {
  const mod = await loadPlugin()
  const root = resolve(scratch('sidemate-bot-scope-root-'))
  const desk = join(root, 'bots', 'desk')
  const session = { id: 's1' }
  const ctx = fakeCtx(desk)
  mod.apply(ctx, { sidemateRoot: root, sharedFiles: ['USER.md'] })

  const read = await callHook(ctx, toolExec('read', session, { file_path: join(root, 'bots', 'news', 'MEMORY.md') }))
  assert.equal(read.passed, true, '读别的 bot 的文件这里不管（dsh 的沙箱只管写）')
})

// 补丁文字里值都是 JSON.stringify 写的，所以按行找 key、值用 JSON.parse 解回来就行（不引 YAML 解析器）。
function patchEntry(text) {
  const line = (key) => {
    const found = text.split('\n').find((one) => one.trim().startsWith(key + ':'))
    assert.ok(found, '补丁里没有 ' + key + ' 这一行：\n' + text)
    return JSON.parse(found.trim().slice(key.length + 1).trim())
  }
  return { name: line('name'), sidemateRoot: line('sidemateRoot'), sharedFiles: line('sharedFiles') }
}

test('补丁：插一行自己的插件，路径用 JSON 写法（反斜杠、中文都不出错）', () => {
  const text = botScopePatchYaml('C:\\Users\\梁工\\patches\\bot-scope-plugin.mjs', {
    sidemateRoot: 'C:\\Users\\梁工\\sidemate',
    sharedFiles: ['USER.md'],
  })
  assert.match(text, /- insert:/)
  assert.match(text, /id: sidemate-bot-scope/)
  const entry = patchEntry(text)
  assert.equal(entry.name, 'C:\\Users\\梁工\\patches\\bot-scope-plugin.mjs')
  assert.equal(entry.sidemateRoot, 'C:\\Users\\梁工\\sidemate')
  assert.deepEqual(entry.sharedFiles, ['USER.md'])
})

test('补丁：共用文件可以多写几个', () => {
  const text = botScopePatchYaml('C:/tmp/patches/bot-scope-plugin.mjs', {
    sidemateRoot: 'C:/tmp/sidemate',
    sharedFiles: ['USER.md', '共同约定.md'],
  })
  const entry = patchEntry(text)
  assert.deepEqual(entry.sharedFiles, ['USER.md', '共同约定.md'])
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
