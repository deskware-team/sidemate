// 快压缩时提醒 bot 存记忆：触发点怎么算、什么时候提醒、提醒的那句话。
// 这里只测纯逻辑，不接 ACP、不发请求。

import assert from 'node:assert/strict'
import test from 'node:test'
import { compactTrigger, createFlushWatch, flushMargin, flushPrompt, isSilent } from '../../app/dsh/compaction-watch.mjs'

test('触发点按 dsh 的公式算，再压到固定数：窗口再大也到 20 万就提醒', () => {
  // DeepSeek 官方线路：窗口 100 万，输出上限 25.6 万，余量 65536——原来公式算 678464，
  // 1M 窗口要等到七八十万才压（压缩那一轮缓存整段失效），压到 20 万
  assert.equal(compactTrigger({ size: 1_000_000, maxOutput: 256_000 }), 200_000)
  // 小窗口自定义模型：floor(min(128000×0.8, 128000−8192−65536)) = 54272，本来就小于 20 万，照原比例
  assert.equal(compactTrigger({ size: 128000, maxOutput: 8192 }), 54272)
  // 参数不合法或者算不出正数：不知道，不提醒
  assert.equal(compactTrigger({ size: 0, maxOutput: 8192 }), 0)
  assert.equal(compactTrigger({ size: -1, maxOutput: 8192 }), 0)
  assert.equal(compactTrigger({ size: 1000, maxOutput: 0 }), 0)
  assert.equal(compactTrigger({ size: 1000, maxOutput: 2000 }), 0)
  assert.equal(compactTrigger({}), 0)
})

test('提醒的余量：触发点的 5%，最少 3 万', () => {
  assert.equal(flushMargin(678464), 33923)
  assert.equal(flushMargin(100000), 30000)
  assert.equal(flushMargin(1000), 30000)
  assert.equal(flushMargin(0), 0)
})

test('过线提醒一次，同一个压缩周期里不再提醒', () => {
  const watch = createFlushWatch({ limitsOf: () => ({ maxOutput: 256_000, headroom: 65536 }) })
  // 门槛 20 万、余量 3 万：离门槛还有 5 万时不提醒
  assert.equal(watch.onUsage('s1', { used: 150000, size: 1_000_000 }), false)
  assert.equal(watch.onUsage('s1', { used: 171000, size: 1_000_000 }), true)
  assert.equal(watch.onUsage('s1', { used: 172000, size: 1_000_000 }), false)
})

test('压缩过了：新的周期可以再提醒', () => {
  const watch = createFlushWatch({ limitsOf: () => ({ maxOutput: 256_000, headroom: 65536 }) })
  assert.equal(watch.onUsage('s1', { used: 171000, size: 1_000_000 }), true)
  // used 掉到一半以下 = 压缩了
  assert.equal(watch.onUsage('s1', { used: 80000, size: 1_000_000 }), false)
  assert.equal(watch.onUsage('s1', { used: 172000, size: 1_000_000 }), true)
})

test('压过一次以后，下一次快到门槛还要再提醒一次', () => {
  const watch = createFlushWatch({ limitsOf: () => ({ maxOutput: 256_000, headroom: 65536 }) })
  // 17 万：该提醒了
  assert.equal(watch.onUsage('s1', { used: 171000, size: 1_000_000 }), true)
  // 18 万：同一个压缩周期里不重复提醒
  assert.equal(watch.onUsage('s1', { used: 180000, size: 1_000_000 }), false)
  // 压完只剩 7 万：新的一段对话，重新武装（这时候还不到提醒点，不提醒）
  assert.equal(watch.onUsage('s1', { used: 70000, size: 1_000_000 }), false)
  // 再涨到 17 万：再提醒一次
  assert.equal(watch.onUsage('s1', { used: 171000, size: 1_000_000 }), true)
  assert.equal(watch.onUsage('s1', { used: 180000, size: 1_000_000 }), false)
})

