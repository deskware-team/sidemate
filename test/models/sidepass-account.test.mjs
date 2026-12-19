// 桌伴通行证跟服务器打交道的几件事：设备号、请求头、本周已用、微信扫码、分享统计数据
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dailyStats, deviceIdentity, fetchQuota, forgetQuota, lastQuota, passHeaders, wechatPoll, wechatStart } from '../../app/models/sidepass-account.mjs'

const json = (status, body) => async () => ({ status, json: async () => body })

test('设备号：第一次生成写进文件，之后一直是这一个；文件坏了重新生成', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dev-'))
  try {
    const file = join(dir, 'data', 'device.json')
    const a = deviceIdentity(file)
    assert.match(a.id, /^[0-9a-f-]{36}$/)
    assert.equal(deviceIdentity(file).id, a.id)
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).id, a.id)
    writeFileSync(file, 'not json')
    assert.notEqual(deviceIdentity(file).id, a.id)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('请求头：设备号、电脑名（URL 编码）、版本', () => {
  assert.deepEqual(passHeaders({ device: { id: 'abc-12345', computer: '办公室的电脑' }, version: '0.4.1' }), {
    'X-Sidemate-Device': 'abc-12345',
    'X-Sidemate-Computer': encodeURIComponent('办公室的电脑'),
    'X-Sidemate-Client': '0.4.1',
  })
})

test('请求头：内部机器多带一个内部标记头；不是内部的一概不带', () => {
  const one = passHeaders({ device: { id: 'abc-12345', computer: 'PC' }, version: '0.5.2', internal: true })
  assert.equal(one['X-Sidemate-Internal'], '1')
  assert.equal(passHeaders({ device: { id: 'abc-12345', computer: 'PC' }, version: '0.5.2', internal: false })['X-Sidemate-Internal'], undefined)
  assert.equal(passHeaders({ device: { id: 'abc-12345', computer: 'PC' }, version: '0.5.2' })['X-Sidemate-Internal'], undefined)
})

test('本周已用：带码和三个头去问；问到了记一份给模型页和任务窗；码不对、连不上分开说', async () => {
  forgetQuota()
  let seen = null
  const ok = await fetchQuota({ key: 'sk-x', device: { id: 'abc-12345', computer: 'PC' }, version: '0.4.1', fetchImpl: async (url, init) => { seen = { url, init }; return { status: 200, json: async () => ({ usedPercent: 37, until: 1798302992 }) } } })
  assert.equal(ok.ok, true)
  assert.equal(seen.url, 'https://api.deskware.cn/v1/sidemate/quota')
  assert.equal(seen.init.headers.Authorization, 'Bearer sk-x')
  assert.equal(seen.init.headers['X-Sidemate-Device'], 'abc-12345')
  assert.equal(lastQuota().usedPercent, 37)
  assert.equal((await fetchQuota({ key: 'sk-x', device: {}, fetchImpl: json(401, { error: { type: 'invalid_code' } }) })).kind, 'bad')
  assert.equal((await fetchQuota({ key: 'sm-x', device: {}, fetchImpl: json(403, { error: { type: 'device_removed', message: '解绑了' } }) })).kind, 'device_removed')
  assert.equal((await fetchQuota({ key: 'sk-x', device: {}, fetchImpl: async () => { throw new Error('down') } })).kind, 'net')
  assert.equal((await fetchQuota({ key: '', device: {} })).kind, 'none')
  forgetQuota()
  assert.equal(lastQuota(), null)
})

test('微信扫码：要设备码、等绑定；凭据只在绑好那一次给', async () => {
  let body = null
  const s = await wechatStart({ device: { id: 'abc-12345', computer: 'PC' }, version: '0.4.1', fetchImpl: async (url, init) => { body = JSON.parse(init.body); return { status: 200, json: async () => ({ code: 'K7PX-3QMD', poll: 'dp-1', expiresAt: 100, interval: 3, qr: null }) } } })
  assert.deepEqual(body, { deviceId: 'abc-12345', computer: 'PC', version: '0.4.1' })
  assert.equal(s.ok, true)
  assert.equal(s.qr, null)
  assert.equal((await wechatStart({ device: { id: 'x' }, fetchImpl: json(429, {}) })).kind, 'busy')
  // 体验码登录着点「绑到微信」：带上现在那个码
  await wechatStart({ device: { id: 'x', computer: 'PC' }, version: '0.4.1', carry: 'sk-abc', fetchImpl: async (url, init) => { body = JSON.parse(init.body); return { status: 200, json: async () => ({ code: 'K7PX-3QMD', poll: 'dp-2' }) } } })
  assert.equal(body.carry, 'sk-abc')
  assert.deepEqual(await wechatPoll({ poll: 'dp-1', fetchImpl: json(200, { status: 'waiting' }) }), { status: 'waiting' })
  assert.deepEqual(await wechatPoll({ poll: 'dp-1', fetchImpl: json(200, { status: 'bound', key: 'sm-abc' }) }), { status: 'bound', key: 'sm-abc' })
  assert.deepEqual(await wechatPoll({ poll: 'dp-1', fetchImpl: async () => { throw new Error('down') } }), { status: 'net' })
})

