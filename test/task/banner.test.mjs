// 任务窗报错横幅（深测 setup P1-5、P2-14）：
// - 配置类的错（密钥不对、模型不在了、自定义线路连不上）横幅都给「去设置」；DeepSeek、通行证连不上多半是网断了，照旧只给「重试」；
// - 自动重试用完、这一轮停下来以后，流里那行「重新连接中（第 5 次，最多 5 次）」换成最后的状态；
// - 退出通行证以后（默认被换回没填密钥的 DeepSeek）任务窗发一句：说通行证退出了，按钮去通行证页，不给「重试」。

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { createRunner } from '../../app/task/run.mjs'
import { createTask, reduceTask, toTaskView } from '../../app/task/state.mjs'
import { passOut, usedPassIn } from '../../app/task/pass-out.mjs'
import { t } from '../../app/copy/copy.mjs'

const roots = []
const delay = (ms) => new Promise((done) => setTimeout(done, ms))
after(() => { for (const dir of roots) { try { rmSync(dir, { recursive: true, force: true }) } catch { /* 留给系统清 */ } } })
const feed = (state, event) => reduceTask(state, event).state
async function until(predicate) {
  for (let i = 0; i < 300 && !predicate(); i += 1) await delay(5)
  assert.ok(predicate(), 'condition not reached')
}

const working = () => feed(createTask(), { type: 'send', text: '你好', runId: 'r1' })
const actions = (view) => view.banner.buttons.map((one) => one.action)

test('自定义线路连不上（TRANSPORT）：接口地址多半写错了，横幅给「去设置」；DeepSeek、通行证连不上照旧只给「重试」', () => {
  const custom = feed(working(), { type: 'error', taskId: 'r1', reason: 'network', dshCode: 'TRANSPORT', raw: 'Connection error.: bad port', route: 'custom' })
  assert.deepEqual(actions(toTaskView(custom)), ['settings', 'retry'])
  for (const route of ['deepseek', 'sidepass', undefined]) {
    const other = feed(working(), { type: 'error', taskId: 'r1', reason: 'network', dshCode: 'TRANSPORT', route })
    assert.deepEqual(actions(toTaskView(other)), ['retry'], String(route))
  }
  // 密钥不对、没填：本来就给「去设置」
  const key = feed(working(), { type: 'error', taskId: 'r1', reason: 'key', dshCode: 'AUTH', status: 401 })
  assert.deepEqual(actions(toTaskView(key)), ['settings', 'retry'])
})

test('主进程那头：这一轮走的哪类线路跟着报错一起送到横幅（自定义线路连不上给「去设置」）', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-banner-'))
  roots.push(root)
  const runner = createRunner({
    root: () => join(root, '桌伴'),
    model: () => ({ ok: true, apiKey: '', env: {}, patchTexts: [], model: { value: 'custom/x', effort: null }, vendor: '测试线路', route: 'custom' }),
    log: () => {},
    onPet: () => {},
    prepareTask: () => ({ kind: 'files', workspace: join(root, 'ws'), copied: [], skipped: [], snapshot: [] }),
    clearWorkspace: () => {},
    runTask: (options) => {
      options.onEvent({ type: 'retry', taskId: options.taskId, kind: 'network', code: 'TRANSPORT', retry: 5, maxRetries: 5, delayMs: 2000 })
      options.onEvent({ type: 'error', taskId: options.taskId, reason: 'network', dshCode: 'TRANSPORT', raw: 'Connection error.: bad port' })
      return { sessionId: 's1', cancel() {}, done: Promise.resolve({ type: 'end', taskId: options.taskId, status: 'error' }) }
    },
  })
  runner.act({ type: 'send', text: '你好' })
  await until(() => runner.view().phase === 'error')
  const view = runner.view()
  assert.deepEqual(actions(view), ['settings', 'retry'])
  // 流里那行等待换成了最后的状态
  assert.equal(view.blocks.some((one) => one.kind === 'wait'), false)
  assert.ok(view.blocks.some((one) => one.kind === 'note' && one.text === '自动重试了 5 次，没有成功'), JSON.stringify(view.blocks))
})

test('自动重试用完：那行「重新连接中（第 5 次，最多 5 次）」换成「自动重试了 5 次，没有成功」，不再像还在连；停在这儿（模型忙）也一样', () => {
  let s = working()
  s = feed(s, { type: 'wait', taskId: 'r1', kind: 'network', seconds: 2, retry: 5, max: 5 })
  assert.equal(toTaskView(s).blocks.filter((one) => one.kind === 'wait').length, 1)
  const failed = feed(s, { type: 'error', taskId: 'r1', reason: 'network' })
  const blocks = toTaskView(failed).blocks
  assert.equal(blocks.some((one) => one.kind === 'wait'), false)
  const last = blocks.filter((one) => one.kind === 'note')
  assert.deepEqual(last.map((one) => [one.text, one.buttons.length]), [['自动重试了 5 次，没有成功', 0]])
  // 模型一直忙：停在这儿
  let busy = working()
  busy = feed(busy, { type: 'wait', taskId: 'r1', kind: 'busy', seconds: 30, retry: 5, max: 5 })
  busy = feed(busy, { type: 'error', taskId: 'r1', reason: 'busy', dshCode: 'RATE_LIMIT', status: 429 })
  assert.equal(busy.phase, 'paused')
  assert.deepEqual(toTaskView(busy).blocks.filter((one) => one.kind === 'note').map((one) => one.text), ['自动重试了 5 次，没有成功'])
  // 没等过重试就停了：不多出这一行
  const plain = feed(working(), { type: 'error', taskId: 'r1', reason: 'network' })
  assert.equal(toTaskView(plain).blocks.some((one) => one.kind === 'note'), false)
})

