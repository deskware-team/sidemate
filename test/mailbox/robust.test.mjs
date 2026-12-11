// 信箱修完一轮审核后的回归测试：写盘失败不卡死、对方忙时重排、退出不丢信、
// 换名单不瞒着发信人、请求体有上限。跑的是假 deliver / 假 store 和真的本地 HTTP，
// 跟 mailbox.test.mjs 一个路数；每条用例都 try/finally 把服务关掉，别让 node --test 挂住。
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createMailbox } from '../../app/mailbox/index.mjs'
import { createMcpServer } from '../../app/mailbox/mcp-server.mjs'
import { createStore } from '../../app/mailbox/store.mjs'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

// 每个测试一个临时目录（落盘用）
function tempDir() {
  return mkdtempSync(join(tmpdir(), 'sidemate-mailfix-'))
}

// 等某个条件成立
async function waitFor(what, check, timeout = 3000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (check()) return
    await sleep(5)
  }
  throw new Error(`等不到：${what}`)
}

// 防挂死：老代码会卡住的地方用这个包一层，超了报错，而不是整个测试挂住
function withTimeout(promise, ms, what) {
  let timer
  const guard = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`超时：${what}`)), ms)
    timer.unref?.()
  })
  return Promise.race([promise, guard]).finally(() => clearTimeout(timer))
}

// 读回 mail.jsonl 里的信
function readRows(dir) {
  const file = join(dir, 'mail.jsonl')
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
}

// 打本机的 MCP 服务（跟 dsh 调工具一个路数）
async function callTool(mailbox, botId, name, args) {
  const server = mailbox.mcpServersFor(botId)[0]
  const res = await fetch(server.url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: server.headers[0].value,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  })
  const body = await res.json()
  return body.result
}

// 记下每个 bot 收到过什么
function recorder() {
  const seen = []
  return {
    seen,
    add(botId, text) {
      seen.push({ botId, text })
    },
    of(botId) {
      return seen.filter(one => one.botId === botId)
    },
  }
}

const DESK = { id: 'desk', name: '桌伴', description: '总助手' }
const NEWS = { id: 'news', name: '新闻', description: '看新闻' }

// ───────── 写盘失败（审核第 1 条） ─────────

test('写盘偶发失败不卡死：信照送、名额照放，报 persist-failed 事件', async () => {
  const events = []
  const got = []
  let saves = 0
  // 前两次 save 正常（建名单、排队），从 run() 里 setStatus('delivered') 那次起一直 EBUSY：
  // 老代码在这一步把 run() 砸了，名额和 busy 永不复原，maxRunning=1 时后面的信全饿死
  const store = {
    load: () => [],
    save() {
      saves += 1
      if (saves >= 3) {
        const error = new Error('EBUSY: resource busy or locked')
        error.code = 'EBUSY'
        throw error
      }
    },
  }
  let mailbox
  try {
    mailbox = createMailbox({
      deliver: async botId => {
        got.push(botId)
        return { text: '好', stopReason: 'end_turn' }
      },
      store,
      maxRunning: 1,
      onEvent: event => events.push(event),
    })
    mailbox.setBots([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }])
    await mailbox.listen()

    const first = await withTimeout(mailbox.userSays('a', '干活'), 2000, '第一封信卡住了')
    assert.equal(first.text, '好')
    // 写盘一直坏着，名额也照放：第二个 bot 的信送得到
    const second = await withTimeout(mailbox.userSays('b', '也干活'), 2000, '写盘失败后名额没复原')
    assert.equal(second.text, '好')
    assert.deepEqual(got, ['a', 'b'], '两个 bot 都送到了')
    assert.ok(events.some(event => event.type === 'persist-failed'), '写盘失败报了 persist-failed')
  } finally {
    await mailbox?.close()
  }
})

