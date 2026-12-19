// node --test test/main/daily-sync.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cmpVersion, createDailySync, SYNC_GAP_MS } from '../../app/main/daily-sync.mjs'

function stage({ auto = true, share = false, latest = { version: '0.4.2', notes: '修了几个问题', minVersion: '', publishedAt: 1, url: 'https://deskware.cn/sidemate/' }, version = '0.4.1', fail = false, abilities = () => ({ skills: 2, skillsOn: 9, mcps: 1, mcpsOn: 1 }) } = {}) {
  const sent = []
  let t = Date.UTC(2026, 10, 28, 6)
  const flags = { auto, share }
  const records = [{ name: '帮我写周报', at: t - 3600_000, inputTokens: 100, cacheReadTokens: 900, outputTokens: 40, route: 'sidepass', model: 'deepseek-flash' }]
  const sync = createDailySync({
    file: join(mkdtempSync(join(tmpdir(), 'sync-')), 'sync.json'), version,
    checkUpdates: () => flags.auto, shareStats: () => flags.share, records: () => records, device: () => ({ id: 'dev-aaaa-0001' }), abilities,
    base: 'https://api.example', now: () => t,
    fetchImpl: async (url, init) => { sent.push({ url, body: JSON.parse(init.body) }); if (fail) throw new Error('offline'); return { ok: true, json: async () => ({ latest }) } },
  })
  return { sync, sent, flags, tick: (ms) => { t += ms } }
}

test('两个开关都关着：完全不连服务器（手动点「检查更新」除外）', async () => {
  const s = stage({ auto: false, share: false })
  await s.sync.run()
  assert.equal(s.sent.length, 0)
  const v = await s.sync.run({ force: true })
  assert.equal(s.sent.length, 1)
  assert.equal(v.newer, true, '手动点的照样告诉有新版本')
})

test('只开自动检查：只带版本号；有新版本；一天最多一次', async () => {
  const s = stage()
  const v = await s.sync.run()
  assert.deepEqual(s.sent[0], { url: 'https://api.example/account/hello', body: { version: '0.4.1' } })
  assert.deepEqual([v.newer, v.must, v.latest.version], [true, false, '0.4.2'])
  s.tick(SYNC_GAP_MS - 60_000)
  await s.sync.run()
  assert.equal(s.sent.length, 1, '不到 20 小时不再发')
  s.tick(120_000)
  await s.sync.run()
  assert.equal(s.sent.length, 2)
})

test('fresh：只有这一回刚从服务器拿回来的「现在这一版」才是 true；没到点（照 sync.json）、只发统计、连不上都不是（12-17 x21 P0：自动更新只认它）', async () => {
  const s = stage()
  assert.equal((await s.sync.run()).fresh, true, '真问了服务器')
  const cached = await s.sync.run()
  assert.equal(cached.latest.version, '0.4.2', '没到点：照 sync.json 里存的')
  assert.notEqual(cached.fresh, true, '存的不算')
  assert.equal((await s.sync.run({ force: true })).fresh, true, '手动点「检查更新」：真问了')
  const share = stage({ auto: false, share: true })
  assert.notEqual((await share.sync.run()).fresh, true, '只发统计：不算')
  const down = stage({ fail: true })
  assert.notEqual((await down.sync.run({ force: true })).fresh, true, '连不上：不算')
})

test('开了分享统计：同一个请求里带上本机编号和统计（不带任务名）；自动检查关着时不记新版本', async () => {
  const s = stage({ auto: false, share: true })
  const v = await s.sync.run()
  assert.equal(s.sent[0].body.deviceId, 'dev-aaaa-0001')
  assert.equal(s.sent[0].body.days.length, 1)
  assert.doesNotMatch(JSON.stringify(s.sent[0].body), /周报/)
  assert.equal(v.latest, null, '只是发统计，不打扰')
})

test('连不上：一小时以后再试；手动点的说一声没连上', async () => {
  const s = stage({ fail: true })
  await s.sync.run()
  await s.sync.run()
  assert.equal(s.sent.length, 1)
  s.tick(3600_000)
  await s.sync.run()
  assert.equal(s.sent.length, 2)
  assert.equal((await s.sync.run({ force: true })).failed, true)
})

