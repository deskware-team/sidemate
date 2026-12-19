// 任务窗报错横幅（深测 setup P1-5、P2-14；12-15 审过的按钮和字）：
// - 密钥无效、模型不在了：只给「设置」；自定义线路连不上给「设置」「重试」；DeepSeek、通行证连不上多半是网断了，只给「重试」；
// - 通行证线路的钥匙 / 额度类错照服务器回的种类说（体验码无效 → 「设置」；已达到使用限额、用户受限 → 「重试」）；DeepSeek 余额不足 → 「重试」；
// - 横幅后面那截服务商原话只接 DeepSeek 的（官方线路、通行证），钥匙 / 通行证 / 余额那几句不接；原话是 JSON 只取 message；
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
const labels = (view) => view.banner.buttons.map((one) => one.label)

test('自定义线路连不上（TRANSPORT）：接口地址多半写错了，横幅给「设置」「重试」；DeepSeek、通行证连不上只给「重试」', () => {
  const custom = feed(working(), { type: 'error', taskId: 'r1', reason: 'network', dshCode: 'TRANSPORT', raw: 'Connection error.: bad port', route: 'custom' })
  assert.deepEqual(actions(toTaskView(custom)), ['settings', 'retry'])
  assert.deepEqual(labels(toTaskView(custom)), [t('desk.goSettings'), t('output.retry')])
  assert.equal(t('desk.goSettings'), '设置')
  assert.equal(toTaskView(custom).banner.text, t('stops.broken'))
  // 自定义线路：服务商原话不接
  assert.equal(toTaskView(custom).banner.raw, '')
  for (const route of ['deepseek', 'sidepass', undefined]) {
    const other = feed(working(), { type: 'error', taskId: 'r1', reason: 'network', dshCode: 'TRANSPORT', route })
    assert.deepEqual(actions(toTaskView(other)), ['retry'], String(route))
  }
  // 密钥不对、没填：只给「设置」（不再带「重试」）
  const key = feed(working(), { type: 'error', taskId: 'r1', reason: 'key', dshCode: 'AUTH', status: 401 })
  assert.deepEqual(actions(toTaskView(key)), ['settings'])
  assert.deepEqual(labels(toTaskView(key)), ['设置'])
  assert.equal(toTaskView(key).banner.text, '密钥无效')
  for (const dshCode of ['MISSING_CREDENTIAL', 'INVALID_CREDENTIAL']) {
    const one = feed(working(), { type: 'error', taskId: 'r1', reason: 'key', dshCode })
    assert.equal(toTaskView(one).banner.text, '密钥无效', dshCode)
    assert.deepEqual(actions(toTaskView(one)), ['settings'], dshCode)
  }
  // 模型不在了：也只给「设置」
  const missing = feed(working(), { type: 'error', taskId: 'r1', reason: 'missing', code: 'Si103', stop: 'missing' })
  assert.deepEqual(actions(toTaskView(missing)), ['settings'])
  // 服务出错（5xx）：跟连不上一样说「模型服务暂不可用」，停在这儿只给「继续」
  const server = feed(working(), { type: 'error', taskId: 'r1', reason: 'server', dshCode: 'SERVER', status: 503 })
  assert.equal(toTaskView(server).banner.text, t('stops.broken'))
  assert.deepEqual(actions(toTaskView(server)), ['continue'])
  // 不再有「切换模型」
  for (const view of [custom, key, missing, server].map((s) => toTaskView(s))) {
    assert.equal(view.banner.buttons.some((one) => one.label === '切换模型' || one.label === '去设置'), false)
  }
})

test('通行证线路的钥匙 / 额度类错：照服务器回的种类说，按钮照 定的给；原话不接', () => {
  const pass = (event) => toTaskView(feed(working(), { type: 'error', taskId: 'r1', route: 'sidepass', ...event }))
  const body = (type) => `${JSON.stringify({ error: { type, message: `server says ${type}` } })}`
  // 码不对、停用、过期、绑过了：体验码无效，按钮「设置」（开通行证页换个码）
  for (const type of ['invalid_code', 'code_disabled', 'code_expired', 'code_bound']) {
    const view = pass({ reason: 'key', dshCode: 'AUTH', status: 401, raw: `401 ${body(type)}` })
    assert.equal(view.banner.text, t('stops.passInvalid'), type)
    assert.equal(view.banner.text, '体验码无效', type)
    assert.deepEqual(view.banner.buttons, [{ action: 'pass', label: '设置' }], type)
    assert.equal(view.banner.raw, '', type)
  }
  // 额度用完：已达到使用限额，按钮「重试」
  const limit = pass({ reason: 'quota', dshCode: 'QUOTA', status: 402, raw: `402 ${body('quota_exhausted')}` })
  assert.equal(limit.banner.text, '已达到使用限额')
  assert.deepEqual(actions(limit), ['retry'])
  assert.equal(limit.banner.raw, '')
  // 没权益、电脑被解绑、绑满、账号受限：用户受限，按钮「重试」
  for (const type of ['no_entitlement', 'device_removed', 'device_limit', 'account_banned', 'account_disabled']) {
    const view = pass({ reason: 'key', dshCode: 'AUTH', status: 403, raw: `403 ${body(type)}` })
    assert.equal(view.banner.text, '用户受限，请在小程序里查询', type)
    assert.deepEqual(actions(view), ['retry'], type)
    assert.equal(view.banner.raw, '', type)
  }
  // 认不出种类：401 当体验码无效、403 当用户受限
  assert.equal(pass({ reason: 'key', dshCode: 'AUTH', status: 401, raw: '401 Unauthorized' }).banner.text, '体验码无效')
  assert.equal(pass({ reason: 'key', dshCode: 'AUTH', status: 403, raw: '403 Forbidden' }).banner.text, '用户受限，请在小程序里查询')
  // 别的线路的 401 照旧说密钥无效
  assert.equal(toTaskView(feed(working(), { type: 'error', taskId: 'r1', route: 'deepseek', reason: 'key', dshCode: 'AUTH', status: 401, raw: `401 ${body('invalid_code')}` })).banner.text, '密钥无效')
})

