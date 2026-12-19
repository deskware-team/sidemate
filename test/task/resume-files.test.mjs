// 重新打开一条旧对话再问一句：整段对话放过的材料不跟着这一句走。
// 打开时这些材料只当「认得」（工作区里还有那份拷贝），不当这一句的附件；
// 工作区里的副本被收拾掉了（程序退出时清场）也一样：那一堆旧材料不跟着新的一句走。

import assert from 'node:assert/strict'
import test from 'node:test'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { createRunner } from '../../app/task/run.mjs'
import { createHistory } from '../../app/task/history.mjs'

const roots = []
const delay = (ms) => new Promise((done) => setTimeout(done, ms))

test.after(() => {
  for (const dir of roots) { try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* Windows 上删不掉就留给系统清 */ } }
})

// 假壳：工作区和材料副本都真拷（跟真跑的一样），dsh 那一轮由测试自己收尾
// build()：再来一个「程序」（重新打开这条对话，就像程序重启以后再打开）
function harness(over = {}) {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-resume-'))
  roots.push(root)
  const ws = join(root, '桌伴', 'tasks', '20261203010101')
  const history = createHistory({ tasksDir: join(root, '桌伴', 'tasks'), newsDir: join(root, '桌伴', 'news') })
  const write = (path, text) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); return path }
  const copy = (paths) => {
    mkdirSync(join(ws, 'received'), { recursive: true })
    return paths.map((from) => {
      const to = join(ws, 'received', basename(from))
      copyFileSync(from, to)
      return { from, to }
    })
  }
  const build = () => {
    const seen = { run: [], prepare: [] }
    const runner = createRunner({
      root: () => join(root, '桌伴'),
      model: () => ({ ok: true, apiKey: 'test-key', env: {}, patchTexts: [], model: { value: 'deepseek/chat', effort: null }, vendor: '测试通道' }),
      log: () => {},
      onPet: () => {},
      onRecent: () => {},
      history,
      copyMaterials: (input) => ({ copied: copy(input.paths), skipped: [] }),
      prepareTask: (input) => {
        seen.prepare.push(input)
        mkdirSync(ws, { recursive: true })
        return { kind: 'files', workspace: ws, copied: copy(input.paths), skipped: [], snapshot: [] }
      },
      snapshotWorkspace: () => [],
      finishTask: () => ({ snapshot: [], outputs: [] }),
      deliverOutput: (input) => ({ to: input.name, name: input.name, locked: false }),
      clearWorkspace: () => {},
      runTask: (options) => {
        seen.run.push(options)
        return { sessionId: 's1', cancel() { this.cancelled = true }, done: Promise.resolve({ type: 'end', taskId: options.taskId, at: 9, status: 'done' }) }
      },
      ...(over.deps || {}),
    })
    return { runner, seen }
  }
  return { ...build(), build, root, ws, write, history }
}

async function settled(runner, phase) {
  for (let i = 0; i < 400 && runner.view().phase !== phase; i += 1) await delay(5)
  assert.equal(runner.view().phase, phase)
}

// 一条放了几十份材料的旧对话：跑一轮、记下对话
async function made(h, count = 30) {
  const many = []
  for (let i = 0; i < count; i += 1) many.push(h.write(join(h.root, `材料${i}.md`), `内容${i}`))
  h.runner.drop(many)
  h.runner.act({ type: 'send', text: '把这几十份材料汇总一下' })
  await settled(h.runner, 'done')
  assert.equal(h.seen.run.length, 1)
  const id = h.history.list()[0].id
  const record = h.history.get(id)
  assert.equal((record.resume.files || []).length, count, '记录里挂着这些材料')
  return id
}