test('系统通知：同一个新版本只弹一次；低于最低版本的每次启动都弹；已是最新不弹', async () => {
  const s = stage()
  let v = await s.sync.run()
  assert.equal(s.sync.shouldNotify(v), true)
  assert.equal(s.sync.shouldNotify(v), false)
  const old = stage({ latest: { version: '0.4.2', minVersion: '0.4.1', url: '' }, version: '0.4.0' })
  v = await old.sync.run()
  assert.equal(v.must, true)
  assert.equal(old.sync.shouldNotify(v, { startup: true }), true)
  assert.equal(old.sync.shouldNotify(v, { startup: true }), true)
  assert.equal(old.sync.shouldNotify(v, { startup: false }), false, '每小时那次不弹')
  const same = stage({ latest: { version: '0.4.1', url: '' } })
  v = await same.sync.run()
  assert.equal(v.newer, false)
  assert.equal(same.sync.shouldNotify(v), false)
})

test('内部机器：body 里带 internal: true；不是内部的一概不带这个键', async () => {
  const sent = []
  const common = {
    version: '0.5.2', checkUpdates: () => true, shareStats: () => false,
    base: 'https://api.example', now: () => Date.UTC(2026, 10, 28, 6),
    fetchImpl: async (_url, init) => { sent.push(JSON.parse(init.body)); return { ok: true, json: async () => ({ latest: null }) } },
  }
  await createDailySync({ ...common, file: join(mkdtempSync(join(tmpdir(), 'sync-')), 'sync.json'), internal: () => true }).run({ force: true })
  assert.equal(sent[0].internal, true)
  await createDailySync({ ...common, file: join(mkdtempSync(join(tmpdir(), 'sync-')), 'sync.json'), internal: () => false }).run({ force: true })
  assert.equal('internal' in sent[1], false, '不是内部的什么都不加')
  await createDailySync({ ...common, file: join(mkdtempSync(join(tmpdir(), 'sync-')), 'sync.json') }).run({ force: true })
  assert.equal('internal' in sent[2], false, '没传就当不是内部')
})

test('版本号比大小：beta 比正式版小，beta.10 比 beta.9 大', () => {
  assert.equal(cmpVersion('0.4.1-beta.10', '0.4.1-beta.9'), 1)
  assert.equal(cmpVersion('0.4.1-beta.10', '0.4.1'), -1)
  assert.equal(cmpVersion('0.4.2', '0.4.1-beta.10'), 1)
  assert.equal(cmpVersion('0.4.10', '0.4.9'), 1)
})

test('分享统计时带上装了几个技能、配了几个外部工具服务（只有个数）；没开分享就不带', async () => {
  const on = stage({ auto: false, share: true })
  await on.sync.run()
  assert.deepEqual(on.sent[0].body.env, { skills: 2, skillsOn: 9, mcps: 1, mcpsOn: 1 })
  const off = stage({ auto: true, share: false })
  await off.sync.run()
  assert.equal(off.sent[0].body.env, undefined)
  const broken = stage({ auto: false, share: true, abilities: () => { throw new Error('读不出来') } })
  await broken.sync.run()
  assert.equal(broken.sent[0].body.env, undefined, '读不出来就不带，统计照发')
  assert.equal(broken.sent[0].body.days.length, 1)
})