test('store：改名被占着隔一下再试；一直占着才把错抛出去，正本不写坏', () => {
  const dir = tempDir()
  try {
    const letter = { id: 'm1', kind: 'message', from: 'a', to: 'b', round: 1, at: new Date().toISOString(), text: 'x', status: 'queued' }
    let busyTimes = 0
    const rename = (from, to) => {
      busyTimes += 1
      if (busyTimes <= 2) {
        const error = new Error('EPERM: operation not permitted')
        error.code = 'EPERM'
        throw error
      }
      renameSync(from, to)
    }
    const store = createStore(dir, { rename })
    store.save([letter])
    assert.equal(busyTimes, 3, '占着的两次都隔一下重试了')
    assert.equal(store.load().length, 1, '正本写上了')

    // 一直占着：save 才把错抛出去（信箱那层接住报事件），正本还是原来那份
    const always = () => {
      const error = new Error('EBUSY: resource busy or locked')
      error.code = 'EBUSY'
      throw error
    }
    const stuck = createStore(dir, { rename: always })
    assert.throws(() => stuck.save([letter]), /EBUSY/)
    assert.equal(createStore(dir).load().length, 1, '正本没被写坏')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ───────── 对方忙（审核第 2 条） ─────────

test('对方忙：信放回队首、名额放开、过 busyRetryMs 再试，不标失败不发「没送到」', async () => {
  const dir = tempDir()
  const log = recorder()
  const events = []
  let busyReturns = 0
  let newsBusy = true
  let mailbox
  const deliver = async (botId, text) => {
    log.add(botId, text)
    if (botId === 'news') {
      if (newsBusy) {
        busyReturns += 1
        return { busy: true }
      }
      return { text: '现在有空了', stopReason: 'end_turn' }
    }
    if (botId === 'desk' && log.of('desk').length === 1) {
      await callTool(mailbox, 'desk', 'send_to_bot', { to: 'news', message: '第一封信' })
    }
    return { text: '好', stopReason: 'end_turn' }
  }
  try {
    mailbox = createMailbox({ deliver, dir, maxRunning: 1, busyRetryMs: 80, onEvent: event => events.push(event) })
    mailbox.setBots([DESK, NEWS, { id: 'pet', name: '宠物', description: '陪玩' }])
    await mailbox.listen()

    // 桌伴给正忙的新闻发信：deliver 立刻回 busy
    const said = await withTimeout(mailbox.userSays('desk', '问问新闻'), 3000, '桌伴的话没走完')
    assert.equal(log.of('news').length, 1, '信试了一次')
    assert.equal(busyReturns, 1)

    // busy 期间名额和 busy 是放开的：宠物的信马上能送（老的做法是占着名额干等）
    await withTimeout(mailbox.userSays('pet', '摸摸头'), 2000, '名额被 busy 占住了')
    assert.equal(log.of('pet').length, 1, '别的 bot 照送')

    // busy 不是失败：信在盘上还是排队状态，等着重试
    const row = readRows(dir).find(one => one.to === 'news' && one.kind === 'message')
    assert.equal(row.status, 'queued')
    await sleep(30)
    assert.equal(log.of('news').length, 1, 'busyRetryMs 没到不重试，不空转')

    // 桌伴又发一封（排在后面）；新闻空下来了：先送队首那封，再送后到的
    await callTool(mailbox, 'desk', 'send_to_bot', { to: 'news', message: '第二封信' })
    newsBusy = false
    await waitFor('两封信都送到了', () => log.of('news').length >= 3)
    assert.match(log.of('news')[1].text, /第一封信/, '忙过的那封放回队首，先送')
    assert.match(log.of('news')[2].text, /第二封信/)
    await waitFor('回答送回桌伴', () => log.of('desk').some(one => one.text.includes('现在有空了')))

    assert.ok(!events.some(event => event.type === 'failed'), 'busy 不算失败')
    assert.ok(!log.of('desk').some(one => one.text.includes('没送到')), '不发「没送到」')
  } finally {
    await mailbox?.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('isBusy 标着忙的 bot：不投递、不写盘、不发事件，kick 后立刻送，名额也不被占', async () => {
  const log = recorder()
  const events = []
  let saves = 0
  let lastRows = []
  const store = {
    load: () => [],
    save(rows) {
      saves += 1
      lastRows = rows
    },
  }
  let newsBusy = true
  let mailbox
  const deliver = async (botId, text) => {
    log.add(botId, text)
    return { text: '好', stopReason: 'end_turn' }
  }
  try {
    // busyRetryMs 给大：送出去只能是因为 kick，不是定时器到点
    mailbox = createMailbox({
      deliver, store, maxRunning: 1, busyRetryMs: 5000,
      isBusy: botId => botId === 'news' && newsBusy,
      onEvent: event => events.push(event),
    })
    mailbox.setBots([DESK, NEWS, { id: 'pet', name: '宠物', description: '陪玩' }])
    await mailbox.listen()

    // 桌伴给被标忙的新闻发两封：都排着，不动
    await callTool(mailbox, 'desk', 'send_to_bot', { to: 'news', message: '第一封' })
    await callTool(mailbox, 'desk', 'send_to_bot', { to: 'news', message: '第二封' })
    const savesWhileBusy = saves
    const newsRows = () => lastRows.filter(one => one.to === 'news' && one.kind === 'message')
    await sleep(40)
    // isBusy 为真期间：不进 deliver、不重写 mail.jsonl、不发 delivered，信一直是排队状态
    assert.equal(log.of('news').length, 0, 'isBusy 期间不投递')
    assert.equal(saves, savesWhileBusy, 'isBusy 期间不重写 mail.jsonl')
    assert.ok(!events.some(event => event.type === 'delivered' && event.to === 'news'), '没有 delivered 事件')
    assert.ok(newsRows().every(one => one.status === 'queued'), '信还是排队状态')

    // 忙的 bot 不占全局名额（maxRunning=1）：宠物的信马上送得到
    const petSaid = await withTimeout(mailbox.userSays('pet', '摸摸头'), 2000, '名额被忙 bot 占住了')
    assert.equal(petSaid.text, '好')

    // 新闻空下来了，主进程 kick：两封马上按顺序送（不等兑底定时器）
    newsBusy = false
    mailbox.kick('news')
    await waitFor('kick 后两封都送到了', () => log.of('news').length >= 2)
    assert.match(log.of('news')[0].text, /第一封/, 'kick 后先送先到的那封')
    assert.match(log.of('news')[1].text, /第二封/)
    await waitFor('回答送回桌伴', () => log.of('desk').some(one => one.text.includes('好')))
  } finally {
    await mailbox?.close()
  }
})

test('isBusy 标着忙没人 kick：兑底定时器到点再看，一直忙就不空转，空下来就接着送', async () => {
  const log = recorder()
  let saves = 0
  const store = {
    load: () => [],
    save() {
      saves += 1
    },
  }
  let newsBusy = true
  let mailbox
  const deliver = async (botId, text) => {
    log.add(botId, text)
    return { text: '好', stopReason: 'end_turn' }
  }
  try {
    mailbox = createMailbox({
      deliver, store, busyRetryMs: 60,
      isBusy: botId => newsBusy,
    })
    mailbox.setBots([DESK, NEWS])
    await mailbox.listen()
    await callTool(mailbox, 'desk', 'send_to_bot', { to: 'news', message: '忙吗' })
    const savesAfterSend = saves

    // 兑底定时器到了两三回，对方还忙着：不投递、也不一遍遍重写盘（老代码每 3 秒重写一次的买资单）
    await sleep(150)
    assert.equal(log.of('news').length, 0, '一直忙就一直不投递')
    assert.equal(saves, savesAfterSend, '定时器到点也不重写盘')

    // 对方空下来了：下一次到点就接着送
    newsBusy = false
    await waitFor('兑底定时器把信送出去', () => log.of('news').length >= 1)
  } finally {
    await mailbox?.close()
  }
})

test('deliver 回 busy 的竞争路：信放回队首后马上 pump，别的 bot 不用等定时器，也没有冗余事件', async () => {
  const dir = tempDir()
  const log = recorder()
  const events = []
  let mailbox
  const deliver = async (botId, text) => {
    log.add(botId, text)
    if (botId === 'desk' && log.of('desk').length === 1) {
      await callTool(mailbox, 'desk', 'send_to_bot', { to: 'news', message: '长活' })
    }
    if (botId === 'news') return { busy: true }
    return { text: '好', stopReason: 'end_turn' }
  }
  try {
    mailbox = createMailbox({ deliver, dir, maxRunning: 1, busyRetryMs: 5000, onEvent: event => events.push(event) })
    mailbox.setBots([DESK, NEWS, { id: 'pet', name: '宠物', description: '陪玩' }])
    await mailbox.listen()

    // 桌伴的话先占住唯一的名额，期间给新闻发信、宠物的信也排上
    const deskSaid = mailbox.userSays('desk', '去问新闻')
    const petSaid = mailbox.userSays('pet', '摸摸头')
    await withTimeout(deskSaid, 2000, '桌伴的话没走完')
    // 新闻回 busy、信放回队首的那一下顺手 pump：宠物的信马上送（不等 5000ms 的兑底定时器）
    await withTimeout(petSaid, 2000, 'busy 放回队首后别的 bot 没马上送')
    assert.equal(log.of('news').length, 1, 'busy 的信只试了一次')
    // 这条竞争路上除了开头的 delivered，没有别的冗余事件（不再补发 queued 之类）
    const types = events.filter(event => event.to === 'news').map(event => event.type)
    assert.deepEqual(types, ['queued', 'delivered'])
    // busy 不是失败：盘上还是排队状态，等着重试
    const row = readRows(dir).find(one => one.to === 'news' && one.kind === 'message')
    assert.equal(row.status, 'queued')
  } finally {
    await mailbox?.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

// ───────── 退出与重启（审核第 3 条） ─────────

test('退出时在送的信不标失败、不发「没送到」，重启后重新排队重送', async () => {
  const dir = tempDir()
  const events = []
  const deskGot = []
  let settleNews
  let mailbox
  const deliver = async (botId, text) => {
    if (botId === 'news') return new Promise(resolve => { settleNews = resolve })
    deskGot.push(text)
    if (deskGot.length === 1) {
      await callTool(mailbox, 'desk', 'send_to_bot', { to: 'news', message: '长活' })
    }
    return { text: '好', stopReason: 'end_turn' }
  }
  try {
    mailbox = createMailbox({ deliver, dir, onEvent: event => events.push(event) })
    mailbox.setBots([DESK, NEWS])
    await mailbox.listen()

    const said = mailbox.userSays('desk', '去问问')
    await waitFor('新闻的信在送', () => typeof settleNews === 'function')
    await withTimeout(said, 3000, '桌伴的话没走完')
    await mailbox.close()
    // 退出那一下，正送着的信被取消、带着错回来：不处理（老代码标 failed、还发「没送到」）
    settleNews({ text: '', error: '被退出了' })
    await sleep(80)
    assert.ok(!events.some(event => event.type === 'failed'), '不标失败')
    assert.ok(!deskGot.some(text => text.includes('没送到')), '不发「没送到」')
    const row = readRows(dir).find(one => one.kind === 'message' && one.to === 'news')
    assert.equal(row.status, 'delivered', '停在 delivered：送了但没等到结果')

    // 重启：这封信重新排队接着送
    const again = []
    let second
    second = createMailbox({
      dir,
      deliver: async (botId, text) => {
        again.push(`${botId}:${text}`)
        return { text: '这次答了', stopReason: 'end_turn' }
      },
    })
    second.setBots([DESK, NEWS])
    await second.listen()
    await waitFor('重送了', () => again.some(one => one.startsWith('news:')))
    assert.match(again.find(one => one.startsWith('news:')), /长活/)
    await second.close()
  } finally {
    await mailbox?.close()
  }
})

// ───────── userSays / userSpoke 和轮数（审核第 4 条；更正：清零另走 userSpoke） ─────────

test('userSays 在返回的对象上：人对哪个 bot 说一句，它的来回重新从第 1 轮数', async () => {
  const dir = tempDir()
  const toolTexts = []
  let sends = 0
  let mailbox
  const deliver = async (botId) => {
    if (botId === 'news') {
      await sleep(60) // 慢一点回，好让人插进来一句话
      return { text: '收到', stopReason: 'end_turn' }
    }
    if (botId === 'pet') return { text: '呼噜', stopReason: 'end_turn' }
    if (sends < 3) {
      sends += 1
      const result = await callTool(mailbox, 'desk', 'send_to_bot', { to: 'news', message: '问一句' })
      toolTexts.push(result.content[0].text)
    }
    return { text: '好', stopReason: 'end_turn' }
  }
  try {
    mailbox = createMailbox({ deliver, dir })
    mailbox.setBots([DESK, NEWS, { id: 'pet', name: '宠物', description: '陪玩' }])
    await mailbox.listen()
    assert.equal(typeof mailbox.userSays, 'function', 'userSays 在建出来的对象上（语义照旧：送信时自己清零）')

    // 第一句用户的话：桌伴来回发，轮数往上爬
    await mailbox.userSays('desk', '去问新闻')
    await waitFor('发到第 2 轮', () => toolTexts.length >= 2)
    assert.match(toolTexts[0], /第 1 轮/)
    assert.match(toolTexts[1], /第 2 轮/)

    // 人对宠物说一句：来回计数清零，桌伴下一封从第 1 轮重新数
    await mailbox.userSays('pet', '摸摸头')
    await waitFor('第 3 封发出去了', () => toolTexts.length >= 3)
    assert.match(toolTexts[2], /第 1 轮/, '人说一句，来回重新数')
  } finally {
    await mailbox?.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('userSpoke 在返回的对象上：人开口不送信不建 letter，来回重新从第 1 轮数', async () => {
  const dir = tempDir()
  const toolTexts = []
  const got = []
  const events = []
  let sends = 0
  let mailbox
  const deliver = async (botId) => {
    got.push(botId)
    if (botId === 'news') {
      await sleep(60) // 慢一点回，好让人插进来一句
      return { text: '收到', stopReason: 'end_turn' }
    }
    if (botId === 'pet') return { text: '呼噜', stopReason: 'end_turn' }
    if (sends < 3) {
      sends += 1
      const result = await callTool(mailbox, 'desk', 'send_to_bot', { to: 'news', message: '问一句' })
      toolTexts.push(result.content[0].text)
    }
    return { text: '好', stopReason: 'end_turn' }
  }
  try {
    mailbox = createMailbox({ deliver, dir, onEvent: event => events.push(event) })
    mailbox.setBots([DESK, NEWS, { id: 'pet', name: '宠物', description: '陪玩' }])
    await mailbox.listen()
    assert.equal(typeof mailbox.userSpoke, 'function', '主进程要调的口子在建出来的对象上')

    // 第一句用户的话（走 userSays，送信）：桌伴来回发，轮数往上爬
    await mailbox.userSays('desk', '去问新闻')
    await waitFor('发到第 2 轮', () => toolTexts.length >= 2)
    assert.match(toolTexts[0], /第 1 轮/)
    assert.match(toolTexts[1], /第 2 轮/)

    // 人对宠物开口：主进程调 userSpoke——同步调完，中间不该多出任何事件（不建 letter、不排队）
    const eventsBefore = events.length
    mailbox.userSpoke('pet')
    assert.equal(events.length, eventsBefore, 'userSpoke 不建 letter、不排队（没发任何事件）')

    // 桌伴下一封从第 1 轮重新数
    await waitFor('第 3 封发出去了', () => toolTexts.length >= 3)
    assert.match(toolTexts[2], /第 1 轮/, '人开一句口，来回重新数')

    // 自始至终：话没进宠物的会话（不送信），盘上也没有一封宠物的信（不建 letter）
    assert.equal(got.filter(one => one === 'pet').length, 0, 'userSpoke 不送信：话没进宠物的会话')
    assert.equal(readRows(dir).filter(one => one.from === 'pet' || one.to === 'pet').length, 0, 'userSpoke 不建 letter：盘上没有宠物的信')
  } finally {
    await mailbox?.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

// ───────── expect_reply 存盘（审核第 5 条） ─────────

test('expect_reply: false 存进盘：重启后送完了也不往回送', async () => {
  const dir = tempDir()
  let first
  let settleNews
  let second
  const deliver = async (botId) => {
    if (botId === 'news') return new Promise(resolve => { settleNews = resolve })
    if (botId === 'desk') {
      await callTool(first, 'desk', 'send_to_bot', { to: 'news', message: '不用回', expect_reply: false })
    }
    return { text: '好', stopReason: 'end_turn' }
  }
  try {
    first = createMailbox({ dir, deliver })
    first.setBots([DESK, NEWS])
    await first.listen()
    const said = first.userSays('desk', '去说一句')
    await waitFor('新闻的信在送', () => typeof settleNews === 'function')
    await withTimeout(said, 3000, '桌伴的话没走完')
    await first.close()

    const row = readRows(dir).find(one => one.kind === 'message')
    assert.equal(row.expectReply, false, 'expectReply 存进 mail.jsonl')

    // 重启：信接着送；新闻答了也不往回送（老代码把这条当要回信的）
    const secondLog = []
    second = createMailbox({
      dir,
      deliver: async (botId, text) => {
        secondLog.push(`${botId}:${text}`)
        if (botId === 'news') return { text: '答了但不回', stopReason: 'end_turn' }
        return { text: '好', stopReason: 'end_turn' }
      },
    })
    second.setBots([DESK, NEWS])
    await second.listen()
    await waitFor('重送了', () => secondLog.some(one => one.startsWith('news:')))
    await sleep(120)
    assert.equal(secondLog.filter(one => one.startsWith('desk:')).length, 0, '不要回信的信，答完不往回送')
  } finally {
    await first?.close()
    await second?.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

// ───────── 终态的信写盘收敛（审核第 6 条） ─────────

test('终态的信写盘只留最近 200 封、7 天内的；排队的信一封不丢', () => {
  const dir = tempDir()
  try {
    const now = Date.parse('2026-12-07T00:00:00.000Z')
    const old = new Date(now - 30 * 24 * 60 * 60 * 1000).toISOString()
    const fresh = new Date(now - 24 * 60 * 60 * 1000).toISOString()
    const letters = []
    // 一封新近的终态信排在最前：不在最后 200 尾里，靠「7 天内」留着
    letters.push({ id: 'm0', status: 'answered', at: fresh, kind: 'message', from: 'a', to: 'b', text: 'x' })
    for (let i = 1; i <= 205; i += 1) letters.push({ id: `m${i}`, status: 'answered', at: old, kind: 'message', from: 'a', to: 'b', text: 'x' })
    for (let i = 206; i <= 208; i += 1) letters.push({ id: `m${i}`, status: 'queued', at: old, kind: 'message', from: 'a', to: 'b', text: 'x' })
    const store = createStore(dir, { now: () => now })
    store.save(letters)

    const rows = readRows(dir)
    assert.equal(rows.length, 204, '新近 1 封 + 最后 200 封终态 + 3 封排队的')
    assert.equal(rows[0].id, 'm0')
    for (const id of ['m1', 'm2', 'm3', 'm4', 'm5']) {
      assert.ok(!rows.some(row => row.id === id), `${id} 是又老又靠前的终态信，丢了`)
    }
    for (const id of ['m205', 'm206', 'm207', 'm208']) {
      assert.ok(rows.some(row => row.id === id), `${id} 得留着`)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ───────── MCP 服务（审核第 7 条） ─────────

test('MCP：请求体超过 1 MB 回 413', async () => {
  const dir = tempDir()
  let mailbox
  try {
    mailbox = createMailbox({ deliver: async () => ({ text: '好' }), dir })
    mailbox.setBots([DESK])
    await mailbox.listen()
    const server = mailbox.mcpServersFor('desk')[0]
    const big = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_bots', arguments: { pad: 'x'.repeat(1024 * 1024) } } })
    const res = await fetch(server.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: server.headers[0].value },
      body: big,
    })
    assert.equal(res.status, 413)
  } finally {
    await mailbox?.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('MCP：listen 失败不缓存，再试能起来；运行中出错记事件不崩', async () => {
  const events = []
  let savedServer = null
  let failFirst = true
  // 包一层真的 http 服务：第一次 listen 起不来（模拟瞬时被拒），第二次正常
  const createServerShim = handler => {
    const server = createServer(handler)
    savedServer = server
    const realListen = server.listen.bind(server)
    server.listen = (...args) => {
      if (failFirst) {
        failFirst = false
        queueMicrotask(() => {
          const error = new Error('EACCES: transient')
          error.code = 'EACCES'
          server.emit('error', error)
        })
        return server
      }
      return realListen(...args)
    }
    return server
  }
  let mcp
  try {
    mcp = createMcpServer({
      tokenFor: () => 'tok',
      hasBot: () => true,
      listTools: () => [],
      callTool: async () => ({ text: '好' }),
      onEvent: event => events.push(event),
      createServer: createServerShim,
    })
    await assert.rejects(mcp.listen(), /EACCES/)
    // 失败的结果没缓存（老代码缓存了，以后永远起不来）
    const port = await mcp.listen()
    assert.ok(port > 0)
    const ping = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })
    const url = `http://127.0.0.1:${port}/mcp/desk`
    const headers = { 'content-type': 'application/json', authorization: 'Bearer tok' }
    assert.equal((await fetch(url, { method: 'POST', headers, body: ping })).status, 200)

    // 服务活着的时候出错：常驻的 error 监听接住，进程不崩，记个事件
    savedServer.emit('error', new Error('socket hang up'))
    await sleep(20)
    assert.ok(events.some(event => event.type === 'server-error'))
    assert.equal((await fetch(url, { method: 'POST', headers, body: ping })).status, 200, '服务还活着')
  } finally {
    await mcp?.close()
  }
})

// ───────── 换名单（审核第 8 条） ─────────

test('换名单：发给不在名单里的 bot 的信标失败，发信人收到「没送到」', async () => {
  const dir = tempDir()
  const events = []
  const deskGot = []
  let newsStarted = 0
  let mailbox
  // 预先在盘上放一封发给「幽灵」的排队信：重启读回来时它一直在等名单
  const ghost = { id: 'm100', kind: 'message', from: 'desk', to: 'ghost', round: 1, replyTo: '', turnId: 't9', time: new Date().toISOString(), text: '给幽灵的话', status: 'queued' }
  writeFileSync(join(dir, 'mail.jsonl'), `${JSON.stringify(ghost)}\n`, 'utf8')
  const deliver = async (botId, text) => {
    if (botId === 'news') {
      newsStarted += 1
      return new Promise(() => {}) // 新闻一直忙着，信只能排着
    }
    deskGot.push(text)
    if (text.includes('去问新闻')) {
      await callTool(mailbox, 'desk', 'send_to_bot', { to: 'news', message: '问问新闻' })
    }
    return { text: '好', stopReason: 'end_turn' }
  }
  try {
    mailbox = createMailbox({ deliver, dir, onEvent: event => events.push(event) })
    mailbox.setBots([DESK, NEWS])
    await mailbox.listen()

    // 幽灵不在名单里：它那封信马上标失败，发信人收到一句「没送到」
    await waitFor('幽灵的信标失败', () => deskGot.some(text => text.includes('没送到')))

    mailbox.userSays('news', '先算一道题')
    await waitFor('新闻忙上了', () => newsStarted === 1)
    const said = mailbox.userSays('desk', '去问新闻')
    await withTimeout(said, 3000, '桌伴的话没走完')
    await waitFor('给新闻的信排上了', () => {
      const row = readRows(dir).find(one => one.kind === 'message' && one.to === 'news')
      return row && row.status === 'queued'
    })

    // 名单里去掉新闻：排着的信标失败，按「没送到」的路子告诉桌伴
    mailbox.setBots([DESK])
    await waitFor('桌伴收到没送到', () => deskGot.filter(text => text.includes('没送到')).length >= 2)
    for (const text of deskGot.filter(one => one.includes('没送到'))) {
      assert.match(text, /不在同事名单里了/)
    }
    const rows = readRows(dir)
    assert.equal(rows.find(row => row.id === 'm100').status, 'failed', '等的信也标失败')
    assert.equal(rows.find(row => row.kind === 'message' && row.to === 'news').status, 'failed')
    assert.ok(events.some(event => event.type === 'failed'))
  } finally {
    await mailbox?.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
