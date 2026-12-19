// 桌伴 bot 之间发消息：信箱这层的测试。
// 跑的是假 deliver（按剧本延时、按剧本回答）和真的本地 HTTP：bot 调工具走 fetch 打本机服务，
// 跟 dsh 实际做的事一样（dsh 也是拿 mcpServers 的地址去调）。
// 每条用例都把主体包进 try/finally：断言一挂也先把本地服务关掉，不然 node --test 退不出去。
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createMailbox } from '../../app/mailbox/index.mjs'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

// 每个测试一个临时目录（落盘用）
function tempDir() {
  return mkdtempSync(join(tmpdir(), 'sidemate-mailbox-'))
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

test('异步发信：工具马上回「已投递」，对方的回答送回来一次', async () => {
  const dir = tempDir()
  const log = recorder()
  const events = []
  let mailbox
  // 桌伴一收到话就发信给新闻；新闻答一句
  const deliver = async (botId, text) => {
    log.add(botId, text)
    if (botId === 'desk' && log.of('desk').length === 1) {
      const result = await callTool(mailbox, 'desk', 'send_to_bot', { to: 'news', message: '今天有什么新闻' })
      assert.match(result.content[0].text, /已投递/)
    }
    if (botId === 'news') return { text: '今天三条 AI 新闻', stopReason: 'end_turn' }
    return { text: '好的', stopReason: 'end_turn' }
  }
  try {
    mailbox = createMailbox({ deliver, dir, onEvent: event => events.push(event) })
    mailbox.setBots([
      { id: 'desk', name: '桌伴', description: '用户的总助手' },
      { id: 'news', name: '新闻', description: '整理新闻' },
    ])
    await mailbox.listen()

    const said = await mailbox.userSays('desk', '看看今天有什么新闻')
    assert.equal(said.text, '好的')
    assert.ok(said.turnId, '用户这一轮有个 turnId')

    // 新闻那边收到的是带信头的一句
    await waitFor('新闻收到信', () => log.of('news').length === 1)
    const toNews = log.of('news')[0].text
    assert.match(toNews, /来自「桌伴」/)
    assert.match(toNews, /今天有什么新闻/)

    // 回答送回桌伴，只送一次
    await waitFor('桌伴收到回信', () => log.of('desk').length === 2)
    await sleep(80)
    const replies = log.of('desk').filter(one => one.text.includes('回复你的信'))
    assert.equal(replies.length, 1, '回信只送一次')
    assert.match(replies[0].text, /今天三条 AI 新闻/)

    assert.ok(events.some(event => event.type === 'queued'))
    assert.ok(events.some(event => event.type === 'answered'))
  } finally {
    await mailbox?.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('threadOf：一轮用户请求引出的信按时间列出来', async () => {
  const dir = tempDir()
  let mailbox
  const deliver = async (botId, text) => {
    if (botId === 'news') return { text: '三条新闻', stopReason: 'end_turn' }
    await callTool(mailbox, 'desk', 'send_to_bot', { to: 'news', message: '有什么新闻' })
    return { text: '好的', stopReason: 'end_turn' }
  }
  try {
    mailbox = createMailbox({ deliver, dir })
    mailbox.setBots([
      { id: 'desk', name: '桌伴', description: '总助手' },
      { id: 'news', name: '新闻', description: '整理新闻' },
    ])
    await mailbox.listen()

    const said = await mailbox.userSays('desk', '看看新闻')
    await waitFor('这一轮走完', () => mailbox.threadOf('desk', said.turnId).length === 3)
    const letters = mailbox.threadOf('desk', said.turnId)
    assert.deepEqual(letters.map(one => one.kind), ['user', 'message', 'reply'])
    assert.deepEqual(letters.map(one => one.from), ['user', 'desk', 'news'])
    assert.deepEqual(letters.map(one => one.round), [0, 1, 1], '对方的自动回信算同一轮')
    // 只给 botId：拿这个 bot 最近一轮的信
    assert.deepEqual(mailbox.threadOf('desk').map(one => one.id), letters.map(one => one.id))
  } finally {
    await mailbox?.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('正忙就排队：信进收件箱，工具说排在第几位', async () => {
  const dir = tempDir()
  const log = recorder()
  let mailbox
  let toolText = ''
  const deliver = async (botId, text) => {
    log.add(botId, text)
    if (botId === 'news') {
      await sleep(120)
      return { text: '新闻慢慢答完了', stopReason: 'end_turn' }
    }
    if (botId === 'desk' && log.of('desk').length === 1) {
      const result = await callTool(mailbox, 'desk', 'send_to_bot', { to: 'news', message: '顺便看看新闻' })
      toolText = result.content[0].text
    }
    return { text: '好', stopReason: 'end_turn' }
  }
  try {
    mailbox = createMailbox({ deliver, dir })
    mailbox.setBots([
      { id: 'desk', name: '桌伴', description: '总助手' },
      { id: 'news', name: '新闻', description: '整理新闻' },
    ])
    await mailbox.listen()

    // 新闻先忙着答用户
    const busy = mailbox.userSays('news', '先算一道题')
    await waitFor('新闻开始忙', () => log.of('news').length === 1)
    // 桌伴这时发信
    await mailbox.userSays('desk', '问问新闻')
    await waitFor('桌伴发信', () => toolText !== '')
    assert.match(toolText, /排第 1 位/)

    // 新闻答完自己的，才收到桌伴的信
    await busy
    await waitFor('新闻收到桌伴的信', () => log.of('news').length === 2)
    assert.match(log.of('news')[1].text, /顺便看看新闻/)
  } finally {
    await mailbox?.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('同时最多 4 个：5 个 bot 同时来活，最多 4 个在飞', async () => {
  const dir = tempDir()
  let flying = 0
  let most = 0
  const deliver = async () => {
    flying++
    most = Math.max(most, flying)
    await sleep(60)
    flying--
    return { text: '好了', stopReason: 'end_turn' }
  }
  let mailbox
  try {
    mailbox = createMailbox({ deliver, dir })
    const bots = ['a', 'b', 'c', 'd', 'e'].map(id => ({ id, name: id, description: id }))
    mailbox.setBots(bots)
    await mailbox.listen()

    await Promise.all(bots.map(bot => mailbox.userSays(bot.id, '干活')))

    assert.equal(most, 4, '同一时刻最多 4 个 deliver 在飞')
  } finally {
    await mailbox?.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('同步问：ask_bot 拿到回答当工具结果', async () => {
  const dir = tempDir()
  let mailbox
  let toolText = ''
  const deliver = async (botId) => {
    if (botId === 'news') return { text: '三条新闻', stopReason: 'end_turn' }
    const result = await callTool(mailbox, 'desk', 'ask_bot', { to: 'news', message: '有什么新闻' })
    toolText = result.content[0].text
    return { text: '知道了', stopReason: 'end_turn' }
  }
  try {
    mailbox = createMailbox({ deliver, dir })
    mailbox.setBots([
      { id: 'desk', name: '桌伴', description: '总助手' },
      { id: 'news', name: '新闻', description: '整理新闻' },
    ])
    await mailbox.listen()

    await mailbox.userSays('desk', '问问新闻')
    await waitFor('拿到回答', () => toolText !== '')
    assert.match(toolText, /三条新闻/)
  } finally {
    await mailbox?.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('同步问超了：先告诉它还没回完，回信照异步送回', async () => {
  const dir = tempDir()
  const log = recorder()
  const events = []
  let mailbox
  let toolText = ''
  const deliver = async (botId, text) => {
    log.add(botId, text)
    if (botId === 'news') {
      await sleep(150)
      return { text: '迟到的新闻', stopReason: 'end_turn' }
    }
    const result = await callTool(mailbox, 'desk', 'ask_bot', { to: 'news', message: '有什么新闻' })
    toolText = result.content[0].text
    return { text: '好', stopReason: 'end_turn' }
  }
  try {
    mailbox = createMailbox({ deliver, dir, askWaitMs: 40, onEvent: event => events.push(event) })
    mailbox.setBots([
      { id: 'desk', name: '桌伴', description: '总助手' },
      { id: 'news', name: '新闻', description: '整理新闻' },
    ])
    await mailbox.listen()

    await mailbox.userSays('desk', '问问新闻')
    await waitFor('工具回了超时的话', () => toolText !== '')
    assert.match(toolText, /还没回完/)

    // 后来回答到了，作为一条新消息送回桌伴
    await waitFor('回答到了送回来', () => log.of('desk').length === 2)
    assert.match(log.of('desk')[1].text, /迟到的新闻/)
    assert.ok(events.some(event => event.type === 'ask-timeout'))
  } finally {
    await mailbox?.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('来回上限：第 6 轮被拦，人说一句话重新算', async () => {
  const dir = tempDir()
  const events = []
  let mailbox
  const toolTexts = []
  const deliver = async (botId, text) => {
    const other = botId === 'desk' ? 'news' : 'desk'
    const result = await callTool(mailbox, botId, 'send_to_bot', {
      to: other,
      message: '再打一轮',
      expect_reply: false,
    })
    toolTexts.push(result.content[0].text)
    return { text: '好', stopReason: 'end_turn' }
  }
  try {
    mailbox = createMailbox({ deliver, dir, onEvent: event => events.push(event) })
    mailbox.setBots([
      { id: 'desk', name: '桌伴', description: '总助手' },
      { id: 'news', name: '新闻', description: '整理新闻' },
    ])
    await mailbox.listen()

    await mailbox.userSays('desk', '跟新闻打乒乓')
    await waitFor('打到上限', () => toolTexts.some(text => text.includes('先停下等用户说话')), 5000)

    const blocked = toolTexts.find(text => text.includes('先停下等用户说话'))
    assert.ok(blocked, '到上限时工具回一句让模型停下')
    assert.match(blocked, /已经来回 5 轮了/)
    const limit = events.find(event => event.type === 'round-limit')
    assert.equal(limit.round, 6)

    // 人说一句，重新从第 1 轮算
    const before = toolTexts.length
    await mailbox.userSays('desk', '算了，不打了')
    await waitFor('重新开打', () => toolTexts.length > before, 5000)
    const after = toolTexts.slice(before).join(' ')
    assert.doesNotMatch(after, /先停下等用户说话/)
  } finally {
    await mailbox?.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('上限封顶 20：maxRounds 给 50 也按 20 算', async () => {
  const dir = tempDir()
  let mailbox
  let toolText = ''
  const deliver = async (botId) => {
    const other = botId === 'desk' ? 'news' : 'desk'
    const result = await callTool(mailbox, botId, 'send_to_bot', {
      to: other,
      message: '再来',
      expect_reply: false,
    })
    if (result.content[0].text.includes('先停下等用户说话')) toolText = result.content[0].text
    return { text: '好', stopReason: 'end_turn' }
  }
  try {
    mailbox = createMailbox({ deliver, dir, maxRounds: 50 })
    mailbox.setBots([
      { id: 'desk', name: '桌伴', description: '总助手' },
      { id: 'news', name: '新闻', description: '整理新闻' },
    ])
    await mailbox.listen()

    await mailbox.userSays('desk', '一直打')
    await waitFor('到 20 轮上限', () => toolText !== '', 8000)
    assert.match(toolText, /已经来回 20 轮了/)
  } finally {
    await mailbox?.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('停止词：回答 REPLY_SKIP 就不送回', async () => {
  const dir = tempDir()
  const log = recorder()
  const events = []
  let mailbox
  const deliver = async (botId, text) => {
    log.add(botId, text)
    if (botId === 'desk' && log.of('desk').length === 1) {
      await callTool(mailbox, 'desk', 'send_to_bot', { to: 'news', message: '不用回我' })
    }
    if (botId === 'news') return { text: 'REPLY_SKIP', stopReason: 'end_turn' }
    return { text: '好', stopReason: 'end_turn' }
  }
  try {
    mailbox = createMailbox({ deliver, dir, onEvent: event => events.push(event) })
    mailbox.setBots([
      { id: 'desk', name: '桌伴', description: '总助手' },
      { id: 'news', name: '新闻', description: '整理新闻' },
    ])
    await mailbox.listen()

    await mailbox.userSays('desk', '去问新闻')
    await waitFor('新闻答了', () => log.of('news').length === 1)
    await sleep(100)
    assert.equal(log.of('desk').filter(one => one.text.includes('回复你的信')).length, 0, '不送回')
    assert.ok(events.some(event => event.type === 'skipped'))
  } finally {
    await mailbox?.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('送不到要说出来：发信的人收到一句「没送到」', async () => {
  const dir = tempDir()
  const log = recorder()
  const events = []
  let mailbox
  const deliver = async (botId, text) => {
    log.add(botId, text)
    if (botId === 'news') throw new Error('会话开不起来')
    if (botId === 'desk' && log.of('desk').length === 1) {
      await callTool(mailbox, 'desk', 'send_to_bot', { to: 'news', message: '看看新闻' })
    }
    return { text: '好', stopReason: 'end_turn' }
  }
  try {
    mailbox = createMailbox({ deliver, dir, onEvent: event => events.push(event) })
    mailbox.setBots([
      { id: 'desk', name: '桌伴', description: '总助手' },
      { id: 'news', name: '新闻', description: '整理新闻' },
    ])
    await mailbox.listen()

    await mailbox.userSays('desk', '去问新闻')
    await waitFor('桌伴收到没送到的信', () => log.of('desk').length === 2)
    assert.match(log.of('desk')[1].text, /没送到/)
    assert.match(log.of('desk')[1].text, /对方出错了/)
    assert.ok(events.some(event => event.type === 'failed'))
  } finally {
    await mailbox?.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('重启：排队的信和送了没等到回答的信，读回来接着送', async () => {
  const dir = tempDir()
  const log = recorder()
  let first
  let second
  // 第一个信箱：新闻卡住不回，桌伴的信只能排着
  const firstDeliver = async (botId, text) => {
    log.add(botId, text)
    if (botId === 'news') {
      await new Promise(() => {}) // 永远不回来，模拟桌伴崩了
    }
    if (botId === 'desk') {
      await callTool(first, 'desk', 'send_to_bot', { to: 'news', message: '问问新闻' })
    }
    return { text: '好', stopReason: 'end_turn' }
  }
  try {
    first = createMailbox({ dir, deliver: firstDeliver })
    first.setBots([
      { id: 'desk', name: '桌伴', description: '总助手' },
      { id: 'news', name: '新闻', description: '整理新闻' },
    ])
    await first.listen()
    first.userSays('news', '算一道很长的题')
    await waitFor('新闻开始忙', () => log.of('news').length === 1)
    await first.userSays('desk', '问问新闻')
    await waitFor('桌伴的信发出去了', () => log.of('desk').length === 1)
    await sleep(80)
    await first.close()

    // 第二个信箱：读回 mail.jsonl，接着送
    const again = recorder()
    second = createMailbox({
      dir,
      deliver: async (botId, text) => {
        again.add(botId, text)
        return { text: '这次答了', stopReason: 'end_turn' }
      },
    })
    second.setBots([
      { id: 'desk', name: '桌伴', description: '总助手' },
      { id: 'news', name: '新闻', description: '整理新闻' },
    ])
    await second.listen()

    await waitFor('接着送了信', () => again.of('news').length >= 2)
    assert.match(again.of('news')[0].text, /算一道很长的题/)
    assert.match(again.of('news')[1].text, /问问新闻/)
  } finally {
    await first?.close()
    await second?.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('MCP：协议细节、401、Origin、陌生 botId', async () => {
  const dir = tempDir()
  let mailbox
  try {
    mailbox = createMailbox({ deliver: async () => ({ text: '好' }), dir })
    mailbox.setBots([{ id: 'desk', name: '桌伴', description: '总助手' }, { id: 'news', name: '新闻', description: '看新闻' }])
    await mailbox.listen()
    const server = mailbox.mcpServersFor('desk')[0]
    const auth = server.headers[0].value

    // 同一个地址拿两次，结果一样
    assert.deepEqual(mailbox.mcpServersFor('desk'), mailbox.mcpServersFor('desk'))

    const rpc = async (body, options = {}) => {
      const res = await fetch(server.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: auth, ...options.headers },
        body: JSON.stringify(body),
      })
      return { status: res.status, body: await res.json() }
    }

    // 先发 server/discover，要回 -32601 它才退回 initialize
    const discover = await rpc({ jsonrpc: '2.0', id: 1, method: 'server/discover' })
    assert.equal(discover.body.error.code, -32601)

    const init = await rpc({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2025-06-18' } })
    assert.equal(init.body.result.serverInfo.name, 'sidemate')

    const list = await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/list' })
    const names = list.body.result.tools.map(tool => tool.name)
    assert.deepEqual(names, ['list_bots', 'send_to_bot', 'ask_bot'])

    const call = await rpc({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'list_bots', arguments: {} },
    })
    // 同事名单：不含自己（desk），列出 news
    assert.match(call.body.result.content[0].text, /^「新闻」：看新闻/m)
    assert.doesNotMatch(call.body.result.content[0].text, /desk/)

    // 没口令、口令错
    const noToken = await fetch(server.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/list' }),
    })
    assert.equal(noToken.status, 401)
    const badToken = await fetch(server.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer wrong-token' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 6, method: 'tools/list' }),
    })
    assert.equal(badToken.status, 401)

    // 网页发起的连接一律拒
    const fromWeb = await fetch(server.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: auth, origin: 'http://evil.example' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/list' }),
    })
    assert.equal(fromWeb.status, 403)

    // 每个 bot 一个口令：拿 desk 的口令改路径冒充 news，401
    assert.notEqual(mailbox.mcpServersFor('news')[0].headers[0].value, auth)
    const pretend = await fetch(server.url.replace('/mcp/desk', '/mcp/news'), {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: auth },
      body: JSON.stringify({ jsonrpc: '2.0', id: 8, method: 'tools/list' }),
    })
    assert.equal(pretend.status, 401)

    // 不认识的 botId：口令对得上（按它的名字派生的）才说没有这个 bot
    const stranger = await fetch(server.url.replace('/mcp/desk', '/mcp/nobody'), {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: mailbox.mcpServersFor('nobody')[0].headers[0].value },
      body: JSON.stringify({ jsonrpc: '2.0', id: 8, method: 'tools/list' }),
    })
    assert.equal(stranger.status, 404)

    // 通知没有 id，回 202
    const notify = await fetch(server.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: auth },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    })
    assert.equal(notify.status, 202)
  } finally {
    await mailbox?.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('list_bots 每行带上那个伙伴的文件夹（12-16：伙伴之间能互相读）；folderOf 没给、抛错都照常列', async () => {
  const dir = tempDir()
  let mailbox
  let other
  try {
    mailbox = createMailbox({ deliver: async () => ({ text: '好' }), dir, folderOf: (id) => `C:\\sm\\bots\\${id}` })
    mailbox.setBots([{ id: 'desk', name: '桌伴', description: '总助手' }, { id: 'news', name: '新闻', description: '看新闻' }])
    await mailbox.listen()
    const got = await callTool(mailbox, 'desk', 'list_bots', {})
    assert.equal(got.content[0].text, '「新闻」：看新闻 · 文件夹 C:\\sm\\bots\\news')
    other = createMailbox({ deliver: async () => ({ text: '好' }), dir: tempDir(), folderOf: () => { throw new Error('boom') } })
    other.setBots([{ id: 'desk', name: '桌伴', description: '总助手' }, { id: 'news', name: '新闻', description: '看新闻' }])
    await other.listen()
    assert.equal((await callTool(other, 'desk', 'list_bots', {})).content[0].text, '「新闻」：看新闻')
  } finally {
    await mailbox?.close()
    await other?.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('mail.jsonl 里搜不到口令', async () => {
  const dir = tempDir()
  let mailbox
  try {
    mailbox = createMailbox({ deliver: async () => ({ text: '好' }), dir })
    mailbox.setBots([{ id: 'desk', name: '桌伴', description: '总助手' }])
    await mailbox.listen()
    const token = mailbox.mcpServersFor('desk')[0].headers[0].value.replace('Bearer ', '')
    await mailbox.userSays('desk', '说句话')
    await sleep(60)
    const content = readFileSync(join(dir, 'mail.jsonl'), 'utf8')
    assert.ok(content.includes('desk'), '信都记下来了')
    assert.equal(content.includes(token), false, '口令不进落盘文件')
  } finally {
    await mailbox?.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('别的模块可以往同一个服务里挂工具', async () => {
  const dir = tempDir()
  let mailbox
  try {
    mailbox = createMailbox({ deliver: async () => ({ text: '好' }), dir })
    mailbox.setBots([{ id: 'desk', name: '桌伴', description: '总助手' }])
    await mailbox.listen()
    mailbox.addTools({
      tools: [{ name: 'make_routine', description: '建一个例行', inputSchema: { type: 'object', properties: {} } }],
      call: async (botId, name, args) => ({ text: `例行建好了：${args.what}` }),
    })
    const server = mailbox.mcpServersFor('desk')[0]
    const res = await fetch(server.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: server.headers[0].value },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'make_routine', arguments: { what: '每天看新闻' } },
      }),
    })
    const body = await res.json()
    assert.match(body.result.content[0].text, /例行建好了：每天看新闻/)
    assert.throws(() => mailbox.addTools({
      tools: [{ name: 'make_routine', description: '重了' }],
      call: async () => ({ text: '' }),
    }), /重了/)
  } finally {
    await mailbox?.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