test('传输策略：服务器跟着回包带回来，下次照着发；只认少发、慢发的，用户关掉的照样不发', async () => {
  const { effectivePolicy } = await import('../../app/main/daily-sync.mjs')
  assert.deepEqual(effectivePolicy(null), { syncHours: 20, quotaMinutes: 1, shareDays: true, shareRoutes: true, shareEnv: true, shareResults: true, shareFeatures: true, shareStability: true, shareOs: true, shareFirstRun: true }, '没收到过：默认全开')
  assert.equal(effectivePolicy({ syncHours: 2 }).syncHours, 20, '比默认更勤的不认')
  assert.equal(effectivePolicy({ syncHours: 500 }).syncHours, 72)
  const sent = []
  let t = Date.UTC(2026, 10, 28, 6)
  let policy = { syncHours: 48, shareDays: true, shareRoutes: false, shareEnv: false, quotaMinutes: 10 }
  const flags = { share: true }
  const sync = createDailySync({
    file: join(mkdtempSync(join(tmpdir(), 'sync-')), 'sync.json'), version: '0.4.1',
    checkUpdates: () => true, shareStats: () => flags.share, device: () => ({ id: 'dev-aaaa-0001' }), abilities: () => ({ skills: 1, skillsOn: 1, mcps: 0, mcpsOn: 0 }),
    records: () => [{ at: t - 3600_000, inputTokens: 1, outputTokens: 1, route: 'deepseek', model: 'deepseek-v4' }],
    base: 'https://api.example', now: () => t,
    fetchImpl: async (_url, init) => { sent.push(JSON.parse(init.body)); return { ok: true, json: async () => ({ latest: null, policy }) } },
  })
  await sync.run()
  assert.ok(sent[0].days[0].routes, '第一次还没收到策略：照默认全发')
  assert.equal(sync.policy().quotaMinutes, 10, '记下了，设置窗问额度照它')
  t += 21 * 3600_000
  await sync.run()
  assert.equal(sent.length, 1, '策略说 48 小时一次：21 小时后不发')
  t += 28 * 3600_000
  await sync.run()
  assert.equal(sent[1].days[0].routes, undefined, '不分享线路和模型')
  assert.equal(sent[1].env, undefined, '不分享技能个数')
  policy = { ...policy, shareDays: false }
  t += 49 * 3600_000
  await sync.run()
  t += 49 * 3600_000
  await sync.run()
  assert.deepEqual(sent[3], { version: '0.4.1' }, '不分享每天用量：只带版本号')
  flags.share = false
  policy = { syncHours: 20 }
  t += 49 * 3600_000
  await sync.run()
  t += 21 * 3600_000
  await sync.run()
  assert.deepEqual(sent[5], { version: '0.4.1' }, '用户关了分享统计：策略全开也不发')
})

test('手动点「检查更新」：开着分享统计数据的，统计数据跟着这一次一起报', async () => {
  const s = stage({ auto: true, share: true })
  await s.sync.run({ force: true })
  assert.equal(s.sent.length, 1)
  assert.equal(s.sent[0].body.deviceId, 'dev-aaaa-0001')
  assert.ok(Array.isArray(s.sent[0].body.days) && s.sent[0].body.days.length >= 1, '带着每天的用量')
  const off = stage({ auto: true, share: false })
  await off.sync.run({ force: true })
  assert.deepEqual(off.sent[0].body, { version: '0.4.1' }, '关了分享：只带版本号')
})

test('0.4.2 加的五类：每天的次数、Windows 版本、首次运行跟统计一起报；每类照策略能关；首次运行走完报过就不再带', async () => {
  const { createCounts } = await import('../../app/usage/counts.mjs')
  const dir = mkdtempSync(join(tmpdir(), 'sync-'))
  let t = Date.UTC(2026, 10, 30, 6)
  const counts = createCounts({ file: join(dir, 'counts.json'), now: () => t })
  counts.count('result.deepseek.done')
  counts.count('result.deepseek.error')
  counts.count('result.deepseek.error.rate')
  counts.count('feature.doc', 2)
  counts.count('stable.crash')
  counts.firstRun('opened')
  counts.firstRun('model', 'sidepass')
  counts.firstRun('done')
  const sent = []
  let policy = null
  const sync = createDailySync({
    file: join(dir, 'sync.json'), version: '0.4.2',
    checkUpdates: () => false, shareStats: () => true, device: () => ({ id: 'dev-aaaa-0001' }), records: () => [],
    counts, os: () => ({ release: '10.0.26200', arch: 'x64' }),
    base: 'https://api.example', now: () => t,
    fetchImpl: async (_url, init) => { sent.push(JSON.parse(init.body)); return { ok: true, json: async () => ({ latest: null, policy }) } },
  })
  await sync.run()
  assert.equal(sent[0].deviceId, 'dev-aaaa-0001', '没有用量、只有次数也带本机编号')
  assert.equal(sent[0].days, undefined)
  assert.deepEqual(sent[0].counts, [{ day: '2026-11-30', n: { 'result.deepseek.done': 1, 'result.deepseek.error': 1, 'result.deepseek.error.rate': 1, 'feature.doc': 2, 'stable.crash': 1 } }])
  assert.deepEqual(sent[0].os, { release: '10.0.26200', arch: 'x64' })
  assert.deepEqual(sent[0].firstRun, { route: 'sidepass', step: 'done' })
  policy = { shareResults: false, shareStability: false, shareOs: false }
  t += 21 * 3600_000
  await sync.run({ force: true })
  t += 21 * 3600_000
  await sync.run({ force: true })
  assert.equal(sent[1].firstRun, undefined, '走完的首次运行报过了，不再带')
  assert.deepEqual(sent[2].counts.map((one) => Object.keys(one.n)), [['feature.doc']], '任务结果、稳定性关了：只剩功能用量')
  assert.equal(sent[2].os, undefined, 'Windows 版本关了')
})