test('分享统计数据：按天（北京时间）加总，缓存写算进输入；只发数，不发任务名', async () => {
  const at = (s) => new Date(`${s}+08:00`).getTime()
  const records = [
    { name: '帮我写周报', at: at('2026-11-27T09:00:00'), inputTokens: 100, cacheWriteTokens: 50, cacheReadTokens: 3000, outputTokens: 400, searches: 2, route: 'deepseek', model: 'deepseek-flash' },
    { name: '做个表', at: at('2026-11-27T23:59:00'), inputTokens: 10, cacheWriteTokens: 0, cacheReadTokens: 900, outputTokens: 40, route: 'custom', model: 'qwen-max' },
    { name: '昨天的', at: at('2026-11-26T00:30:00'), inputTokens: 5, cacheReadTokens: 0, outputTokens: 1 },
    { name: '太早了', at: at('2026-11-01T10:00:00'), inputTokens: 999, outputTokens: 999 },
  ]
  const days = dailyStats(records, { now: at('2026-11-27T23:59:30') })
  assert.deepEqual(days, [
    { day: '2026-11-26', input: 5, cacheHit: 0, output: 1, tasks: 1, turns: 1, searches: 0, routes: [{ route: 'unknown', model: '', input: 5, cacheHit: 0, output: 1, searches: 0, turns: 1 }] },
    { day: '2026-11-27', input: 160, cacheHit: 3900, output: 440, tasks: 2, turns: 2, searches: 2, routes: [
      { route: 'deepseek', model: 'deepseek-flash', input: 150, cacheHit: 3000, output: 400, searches: 2, turns: 1 },
      { route: 'custom', model: 'qwen-max', input: 10, cacheHit: 900, output: 40, searches: 0, turns: 1 },
    ] },
  ])
  assert.doesNotMatch(JSON.stringify(days), /周报|做个表/)
  // 分享统计数据关了又打开（北京时间 11-27 打开）：只算那天及以后的
  assert.deepEqual(dailyStats(records, { now: at('2026-11-27T23:59:30'), since: '2026-11-27' }).map((one) => one.day), ['2026-11-27'])
})

test('任务数和轮数分开：同一个任务的几轮算一个任务；没编号的老记录一条算一个；任务编号不发', async () => {
  const at = (s) => new Date(`${s}+08:00`).getTime()
  const records = [
    { at: at('2026-11-30T09:00:00'), inputTokens: 1, outputTokens: 1, route: 'deepseek', model: 'deepseek-flash', task: 'h-111' },
    { at: at('2026-11-30T09:01:00'), inputTokens: 1, outputTokens: 1, route: 'deepseek', model: 'deepseek-flash', task: 'h-111' },
    { at: at('2026-11-30T09:02:00'), inputTokens: 1, outputTokens: 1, route: 'deepseek', model: 'deepseek-flash', task: 'h-111' },
    { at: at('2026-11-30T10:00:00'), inputTokens: 1, outputTokens: 1, route: 'sidepass', model: 'deepseek-flash', task: 'h-222' },
    { at: at('2026-11-30T11:00:00'), inputTokens: 1, outputTokens: 1 },
  ]
  const [day] = dailyStats(records, { now: at('2026-11-30T12:00:00') })
  assert.equal(day.tasks, 3)
  assert.equal(day.turns, 5)
  assert.deepEqual(day.routes.map((r) => [r.route, r.turns]), [['deepseek', 3], ['sidepass', 1], ['unknown', 1]])
  assert.doesNotMatch(JSON.stringify(day), /h-111|h-222/)
})

