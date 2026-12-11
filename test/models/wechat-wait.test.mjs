// 微信扫码：等绑好的那件事在主进程里（app/models/wechat-wait.mjs）。
// 12-11 实机：弹窗问了一次服务器就停了，手机上绑好了电脑没登上。这里拿假的计时和假的服务器走几遍：
// 页面一次都不来问也照样登录上；连不上接着问；过期就停；再开一次扫码就不等旧码。

import assert from 'node:assert/strict'
import test from 'node:test'
import { createWechatWait } from '../../app/models/wechat-wait.mjs'

function harness(answers) {
  let clock = 1_000_000_000
  const timers = []
  const logs = []
  const polled = []
  const wait = createWechatWait({
    poll: async (token) => { polled.push(token); const next = answers.shift() ?? { status: 'waiting' }; if (next instanceof Error) throw next; return next },
    log: (event, data) => logs.push({ event, ...data }),
    now: () => clock,
    setTimer: (fn, ms) => { const one = { fn, at: clock + ms, done: false }; timers.push(one); return one },
    clearTimer: (one) => { if (one) one.done = true },
  })
  // 往前拨 ms 毫秒：到点的计时一个个跑完（跑出来的新计时也算）
  async function advance(ms) {
    const until = clock + ms
    for (;;) {
      const due = timers.filter((one) => !one.done && one.at <= until).sort((a, b) => a.at - b.at)[0]
      if (!due) break
      clock = due.at
      due.done = true
      await due.fn()
      await new Promise((resolve) => setImmediate(resolve))
    }
    clock = until
  }
  return { wait, advance, logs, polled, now: () => clock }
}

const started = (h, extra = {}) => ({ ok: true, poll: 'dp-1', expiresAt: h.now() / 1000 + 600, interval: 3, ...extra })

test('页面一次都不来问：主进程照样问到绑好、存好凭据、叫一声', async () => {
  const h = harness([{ status: 'waiting' }, { status: 'waiting' }, { status: 'bound', key: 'sm-abc' }])
  const saved = []
  const done = []
  h.wait.watch(started(h), { onBound: (key) => { saved.push(key); return { ok: true } }, onDone: (status) => done.push(status) })
  assert.equal(h.wait.status(), 'waiting')
  await h.advance(10_000)
  assert.deepEqual(saved, ['sm-abc'])
  assert.deepEqual(done, ['bound'])
  assert.equal(h.wait.status(), 'bound')
  assert.deepEqual(h.polled, ['dp-1', 'dp-1', 'dp-1'])
  assert.ok(!JSON.stringify(h.logs).includes('sm-abc'), '日志里不能有凭据')
  assert.ok(!JSON.stringify(h.logs).includes('dp-1'), '日志里不能有 poll 钥匙')
})

test('连不上、服务器一时出错：接着问，不停', async () => {
  const h = harness([{ status: 'net' }, new Error('boom'), { status: 'other' }, { status: 'bound', key: 'sm-x' }])
  const done = []
  h.wait.watch(started(h), { onBound: () => ({ ok: true }), onDone: (status) => done.push(status) })
  await h.advance(20_000)
  assert.deepEqual(done, ['bound'])
  assert.equal(h.polled.length, 4)
})

test('过期了就停，不再问', async () => {
  const h = harness([])
  const done = []
  h.wait.watch(started(h, { expiresAt: h.now() / 1000 + 10 }), { onBound: () => ({ ok: true }), onDone: (status) => done.push(status) })
  await h.advance(60_000)
  assert.deepEqual(done, ['expired'])
  const count = h.polled.length
  await h.advance(60_000)
  assert.equal(h.polled.length, count)
})

test('服务器说码过期了：停', async () => {
  const h = harness([{ status: 'expired' }])
  const done = []
  h.wait.watch(started(h), { onBound: () => ({ ok: true }), onDone: (status) => done.push(status) })
  await h.advance(5_000)
  assert.deepEqual(done, ['expired'])
})

test('再开一次扫码（换了码）：旧码不再问，只等新的', async () => {
  const h = harness([])
  const done = []
  h.wait.watch(started(h, { poll: 'dp-old' }), { onBound: () => ({ ok: true }), onDone: (status) => done.push(`old:${status}`) })
  await h.advance(3_000)
  h.wait.watch(started(h, { poll: 'dp-new' }), { onBound: () => ({ ok: true }), onDone: (status) => done.push(`new:${status}`) })
  await h.advance(9_000)
  assert.deepEqual([...new Set(h.polled)], ['dp-old', 'dp-new'])
  assert.equal(h.polled.filter((one) => one === 'dp-old').length, 1)
})

test('凭据存不上：回 other，不当登录上了', async () => {
  const h = harness([{ status: 'bound', key: 'sm-1' }])
  const done = []
  h.wait.watch(started(h), { onBound: () => ({ ok: false }), onDone: (status) => done.push(status) })
  await h.advance(5_000)
  assert.deepEqual(done, ['other'])
  assert.equal(h.wait.status(), 'other')
})

test('间隔照服务器给的，夹在 2–10 秒', async () => {
  const h = harness([])
  h.wait.watch(started(h, { interval: 30 }), { onBound: () => ({ ok: true }) })
  await h.advance(9_999)
  assert.equal(h.polled.length, 0)
  await h.advance(1)
  assert.equal(h.polled.length, 1)
})