test('分享统计数据关了又打开：用量和每天的次数只发打开那天（北京时间）及以后的；一直开着的照旧发最近 7 天', async () => {
  const { createCounts } = await import('../../app/usage/counts.mjs')
  const { createVault } = await import('../../app/byok/vault.mjs')
  const { dataPaths } = await import('../../app/paths.mjs')
  const root = mkdtempSync(join(tmpdir(), 'sync-since-'))
  const paths = dataPaths(root)
  let t = Date.UTC(2026, 10, 27, 2) // 北京时间 11-27 10:00
  const counts = createCounts({ file: paths.counts, now: () => t })
  const vault = createVault({ root })
  const records = []
  const use = () => {
    records.push({ at: t, inputTokens: 1, outputTokens: 1, route: 'deepseek', model: 'deepseek-flash' })
    counts.count('feature.doc')
  }
  // 关着的两天（11-27、11-28）：本机照记
  vault.setShareStats(false)
  use()
  t += 86_400_000
  use()
  t += 86_400_000
  // 11-29 打开，当天又用了一次
  vault.setShareStats(true, t)
  t += 60_000
  use()
  const sent = []
  const fetchImpl = async (_url, init) => { sent.push(JSON.parse(init.body)); return { ok: true, json: async () => ({ latest: null }) } }
  const common = { version: '0.4.2', checkUpdates: () => false, shareStats: () => vault.shareStats(), device: () => ({ id: 'dev-aaaa-0001' }), records: () => records, counts, base: 'https://api.example', now: () => t, fetchImpl }
  // 不传 shareSince：读跟 sync.json 同在 data\ 下的设置文件（主进程就是这么用的）
  await createDailySync({ ...common, file: paths.sync }).run({ force: true, wantLatest: false })
  assert.deepEqual(sent[0].days.map((one) => one.day), ['2026-11-29'], '关着那两天的用量不补发')
  assert.deepEqual(sent[0].counts.map((one) => one.day), ['2026-11-29'], '关着那两天的次数不补发')
  // 一直开着、没有那条记录的老用户：照旧发最近 7 天
  await createDailySync({ ...common, file: join(mkdtempSync(join(tmpdir(), 'sync-')), 'sync.json') }).run({ force: true, wantLatest: false })
  assert.deepEqual(sent[1].days.map((one) => one.day), ['2026-11-27', '2026-11-28', '2026-11-29'])
  assert.deepEqual(sent[1].counts.map((one) => one.day), ['2026-11-27', '2026-11-28', '2026-11-29'])
  // 直接传进来的也认；传坏了当没有
  await createDailySync({ ...common, file: join(mkdtempSync(join(tmpdir(), 'sync-')), 'sync.json'), shareSince: () => '2026-11-28' }).run({ force: true })
  assert.deepEqual(sent[2].days.map((one) => one.day), ['2026-11-28', '2026-11-29'])
  await createDailySync({ ...common, file: join(mkdtempSync(join(tmpdir(), 'sync-')), 'sync.json'), shareSince: () => '昨天' }).run({ force: true })
  assert.equal(sent[3].days.length, 3)
})