test('实测那一段长对话：压完剩 11 万（没过一半）也要重新武装', () => {
  const watch = createFlushWatch({ limitsOf: () => ({ maxOutput: 256_000, headroom: 65536 }) })
  // 第一个周期：17 万提醒一次，涨到 22 万
  assert.equal(watch.onUsage('s1', { used: 171000, size: 1_000_000 }), true)
  assert.equal(watch.onUsage('s1', { used: 220000, size: 1_000_000 }), false)
  // 压完剩 118433：比上一轮少了一半以上一点（220000 的一半是 110000，118433 在它上面）
  // 老办法（掉一半以下才复位）在这里判不出来，提醒就再也不会来
  assert.equal(watch.onUsage('s1', { used: 118433, size: 1_000_000 }), false)
  // 第二个周期涨过 17 万：要再提醒一次
  assert.equal(watch.onUsage('s1', { used: 167623, size: 1_000_000 }), false)
  assert.equal(watch.onUsage('s1', { used: 192092, size: 1_000_000 }), true)
  assert.equal(watch.onUsage('s1', { used: 215912, size: 1_000_000 }), false)
})

test('用量小降不算压缩：提醒过一次就还守着', () => {
  const watch = createFlushWatch({ limitsOf: () => ({ maxOutput: 256_000, headroom: 65536 }) })
  assert.equal(watch.onUsage('s1', { used: 171000, size: 1_000_000 }), true)
  // 用量抖了一下（没掉一截）：不算压缩，不该再提醒
  assert.equal(watch.onUsage('s1', { used: 169000, size: 1_000_000 }), false)
  assert.equal(watch.onUsage('s1', { used: 172000, size: 1_000_000 }), false)
})

test('两个会话互不影响', () => {
  const watch = createFlushWatch({ limitsOf: () => ({ maxOutput: 256_000, headroom: 65536 }) })
  assert.equal(watch.onUsage('s1', { used: 171000, size: 1_000_000 }), true)
  assert.equal(watch.onUsage('s2', { used: 171000, size: 1_000_000 }), true)
  assert.equal(watch.onUsage('s1', { used: 172000, size: 1_000_000 }), false)
})

test('会话清掉以后重新算', () => {
  const watch = createFlushWatch({ limitsOf: () => ({ maxOutput: 256_000, headroom: 65536 }) })
  assert.equal(watch.onUsage('s1', { used: 171000, size: 1_000_000 }), true)
  watch.forget('s1')
  assert.equal(watch.onUsage('s1', { used: 171000, size: 1_000_000 }), true)
})

test('不知道触发点就不提醒', () => {
  const noLimits = createFlushWatch({ limitsOf: () => null })
  assert.equal(noLimits.onUsage('s1', { used: 650000, size: 1_000_000 }), false)
  const broken = createFlushWatch({ limitsOf: () => { throw new Error('没有这条会话') } })
  assert.equal(broken.onUsage('s1', { used: 650000, size: 1_000_000 }), false)
  const watch = createFlushWatch({ limitsOf: () => ({ maxOutput: 256_000, headroom: 65536 }) })
  assert.equal(watch.onUsage('s1', { used: 650000, size: 0 }), false)
  assert.equal(watch.onUsage('s1', { used: 650000 }), false)
})

test('提醒的那句话：存进今天的 memory 文件', () => {
  const text = flushPrompt('2026-12-07')
  assert.ok(text.includes('memory/2026-12-07.md'))
  assert.ok(text.includes('NO_REPLY'))
  assert.ok(text.includes('MEMORY.md'))
  assert.ok(text.includes('AGENTS.md'))
  assert.ok(text.includes('USER.md'))
})

test('NO_REPLY 这一轮不显示', () => {
  assert.equal(isSilent(' NO_REPLY\n'), true)
  assert.equal(isSilent('NO_REPLY'), true)
  assert.equal(isSilent('NO_REPLY，另外'), false)
  assert.equal(isSilent(''), false)
})