test('服务器说本周用完了、到期了，通行证那一行换成那一句；任务窗里用短的', async () => {
  const { passNote } = await import('../../app/models/sidepass.mjs')
  assert.equal(passNote({ usedPercent: 37, until: 0, state: 'ok' }), '本周已用 37%')
  assert.equal(passNote({ usedPercent: 100, state: 'exhausted' }), '本周额度用完了，周一 0 点恢复')
  assert.equal(passNote({ usedPercent: 100, state: 'exhausted' }, { withUntil: false }), '本周额度用完了')
  assert.equal(passNote({ usedPercent: 12, state: 'expired' }), '体验码已到期，可以换成自己的 DeepSeek 密钥')
  assert.equal(passNote({ usedPercent: 12, state: 'expired' }, { withUntil: false }), '体验码已到期')
  // 老服务器不回 state：照旧
  assert.equal(passNote({ usedPercent: 37 }, { withUntil: false }), '本周已用 37%')
})

test('权益到期日 passUntil：码还没开始用时服务器的 until 是「最晚哪天开始用」，不当到期日（P0-1）', async () => {
  const { passDoneText, passNote, passUntil } = await import('../../app/models/sidepass.mjs')
  // 2026-12-10 00:00 北京时间
  const dec10 = Date.UTC(2026, 11, 9, 16) / 1000
  assert.equal(passUntil({ usedPercent: 2, until: dec10, activated: true, current: { kind: 'code', until: dec10, activated: true } }), dec10)
  // 没开始用：服务器给的是 60 天后的「最晚开始日」，不写
  assert.equal(passUntil({ usedPercent: 0, until: dec10 + 53 * 86400, activated: false, current: { kind: 'code', activated: false } }), 0)
  // 微信账号：顶层 activated 写死 true，在用那份码还没开始用也不写
  assert.equal(passUntil({ usedPercent: 0, until: dec10, activated: true, current: { kind: 'code', activated: false } }), 0)
  assert.equal(passUntil({ usedPercent: 0, until: -1 }), 0)
  assert.equal(passUntil(null), 0)
  // 那一句里的日期跟通行证页、首次运行同一种写法；今年的不带年
  const now = new Date(2026, 11, 3).getTime()
  const realNow = Date.now
  Date.now = () => now
  try {
    assert.equal(passNote({ usedPercent: 2, until: dec10, state: 'ok' }), '本周已用 2% · 有效期到 12 月 10 日')
    assert.equal(passNote({ usedPercent: 2, until: dec10, state: 'ok', activated: false }), '本周已用 2%')
    // 首次运行登好了那一句：跟通行证页同一个日子；没开始用不写「2 月 1 日」那种最晚开始日；问不到不写日期
    assert.equal(passDoneText({ usedPercent: 0, until: dec10, activated: true, current: { kind: 'code', activated: true } }), '桌伴通行证已登录，有效期到 12 月 10 日')
    assert.equal(passDoneText({ usedPercent: 0, until: Date.UTC(2027, 0, 31, 16) / 1000, activated: false, current: { kind: 'code', activated: false } }), '桌伴通行证已登录，有效期从第一次用起算')
    assert.equal(passDoneText(null), '桌伴通行证已登录')
    assert.equal(passDoneText({ usedPercent: 0, until: null, activated: true }), '桌伴通行证已登录')
  } finally {
    Date.now = realNow
  }
})

test('按月的体验码：服务器回 period=month，说「本月」，用完了说下个月 1 号恢复', async () => {
  const { passNote } = await import('../../app/models/sidepass.mjs')
  assert.equal(passNote({ usedPercent: 40, until: 0, state: 'ok', period: 'month' }), '本月已用 40%')
  assert.equal(passNote({ usedPercent: 100, state: 'exhausted', period: 'month' }), '本月额度用完了，下个月 1 号 0 点恢复')
  assert.equal(passNote({ usedPercent: 100, state: 'exhausted', period: 'month' }, { withUntil: false }), '本月额度用完了')
  assert.equal(passNote({ usedPercent: 40, state: 'ok', period: 'week' }), '本周已用 40%')
})

