// 桌伴 0.5「一群 bot」里，bot 之间发消息的那一层：信箱。
//
// 做法（照先验原型跑通的那套）：
//   - 每个 bot 一个收件箱，一次只跑一件；正忙就排队（ACP 自己不排队，同一会话再发会报 in flight）。
//   - 桌伴同时在跑的 bot 最多 maxRunning 个（默认 4）。
//   - 对方正忙时（isBusy 标记、或投递时回 busy）：信留着不送，不占名额也不算失败；
//     主进程在这个 bot 一轮会话结束时调 kick 马上接着送，没等到就隔 busyRetryMs 再来看一眼。
//   - bot 之间的信走本地 MCP 工具：list_bots / send_to_bot（异步，默认）/ ask_bot（同步等回答）。
//   - 对方这一轮最后的回答，作为一句新的话送回发信的 bot（只送一次）；回答是 REPLY_SKIP 就不送回。
//   - 来回上限按「轮」算：A 发给 B、B 回给 A，算 1 轮（对方自动带回来的回答算同一轮）。
//     人对任何一个 bot 说一句就清零，重新从第 1 轮数（话走任务窗那条路时，主进程调 userSpoke 清零，不送信）；
//     到上限就拦住，让模型停下来等用户。
//
// 信箱自己不碰 dsh：主进程把 deliver(botId, text) 交进来，信箱只管「往这个 bot 的会话里发一句、等这一轮做完」。
// 每封信记一行到 dir/mail.jsonl；重启后没送出去的、送了没等到回答的，重新排队接着送。
import { createHmac, randomBytes } from 'node:crypto'
import { t } from '../copy/copy.mjs'
import { createMcpServer } from './mcp-server.mjs'
import { BASE_TOOLS } from './tools.mjs'
import { createStore } from './store.mjs'

// 模型可以用这个词结束这一轮：不算回答，不送回给发信的人。
export const REPLY_SKIP = 'REPLY_SKIP'

const DEFAULT_MAX_RUNNING = 4
const DEFAULT_MAX_ROUNDS = 5
const MAX_ROUNDS_CAP = 20
const DEFAULT_ASK_WAIT_MS = 45000
// 对方忙时把信留着，隔多久再来看一眼（兜底用：主进程会在一轮结束时调 kick，正常等不了这么久）
const DEFAULT_BUSY_RETRY_MS = 15000

const numberOf = (text, prefix) => {
  const match = new RegExp(`^${prefix}(\\d+)$`).exec(String(text ?? ''))
  return match ? Number(match[1]) : 0
}