test('通行证退出了：横幅说通行证退出了、重新登录或换个模型，只有一个钮去通行证页（不给「重试」）', () => {
  const s = feed(working(), { type: 'error', taskId: 'r1', reason: 'pass', code: 'Si101' })
  const view = toTaskView(s)
  assert.equal(view.banner.text, '桌伴通行证已退出，重新登录或换个模型')
  assert.deepEqual(view.banner.buttons, [{ action: 'pass', label: '重新登录' }])
  assert.equal(t('pass.out'), '桌伴通行证已退出，重新登录或换个模型')
})

test('通行证退出了：告诉小岛的那条报错带上 go: pass 和横幅那句（小岛照着说、按钮去通行证页）；别的错不带', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-banner-pet-'))
  roots.push(root)
  const pets = []
  let reason = 'pass'
  const runner = createRunner({
    root: () => join(root, '桌伴'),
    model: () => ({ ok: false, reason, code: 'Si101', stop: 'noKey', vars: { vendor: 'DeepSeek' } }),
    log: () => {},
    onPet: (event) => pets.push(event),
    prepareTask: () => ({ kind: 'files', workspace: join(root, 'ws'), copied: [], skipped: [], snapshot: [] }),
    clearWorkspace: () => {},
    runTask: () => assert.fail('算不通模型就不该起 dsh'),
  })
  runner.act({ type: 'send', text: '你好' })
  await until(() => runner.view().phase === 'error')
  const told = pets.filter((one) => one.type === 'error')
  assert.equal(told.length, 1)
  assert.equal(told[0].go, 'pass')
  assert.equal(told[0].message, t('pass.out'))
  reason = 'key'
  runner.act({ type: 'retry' })
  await until(() => pets.filter((one) => one.type === 'error').length === 2)
  // 没填密钥是配置错：小岛的「去设置」打开模型页
  assert.equal(pets.filter((one) => one.type === 'error')[1].go, 'models')
})

test('横幅上的「重新登录」打开设置的通行证页', () => {
  const opened = []
  const runner = createRunner({ log: () => {}, onPet: () => {}, openSettings: (page) => opened.push(page) })
  runner.act({ type: 'pass' })
  runner.act({ type: 'settings' })
  assert.deepEqual(opened, ['user', 'models'])
})

test('分得清：清单里没有通行证了、默认被换回 DeepSeek、又没填 DeepSeek 密钥、这台电脑用过通行证——才说通行证退出了', () => {
  const refused = { ok: false, reason: 'key', code: 'Si101', stop: 'noKey', vars: { vendor: 'DeepSeek' }, message: 'DeepSeek 密钥未填写' }
  const loggedOut = { default: { entry: 'deepseek', model: 'deepseek-flash' }, entries: [{ id: 'deepseek', kind: 'deepseek' }] }
  const used = () => true
  assert.equal(passOut(refused, { catalog: loggedOut, usedPass: used }).reason, 'pass')
  assert.equal(passOut(refused, { catalog: loggedOut, usedPass: used }).code, 'Si101')
  // 从来没用过通行证：照旧说 DeepSeek 密钥未填写
  assert.equal(passOut(refused, { catalog: loggedOut, usedPass: () => false }), refused)
  // 通行证还登着（条目还在）：不是这回事
  const still = { ...loggedOut, entries: [...loggedOut.entries, { id: 'sidepass', pass: true, kind: 'custom' }] }
  assert.equal(passOut(refused, { catalog: still, usedPass: used }), refused)
  // 默认是别的线路、或者这个任务选的是别的线路
  assert.equal(passOut(refused, { catalog: { ...loggedOut, default: { entry: 'c1', model: 'm' } }, usedPass: used }), refused)
  assert.equal(passOut(refused, { catalog: loggedOut, choice: { entry: 'c1', model: 'm' }, usedPass: used }), refused)
  // 密钥坏了、能用的：不动
  const broken = { ...refused, stop: 'keyBroken' }
  assert.equal(passOut(broken, { catalog: loggedOut, usedPass: used }), broken)
  const ok = { ok: true, route: 'deepseek' }
  assert.equal(passOut(ok, { catalog: loggedOut, usedPass: used }), ok)
})

test('用过通行证没有：看用量记录里有没有走通行证那条线的一轮（记录坏了、没有当没用过）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-pass-'))
  roots.push(dir)
  assert.equal(usedPassIn(dir), false)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'usage.json'), JSON.stringify({ version: 1, records: [{ name: 'x', at: 1, route: 'deepseek' }], rounds: [] }))
  assert.equal(usedPassIn(dir), false)
  writeFileSync(join(dir, 'usage.json'), JSON.stringify({ version: 1, records: [], rounds: [{ at: 1, route: 'sidepass', outcome: 'done' }] }))
  assert.equal(usedPassIn(dir), true)
  writeFileSync(join(dir, 'usage.json'), '坏了')
  assert.equal(usedPassIn(dir), false)
})