test('服务器开关：问到 true 才显示微信扫码；连不上、回别的都当关着；问到了 5 分钟内不再问', async () => {
  const { fetchConfig, forgetConfig } = await import('../../app/models/sidepass-account.mjs')
  forgetConfig()
  let asked = 0
  const on = async (url) => { asked++; assert.equal(url, 'https://api.deskware.cn/account/config'); return { status: 200, json: async () => ({ wechatLogin: true }) } }
  let t = 1000
  assert.deepEqual(await fetchConfig({ fetchImpl: on, now: () => t }), { wechatLogin: true })
  t += 60_000
  assert.deepEqual(await fetchConfig({ fetchImpl: on, now: () => t }), { wechatLogin: true })
  assert.equal(asked, 1, '5 分钟内用记下的')
  forgetConfig()
  assert.deepEqual(await fetchConfig({ fetchImpl: async () => { throw new Error('down') } }), { wechatLogin: false })
  assert.deepEqual(await fetchConfig({ fetchImpl: async () => ({ status: 200, json: async () => ({ wechatLogin: 'yes' }) }) }), { wechatLogin: false })
  forgetConfig()
})

test('线路类别：通行证、DeepSeek、自定义三种；用量记录带上线路和模型', async () => {
  const { routeKind } = await import('../../app/models/resolve.mjs')
  assert.equal(routeKind({ id: 'sidepass', pass: true, kind: 'custom' }), 'sidepass')
  assert.equal(routeKind({ id: 'sidepass', kind: 'custom' }), 'custom')
  assert.equal(routeKind({ id: 'deepseek', kind: 'deepseek' }), 'deepseek')
  assert.equal(routeKind({ id: 'c-qwen', kind: 'custom' }), 'custom')
  const { createUsageStore } = await import('../../app/usage/index.mjs')
  const dir = mkdtempSync(join(tmpdir(), 'usage-route-'))
  try {
    const store = createUsageStore({ file: join(dir, 'usage.json') })
    store.add({ inputTokens: 1, outputTokens: 2, searches: 1, route: 'sidepass', model: 'deepseek-flash' }, '写个通知')
    store.add({ inputTokens: 1 }, '老样子')
    const [a, b] = store.read()
    assert.equal(a.route, 'sidepass')
    assert.equal(a.model, 'deepseek-flash')
    assert.equal(a.searches, 1)
    assert.equal('route' in b, false)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('通行证的模型能看图（实测经中转发图片能读出字）；老清单里存的 vision:false 读盘时换成代码里最新的', async () => {
  const { sidepassEntry } = await import('../../app/models/sidepass.mjs')
  const { loadCatalog, saveCatalog, defaults } = await import('../../app/models/catalog.mjs')
  assert.equal(sidepassEntry('桌伴通行证').models[0].vision, true)
  const dir = mkdtempSync(join(tmpdir(), 'pass-vision-'))
  try {
    const file = join(dir, 'models.json')
    const old = { ...sidepassEntry('桌伴通行证'), models: [{ ...sidepassEntry().models[0], vision: false }] }
    const base = defaults()
    writeFileSync(file, JSON.stringify({ ...base, entries: [...base.entries, old] }))
    const back = loadCatalog(file).entries.find((e) => e.id === 'sidepass')
    assert.equal(back.models[0].vision, true)
    assert.equal(back.name, '桌伴通行证')
    void saveCatalog
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('问额度两次至少隔多久（传输策略）：不满就用上次的、不联网；换了码照样问', async () => {
  const { fetchQuota } = await import('../../app/models/sidepass-account.mjs')
  let calls = 0
  let t = 1_000_000
  const fetchImpl = async () => { calls++; return { status: 200, ok: true, json: async () => ({ usedPercent: 10 }), text: async () => JSON.stringify({ usedPercent: 10 }) } }
  await fetchQuota({ key: 'sk-a', device: {}, fetchImpl, now: () => t, minGapMs: 60_000 })
  t += 30_000
  const again = await fetchQuota({ key: 'sk-a', device: {}, fetchImpl, now: () => t, minGapMs: 60_000 })
  assert.equal(calls, 1)
  assert.equal(again.cached, true)
  await fetchQuota({ key: 'sk-b', device: {}, fetchImpl, now: () => t, minGapMs: 60_000 })
  assert.equal(calls, 2, '换了码')
  t += 61_000
  await fetchQuota({ key: 'sk-b', device: {}, fetchImpl, now: () => t, minGapMs: 60_000 })
  assert.equal(calls, 3)
})