export function createMailbox(options = {}) {
  const {
    deliver,
    dir = '',
    store: storeOverride = null, // 只给测试换：模拟写盘失败这种
    onEvent = () => {},
    maxRunning = DEFAULT_MAX_RUNNING,
    maxRounds = DEFAULT_MAX_ROUNDS,
    askWaitMs = DEFAULT_ASK_WAIT_MS,
    busyRetryMs = DEFAULT_BUSY_RETRY_MS,
    // 主进程标记哪个 bot 正忙（一轮会话没跑完）：忙的 bot 的信先不送，等 kick 或兜底定时器
    isBusy: isBusyOption = null,
    // 转交文件（0.5.1）：send_to_bot 带了 files，把这几份复制进对方的资料（received\），回 { copied: [对方那边的路径], skipped: [没拷成的] }
    attach = null,
    // 一个伙伴的文件夹在哪（12-16：伙伴之间能互相读，list_bots 每行后面带上）；不给就不带
    folderOf = null,
  } = options
  if (typeof deliver !== 'function') throw new Error(t('mail.needDeliver'))

  const roundsCap = Math.min(MAX_ROUNDS_CAP, Math.max(1, Number(maxRounds) || DEFAULT_MAX_ROUNDS))
  const runningCap = Math.max(1, Number(maxRunning) || DEFAULT_MAX_RUNNING)
  const waitMs = Math.max(1, Number(askWaitMs) || DEFAULT_ASK_WAIT_MS)
  const retryMs = Math.max(1, Number(busyRetryMs) || DEFAULT_BUSY_RETRY_MS)
  // isBusy 回调抛了错也当不忙处理：主进程那头的判断出错，不该把送信的路砸了
  const busyNow = (botId) => {
    if (typeof isBusyOption !== 'function') return false
    try {
      return isBusyOption(botId) === true
    } catch {
      return false
    }
  }

  const bots = new Map() // botId -> { id, name, description, active, busy, queue, current }
  const letters = new Map() // 编号 -> 信
  const order = [] // 信按时间排的顺序
  const threads = new Map() // turnId -> turnId
  const threadOrder = [] // turnId 按时间排的顺序
  const threadRounds = new Map() // turnId -> 这一串来回数到第几轮
  const waiting = new Map() // 还没登记的 bot 的信：等 setBots 来了再排队
  const extraTools = new Map() // 别的模块挂进来的工具
  const retryTimers = new Map() // botId -> 对方忙、过会儿再来看的定时器（一个 bot 只留一个）
  const store = storeOverride ?? (dir ? createStore(dir) : null)
  // 主口令只在内存里；给每个 bot 的口令是它按 botId 派生的（同一个 bot 每次一样，进程活着期间不变）
  const secret = randomBytes(32)
  const botToken = (botId) => createHmac('sha256', secret).update(String(botId)).digest('hex')

  let seq = 0
  let turnSeq = 0
  let running = 0
  let rosterReady = false
  let closed = false

  // —— 事件：界面画灰字行、「问了谁 · 几条」用 ——
  function emit(event) {
    try {
      onEvent(event)
    } catch {
      // 界面出错不许把信箱带崩
    }
  }

  function eventOf(type, letter, extra = {}) {
    return {
      type,
      id: letter?.id ?? '',
      from: letter?.from ?? '',
      to: letter?.to ?? '',
      turnId: letter?.turnId ?? '',
      round: letter?.round ?? 0,
      // user（人说的）/ message（bot 主动发的信）/ reply（自动送回的回信）：界面上「问了谁」只数 message
      kind: letter?.kind ?? '',
      ...extra,
    }
  }

  // —— 轮次：一条用户的话带出一串来回 ——
  function newThread() {
    const id = `t${++turnSeq}`
    threads.set(id, id)
    threadOrder.push(id)
    return id
  }

  function knownThread(turnId) {
    if (!turnId) return ''
    if (!threads.has(turnId)) {
      threads.set(turnId, turnId)
      threadOrder.push(turnId)
    }
    return turnId
  }

  // 这一串来回数到第几轮：人被说一句话就清零（人一句话带出的信重新从第 1 轮数）
  function roundsOf(turnId) {
    return threadRounds.get(turnId) ?? 0
  }

  // —— 信 ——
  function addLetter({ kind, from, to, round, replyTo = '', turnId, text, expectReply = true, at = '' }) {
    const id = `m${++seq}`
    const letter = {
      id,
      kind,
      from,
      to,
      round,
      replyTo,
      turnId,
      at: at || new Date().toISOString(),
      text: String(text ?? ''),
      status: 'queued',
      expectReply,
    }
    letters.set(id, letter)
    order.push(id)
    return letter
  }

  function setStatus(letter, status) {
    letter.status = status
    persist()
  }

  function persist() {
    if (!store) return
    try {
      store.save(order.map(id => letters.get(id)))
    } catch (error) {
      // 写盘偶发失败（杀毒、索引临时占住文件）：报个事件完事，别让送信的路卡死
      emit({ type: 'persist-failed', error: String(error?.message ?? error) })
    }
  }

  // —— 排队与派活 ——
  function queueOf(botId) {
    const bot = bots.get(botId)
    if (!bot) {
      if (!waiting.has(botId)) waiting.set(botId, [])
      return waiting.get(botId)
    }
    return bot.queue
  }

  function enqueue(letter) {
    queueOf(letter.to).push(letter)
    emit(eventOf('queued', letter))
    persist()
    pump()
    return letter
  }

  function pump() {
    if (closed) return
    while (running < runningCap) {
      let picked = null
      for (const bot of bots.values()) {
        if (!bot.active || bot.busy || bot.hold || !bot.queue.length) continue
        if (busyNow(bot.id)) {
          // 主进程标记这个 bot 正忙：信留着不动（不进 run、不改状态、不发事件），过会儿再来看；
          // 别的 bot 照送，忙的 bot 也不占全局名额
          scheduleBusyRetry(bot)
          continue
        }
        picked = bot
        break
      }
      if (!picked) return
      void run(picked, picked.queue.shift())
    }
  }

  function promptFor(letter) {
    if (letter.kind === 'user') return letter.text
    const name = bots.get(letter.from)?.name ?? letter.from
    const skip = t('mail.skipHint')
    if (letter.kind === 'reply') {
      return t('mail.replyHead', { name, from: letter.from, replyTo: letter.replyTo, round: letter.round }) + skip + `\n${letter.text}`
    }
    const tail = letter.expectReply === false
      ? t('mail.noReplyHint')
      : t('mail.autoReplyHint')
    return t('mail.letterHead', { name, from: letter.from, id: letter.id, round: letter.round }) + tail + skip + `\n${letter.text}`
  }

  async function run(bot, letter) {
    bot.busy = true
    bot.current = letter
    running++
    setStatus(letter, 'delivered')
    emit(eventOf('delivered', letter))
    let result
    try {
      result = await deliver(bot.id, promptFor(letter))
    } catch (error) {
      result = { error: error?.message ?? String(error) }
    } finally {
      // 名额、busy、current 不管送成送砸都得复原：一次写盘失败、一次抛错，都不许把一个 bot 永久占住
      running--
      bot.busy = false
      bot.current = null
    }
    if (closed) {
      // 信箱关了：这封信不标失败、不发通知，留在 delivered 上，重启后照「送了没等到结果」重新排队
      return
    }
    if (result?.busy) {
      // isBusy 和真正开始投递之间撞上了（刚才回调还说有空，送的时候又忙了）：不算失败、不发「没送到」；
      // 信放回这个 bot 队首（除了开头已发出的 delivered，这条路上不再发别的事件），过 busyRetryMs 再试；
      // 名额和 busy 都是放开的，放回队首后马上 pump，别的 bot 的信不用等这个定时器
      setStatus(letter, 'queued')
      bot.queue.unshift(letter)
      scheduleBusyRetry(bot)
      pump()
      return
    }
    const failure = result?.error ? String(result.error) : ''
    const text = typeof result?.text === 'string' ? result.text : ''
    if (failure) {
      failLetter(letter, failure, t('mail.failedBack', { id: letter.id, error: failure }))
      persist()
      pump()
      return
    }
    const waiter = letter.waiter
    if (text.trim() === REPLY_SKIP) {
      // 模型用这个词结束这一轮：不算回答，不往回送
      setStatus(letter, 'skipped')
      emit(eventOf('skipped', letter))
      if (letter.kind === 'user') finishUser(letter, { text: '' })
      else if (waiter && !waiter.expired) {
        waiter.expired = true
        clearTimeout(waiter.timer)
        waiter.resolve({ text: '' })
      }
      persist()
      pump()
      return
    }
    if (letter.kind === 'user') {
      setStatus(letter, 'answered')
      emit(eventOf('answered', letter, { text }))
      finishUser(letter, { text, stopReason: result?.stopReason })
      persist()
      pump()
      return
    }
    if (letter.kind !== 'message') {
      // 回信送到对方手里，对方答完不再往回送（不然会绕圈）
      setStatus(letter, 'answered')
      emit(eventOf('answered', letter, { text }))
      persist()
      pump()
      return
    }
    if (waiter && !waiter.expired) {
      waiter.expired = true
      clearTimeout(waiter.timer)
      waiter.resolve({ text })
      setStatus(letter, 'answered')
      emit(eventOf('answered', letter, { text }))
      persist()
      pump()
      return
    }
    setStatus(letter, 'answered')
    emit(eventOf('answered', letter, { text }))
    if (letter.expectReply !== false) {
      // 对方的回答，作为一句新的话送回发信的人（只送一次）
      enqueue(addLetter({
        kind: 'reply',
        from: bot.id,
        to: letter.from,
        round: letter.round,
        replyTo: letter.id,
        turnId: letter.turnId,
        text,
      }))
    }
    persist()
    pump()
  }

  // 一封信到不了对方手里：标失败；发信的 bot 拿到一句「没送到」，问的人拿到错
  function failLetter(letter, failure, backText) {
    setStatus(letter, 'failed')
    emit(eventOf('failed', letter, { error: failure }))
    if (letter.kind === 'user') {
      finishUser(letter, { error: failure })
    } else if (letter.kind === 'message') {
      const waiter = letter.waiter
      if (waiter && !waiter.expired) {
        // 同步问：工具结果里就说了，不用再送一句回去
        waiter.expired = true
        clearTimeout(waiter.timer)
        waiter.resolve({ text: '', error: failure })
      } else {
        sendFailureBack(letter, backText)
      }
    }
  }

  // 对方忙：这个 bot 先歇 busyRetryMs，这期间 pump 不挑它（别的 bot 照送，全局名额也放开）。
  // 一个 bot 只留一个定时器：hold 挡着 pump 不会再给它起新的，这里再兜一道
  function scheduleBusyRetry(bot) {
    if (closed) return
    bot.hold = true
    if (retryTimers.has(bot.id)) return
    const timer = setTimeout(() => {
      retryTimers.delete(bot.id)
      bot.hold = false
      pump()
    }, retryMs)
    timer.unref?.()
    retryTimers.set(bot.id, timer)
  }

  // —— 对外：这个 bot 的一轮会话结束了，主进程调这个，它的信马上接着送（不用等兜底定时器） ——
  function kick(botId) {
    const id = String(botId ?? '')
    const timer = retryTimers.get(id)
    if (timer) {
      clearTimeout(timer)
      retryTimers.delete(id)
    }
    const bot = bots.get(id)
    if (bot) bot.hold = false
    pump()
  }

  // 送不到要说出来：给发信的人送回一句，别让它以为还在慢慢答
  function sendFailureBack(letter, text) {
    enqueue(addLetter({
      kind: 'reply',
      from: letter.to,
      to: letter.from,
      round: letter.round,
      replyTo: letter.id,
      turnId: letter.turnId,
      text,
    }))
  }

  function finishUser(letter, { text = '', stopReason, error } = {}) {
    const resolve = letter.resolve
    if (!resolve) return
    letter.resolve = null
    resolve({ turnId: letter.turnId, text, stopReason, error })
  }

  // —— 对外：同事名单 ——
  function setBots(list) {
    const incoming = Array.isArray(list) ? list : []
    const ids = new Set()
    for (const item of incoming) {
      const id = String(item?.id ?? '').trim()
      if (!id) continue
      ids.add(id)
      let bot = bots.get(id)
      if (!bot) {
        bot = { id, name: id, description: '', active: true, busy: false, queue: [], current: null, hold: false }
        bots.set(id, bot)
      }
      bot.name = String(item?.name ?? bot.name)
      bot.description = String(item?.description ?? bot.description)
      bot.active = true
    }
    for (const bot of bots.values()) {
      if (!ids.has(bot.id)) bot.active = false
    }
    // 发给已经不在名单里的 bot 的信（还排着队的）：标失败，按「没送到」的路子告诉发信的人
    const gone = t('mail.goneError')
    for (const bot of bots.values()) {
      if (ids.has(bot.id)) continue
      for (const letter of bot.queue.splice(0)) {
        failLetter(letter, gone, t('mail.failedBack', { id: letter.id, error: gone }))
      }
    }
    // 一直在等的信（名单里没有这个 bot）：也当送不到
    for (const [id, queue] of [...waiting]) {
      if (ids.has(id)) continue
      for (const letter of queue.splice(0)) {
        failLetter(letter, gone, t('mail.failedBack', { id: letter.id, error: gone }))
      }
      waiting.delete(id)
    }
    // 等着见主人的信：bot 来了就排队
    for (const [id, queue] of [...waiting]) {
      const bot = bots.get(id)
      if (!bot || !bot.active) continue
      bot.queue.push(...queue)
      waiting.delete(id)
    }
    rosterReady = true
    persist()
    pump()
    return [...bots.values()].filter(bot => bot.active).map(bot => ({ id: bot.id, name: bot.name, description: bot.description }))
  }

  // —— 对外：用户对某个 bot 说一句 ——
  function userSays(botId, text) {
    const id = String(botId ?? '').trim()
    const bot = bots.get(id)
    if (rosterReady && (!bot || !bot.active)) {
      return Promise.resolve({ turnId: '', text: '', error: t('mail.noSuchBot', { id }) })
    }
    const turnId = newThread()
    threadRounds.clear() // 人说了一句话，来回重新数
    return new Promise(resolve => {
      const letter = addLetter({ kind: 'user', from: 'user', to: id, round: 0, turnId, text })
      letter.resolve = resolve
      enqueue(letter)
    })
  }

  // —— 对外：用户对某个 bot 开了口（话本身走任务窗那条路，不进信箱） ——
  // 主进程在用户对 bot 说话时调这个：只把来回计数清零，不送信、不建 letter、不发事件。
  // 清零口径照 userSays：人对任何一个 bot 说一句，来回就整个重新数，不用挑只跟这个 bot 有关的那几条
  // （botId 是主进程传过来的，这里清零用不上，先收着）。
  function userSpoke(botId) {
    threadRounds.clear() // 人说了一句话，来回重新数
  }

  // —— 对外：这一轮用户请求引出的所有信（按时间） ——
  // 给了 turnId 就取那一轮的全部信（界面按 to 分组数「问了谁 · 几条」）；
  // 只给 botId 就取这个 bot 最近一轮的信。
  function threadOf(botId, turnId) {
    let wanted = turnId ? (threads.has(turnId) ? turnId : '') : ''
    if (!wanted) {
      const id = String(botId ?? '')
      for (let i = threadOrder.length - 1; i >= 0; i--) {
        const thread = threadOrder[i]
        const hit = order.some(key => {
          const letter = letters.get(key)
          return letter && letter.turnId === thread && (letter.from === id || letter.to === id)
        })
        if (!hit) continue
        wanted = thread
        break
      }
    }
    if (!wanted) return []
    return order
      .map(id => letters.get(id))
      .filter(letter => letter && letter.turnId === wanted)
      .map(letter => ({
        id: letter.id,
        kind: letter.kind,
        from: letter.from,
        to: letter.to,
        round: letter.round,
        replyTo: letter.replyTo,
        turnId: letter.turnId,
        at: letter.at,
        text: letter.text,
        status: letter.status,
      }))
  }

  // —— MCP 工具 ——
  function findBot(key) {
    const id = String(key ?? '').trim()
    if (!id) return null
    const direct = bots.get(id)
    if (direct && direct.active) return direct
    for (const bot of bots.values()) {
      if (bot.active && bot.name === id) return bot
    }
    return null
  }

  // 名单只给名字和管什么，不给编号：编号是程序自己用的，模型拿到就会说给用户听（12-10：「写作（bmxhfjqe2e9）」）。
  // 发信认名字（findBot）；只有同名的才带上编号，好让它分得清
  function listBots(selfId) {
    const rows = []
    const others = [...bots.values()].filter(bot => bot.active && bot.id !== selfId)
    for (const bot of others) {
      const twin = others.some(one => one !== bot && one.name === bot.name)
      const name = twin ? t('mail.twinName', { name: bot.name, id: bot.id }) : t('mail.botName', { name: bot.name })
      let folder = ''
      try { folder = typeof folderOf === 'function' ? String(folderOf(bot.id) || '') : '' } catch { folder = '' }
      rows.push(`${name}：${bot.description}${bot.busy ? t('mail.busyMark') : ''}${folder ? t('mail.botFolder', { path: folder }) : ''}`)
    }
    if (!rows.length) return t('mail.noOthers')
    return rows.join('\n')
  }

  // 发信：先看轮次到没到上限
  function planSend(selfId, targetKey, message) {
    const target = findBot(targetKey)
    if (!target) return { error: t('mail.noSuchBotHint', { id: targetKey }) }
    if (target.id === selfId) return { error: t('mail.noSelfSend') }
    const parent = bots.get(selfId)?.current
    const turnId = parent?.turnId ?? newThread()
    const nextRound = roundsOf(turnId) + 1
    if (nextRound > roundsCap) {
      // 到上限了：这封信不送，但记下来（信头里的轮数也记着），界面能看见「问了被拦」
      const blocked = addLetter({
        kind: 'message',
        from: selfId,
        to: target.id,
        round: nextRound,
        turnId,
        text: String(message ?? ''),
      })
      blocked.status = 'blocked'
      emit(eventOf('round-limit', blocked))
      persist()
      return { error: t('mail.roundLimit', { rounds: roundsCap }) }
    }
    threadRounds.set(turnId, nextRound)
    const letter = addLetter({
      kind: 'message',
      from: selfId,
      to: target.id,
      round: nextRound,
      turnId,
      text: String(message ?? ''),
    })
    return { letter, target }
  }

  async function sendToBot(selfId, args) {
    const expectReply = args?.expect_reply !== false
    // 带了文件：先复制进对方的资料，信里写对方那边的路径（对方会话读自己的资料最顺）
    let message = args?.message
    const files = Array.isArray(args?.files) ? args.files.filter((one) => typeof one === 'string' && one.trim()) : []
    let skippedNote = ''
    if (files.length && typeof attach === 'function') {
      const target = findBot(args?.to)
      if (target && target.id !== selfId) {
        let got = null
        try { got = await attach(selfId, target.id, files) } catch (error) { got = { copied: [], skipped: files, error: error?.message || '' } }
        const copied = Array.isArray(got?.copied) ? got.copied : []
        if (copied.length) message = `${String(message ?? '')}\n\n${t('mail.filesAttached', { list: copied.join('\n') })}`
        const skipped = Array.isArray(got?.skipped) ? got.skipped : []
        if (skipped.length) skippedNote = t('mail.filesSkipped', { list: skipped.join('、') })
      }
    }
    const planned = planSend(selfId, args?.to, message)
    if (planned.error) return { isError: true, text: planned.error }
    const { letter, target } = planned
    letter.expectReply = expectReply
    enqueue(letter)
    const queue = queueOf(target.id)
    const position = queue.indexOf(letter)
    const tail = position >= 0 ? t('mail.queuedAt', { name: target.name, position: position + 1 }) : ''
    const back = expectReply ? t('mail.replyLater') : ''
    return { text: t('mail.delivered', { name: target.name, id: letter.id, round: letter.round }) + tail + back + skippedNote }
  }

  async function askBot(selfId, args) {
    const planned = planSend(selfId, args?.to, args?.message)
    if (planned.error) return { isError: true, text: planned.error }
    const { letter, target } = planned
    const answer = await new Promise(resolve => {
      const waiter = { expired: false, resolve, timer: null }
      waiter.timer = setTimeout(() => {
        if (waiter.expired) return
        waiter.expired = true
        letter.waiter = null
        emit(eventOf('ask-timeout', letter))
        resolve({ text: t('mail.askTimeout', { name: target.name, id: letter.id }), timedOut: true })
      }, waitMs)
      // 不拦着进程退出：正常会在 close() 里清掉这条定时器，这条是保险
      waiter.timer.unref?.()
      letter.waiter = waiter
      enqueue(letter)
    })
    if (answer.error) return { isError: true, text: t('mail.askFailed', { name: target.name, id: letter.id, error: answer.error }) }
    if (answer.closed) return { text: t('mail.askClosed', { name: target.name, id: letter.id }) }
    if (answer.timedOut) return { text: answer.text }
    if (answer.text === '' && letter.status === 'skipped') return { text: t('mail.askSkipped', { name: target.name, id: letter.id }) }
    return { text: t('mail.askAnswerHead', { name: target.name, id: letter.id }) + `\n${answer.text}` }
  }

  async function callTool(botId, name, args) {
    if (name === 'list_bots') return { text: listBots(botId) }
    if (name === 'send_to_bot') return sendToBot(botId, args)
    if (name === 'ask_bot') return askBot(botId, args)
    const extra = extraTools.get(name)
    if (!extra) return { isError: true, text: t('deskTools.noTool', { name }) }
    const result = await extra.call(botId, name, args ?? {})
    return { text: String(result?.text ?? ''), isError: result?.isError === true }
  }

  function listTools() {
    const all = BASE_TOOLS.map(tool => ({ ...tool }))
    for (const extra of extraTools.values()) all.push({ ...extra.definition })
    return all
  }

  // 别的模块（比如例行）往同一个本地服务里挂工具
  function addTools({ tools, call } = {}) {
    const list = Array.isArray(tools) ? tools : []
    for (const definition of list) {
      const name = String(definition?.name ?? '').trim()
      if (!name) continue
      if (BASE_TOOLS.some(tool => tool.name === name) || extraTools.has(name)) {
        throw new Error(t('mail.toolNameClash', { name }))
      }
      extraTools.set(name, { definition, call })
    }
  }

  // —— 接着上次接着送 ——
  function restore() {
    if (!store) return
    for (const row of store.load()) {
      const id = String(row?.id ?? '')
      if (!id || letters.has(id)) continue
      const letter = {
        id,
        kind: row.kind ?? 'message',
        from: row.from ?? '',
        to: row.to ?? '',
        round: Number(row.round) || 0,
        replyTo: row.replyTo ?? '',
        turnId: knownThread(row.turnId),
        at: row.time ?? row.at ?? '',
        text: String(row.text ?? ''),
        status: row.status ?? 'queued',
        // 老数据没存过这个字段：当要回信
        expectReply: row.expectReply === false ? false : true,
      }
      letters.set(id, letter)
      order.push(id)
      seq = Math.max(seq, numberOf(id, 'm'))
      turnSeq = Math.max(turnSeq, numberOf(letter.turnId, 't'))
      threadRounds.set(letter.turnId, Math.max(roundsOf(letter.turnId), letter.round))
    }
    // 没送出去的、送了没等到回答的，重新排队
    for (const id of [...order]) {
      const letter = letters.get(id)
      if (!letter) continue
      if (letter.status !== 'queued' && letter.status !== 'delivered') continue
      letter.status = 'queued'
      enqueue(letter)
    }
  }

  const server = createMcpServer({
    // 每个 bot 一个口令（主口令按 botId 派生）：一个 bot 改了路径也冒充不了别的 bot
    tokenFor: botToken,
    hasBot: id => Boolean(bots.get(id)?.active),
    listTools,
    callTool,
    onEvent: emit,
  })

  restore()
  // 端口从建信箱起就定下来（后面不再变），免得主进程拿到的服务表指纹一变就重开会话
  server.listen().catch(() => {})

  return {
    setBots,
    userSays,
    userSpoke,
    kick,
    listen: async () => {
      await server.listen()
    },
    mcpServersFor(botId) {
      const port = server.port
      if (!port) throw new Error(t('mail.noAddress'))
      return [{
        type: 'http',
        name: 'sidemate',
        url: `http://127.0.0.1:${port}/mcp/${encodeURIComponent(String(botId ?? ''))}`,
        headers: [{ name: 'authorization', value: `Bearer ${botToken(String(botId ?? ''))}` }],
      }]
    },
    threadOf,
    addTools,
    close: async () => {
      closed = true
      for (const timer of retryTimers.values()) clearTimeout(timer)
      retryTimers.clear()
      // 还在等的同步问直接放掉，别让人一直挂在工具调用里
      for (const letter of letters.values()) {
        if (letter.waiter && !letter.waiter.expired) {
          letter.waiter.expired = true
          clearTimeout(letter.waiter.timer)
          letter.waiter.resolve({ text: '', closed: true })
        }
      }
      await server.close()
    },
  }
}