test('打开带 30 份材料的旧对话再说一句：那 30 份不跟着这一句走', async () => {
  const h = harness()
  const id = await made(h)
  // 重新打开这条对话（另一个「程序」接着看）
  const two = h.build()
  assert.ok(two.runner.openHistory(id).ok)
  assert.equal(two.runner.view().phase, 'done')
  two.runner.act({ type: 'send', text: '再补一段' })
  await settled(two.runner, 'done')
  assert.equal(two.seen.run.length, 1)
  assert.deepEqual((two.seen.run[0].files || []).map((one) => one.name), [], '那 30 份不跟着这一句走')
  assert.equal(two.seen.run[0].prompt, '再补一段')
})

test('以前没收下的那份：重开以后不挂回输入框，也不跟着下一句走', async () => {
  let h = null
  // 这一轮有一份没收下（12-15 起不拦大小、类型，还会跳过的是拷的时候被别的程序占着这种）：工作区里没有它
  h = harness({
    deps: {
      prepareTask: (input) => {
        const held = input.paths.find((p) => p.endsWith('被占着.md'))
        const rest = input.paths.filter((p) => p !== held)
        mkdirSync(join(h.ws, 'received'), { recursive: true })
        const copied = rest.map((from) => {
          const to = join(h.ws, 'received', basename(from))
          copyFileSync(from, to)
          return { from, to }
        })
        return { kind: 'files', workspace: h.ws, copied, skipped: held ? [{ path: held, reason: 'unreadable' }] : [], snapshot: [] }
      },
    },
  })
  const held = h.write(join(h.root, '被占着.md'), '被占着')
  const doc = h.write(join(h.root, '甲.md'), '内容')
  h.runner.drop([held, doc])
  h.runner.act({ type: 'send', text: '看看这几份' })
  await settled(h.runner, 'done')
  const id = h.history.list()[0].id
  // 气泡里那块灰着、写着为什么没收下
  const rec = h.history.get(id)
  const chip = (rec.messages[0].files || []).find((one) => one.name === '被占着.md')
  assert.equal(chip.skip, 'locked')
  assert.equal(chip.path, '', '没收下的那份没有工作区里的副本')
  // 对话里不再出「这几份没收下」那行灰字（只在给模型的话前面带一句）
  assert.equal(h.runner.view().blocks.some((one) => one.kind === 'note' && /没收下/.test(one.text)), false)
  assert.match(h.seen.run[0].prompt, /被占着\.md/)

  // 重新打开这条对话（另一个「程序」接着看）：那份不挂回输入框
  const two = h.build()
  assert.ok(two.runner.openHistory(id).ok)
  assert.deepEqual(two.runner.view().tags.map((one) => one.name), [], '没收下的那份不挂回输入框')
  two.runner.act({ type: 'send', text: '再问一句' })
  await settled(two.runner, 'done')
  assert.deepEqual((two.seen.run[0].files || []).map((one) => one.name), [], '它也不跟着下一句走')
})

test('会话没了（记录里没有会话号）：旧材料不跟着这一句走，话里列个单子', async () => {
  const h = harness()
  const id = await made(h)
  h.history.setSession(id, null) // 会话没了：这一轮开新的，模型不记得早先那几份
  const two = h.build()
  assert.ok(two.runner.openHistory(id).ok)
  two.runner.act({ type: 'send', text: '再补一段' })
  await settled(two.runner, 'done')
  const run = two.seen.run[0]
  assert.deepEqual((run.files || []).map((one) => one.name), [], '旧材料不跟着这一句走')
  assert.ok(run.prompt.includes('材料0.md'), '话里列个单子，说清那几份还在工作区里')
  assert.ok(run.prompt.includes('等 30 份'), '单子太长就报个数')
})

test('工作区里的副本被收拾掉了（程序退出时清场）：旧材料还是不跟着这一句走', async () => {
  const h = harness()
  const id = await made(h)
  // 副本没了（清场），只剩记录里那一份清单
  rmSync(join(h.ws, 'received'), { recursive: true, force: true })
  const two = h.build()
  assert.ok(two.runner.openHistory(id).ok)
  two.runner.act({ type: 'send', text: '再补一段' })
  await settled(two.runner, 'done')
  assert.deepEqual((two.seen.run[0].files || []).map((one) => one.name), [], '旧材料不当这一句的附件')
})