test('DeepSeek 余额不够（402 / QUOTA / Si402）：「余额不足」，只给「重试」，原话不接', () => {
  for (const event of [
    { reason: 'quota', dshCode: 'QUOTA', status: 402, raw: '402 Insufficient Balance' },
    { reason: 'quota', raw: '402 Insufficient Balance' },
    { reason: 'quota', code: 'Si402' },
  ]) {
    const view = toTaskView(feed(working(), { type: 'error', taskId: 'r1', route: 'deepseek', ...event }))
    assert.equal(view.banner.text, t('stops.balance'), JSON.stringify(event))
    assert.equal(view.banner.text, '余额不足')
    assert.deepEqual(actions(view), ['retry'])
    assert.equal(view.banner.raw, '')
  }
})

test('横幅后面那截服务商原话：只接 DeepSeek 的（官方线路、通行证）；JSON 只取 message；不再接「（这一轮用的是 X）」', () => {
  const said = (event) => toTaskView(feed(working(), { type: 'error', taskId: 'r1', reason: 'other', ...event })).banner
  // DeepSeek、通行证线路：原话照接；JSON 的只取 message
  for (const route of ['deepseek', 'sidepass']) {
    assert.equal(said({ route, raw: '400 Bad Request: something odd' }).raw, '400 Bad Request: something odd', route)
    assert.equal(said({ route, raw: '403 {"type":"error","error":{"message":"x"}}' }).raw, 'x', route)
  }
  // 自定义线路、没说线路：只有那一句
  assert.equal(said({ route: 'custom', raw: '400 Bad Request: something odd' }).raw, '')
  assert.equal(said({ raw: '400 Bad Request: something odd' }).raw, '')
  // 不接模型名
  const named = said({ route: 'deepseek', raw: '400 Bad Request', modelName: 'deepseek-chat' })
  assert.equal(/这一轮用的是|deepseek-chat/.test(named.text), false, named.text)
})

test('主进程那头：这一轮走的哪类线路跟着报错一起送到横幅（自定义线路连不上给「设置」「重试」）', async () => {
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
  // 流里那行等待收掉了，为什么停只在横幅上说一次（不再留「自动重试了 5 次，没有成功」）
  assert.equal(view.blocks.some((one) => one.kind === 'wait'), false)
  assert.equal(view.blocks.some((one) => one.kind === 'note'), false, JSON.stringify(view.blocks))
  assert.equal(view.banner.text, '模型服务暂不可用')
})

test('自动重试用完：等待行收掉，只剩红色横幅（12-15 断网实测：「自动重试了 5 次，没有成功」跟横幅摆在一起像两个错）；停在这儿（模型忙）也一样', () => {
  let s = working()
  s = feed(s, { type: 'wait', taskId: 'r1', kind: 'network', seconds: 2, retry: 5, max: 5 })
  assert.equal(toTaskView(s).blocks.filter((one) => one.kind === 'wait').length, 1)
  const failed = feed(s, { type: 'error', taskId: 'r1', reason: 'network', route: 'sidepass', modelName: '桌伴通行证' })
  const view = toTaskView(failed)
  assert.equal(view.blocks.some((one) => one.kind === 'wait'), false)
  assert.equal(view.blocks.some((one) => one.kind === 'note'), false)
  assert.equal(view.banner.level, 'block')
  assert.equal(view.banner.text, '模型服务暂不可用')
  // 模型一直忙：停在这儿，也只有横幅
  let busy = working()
  busy = feed(busy, { type: 'wait', taskId: 'r1', kind: 'busy', seconds: 30, retry: 5, max: 5 })
  busy = feed(busy, { type: 'error', taskId: 'r1', reason: 'busy', dshCode: 'RATE_LIMIT', status: 429 })
  assert.equal(busy.phase, 'paused')
  assert.equal(toTaskView(busy).blocks.some((one) => one.kind === 'note' || one.kind === 'wait'), false)
  assert.equal(toTaskView(busy).banner.text, t('stops.busy'))
  assert.equal(toTaskView(busy).banner.text, '模型忙')
  assert.deepEqual(actions(toTaskView(busy)), ['continue'])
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
  // 没填密钥是配置错：小岛的「设置」打开模型页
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
  const refused = { ok: false, reason: 'key', code: 'Si101', stop: 'noKey', vars: { vendor: 'DeepSeek' }, message: t('stops.noKey', { vendor: 'DeepSeek' }) }
  const loggedOut = { default: { entry: 'deepseek', model: 'deepseek-flash' }, entries: [{ id: 'deepseek', kind: 'deepseek' }] }
  const used = () => true
  assert.equal(passOut(refused, { catalog: loggedOut, usedPass: used }).reason, 'pass')
  assert.equal(passOut(refused, { catalog: loggedOut, usedPass: used }).code, 'Si101')
  // 从来没用过通行证：照旧说密钥无效（没填密钥 12-15 起也说「密钥无效」）
  // 默认空着（退出时没有能接住的，12-15 起不拿没测通的 DeepSeek 顶上）：也说通行证退出了（12-15 x8c P2）
  assert.equal(passOut(refused, { catalog: { ...loggedOut, default: { entry: '', model: '' } }, usedPass: used }).reason, 'pass')
  assert.equal(passOut(refused, { catalog: { ...loggedOut, default: null }, usedPass: used }).reason, 'pass')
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
