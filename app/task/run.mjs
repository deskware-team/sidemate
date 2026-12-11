// 任务窗主进程这头：手里一张对话表，任务窗只显示其中一条（shown）。
// 干活中切去看别的对话、点「＋ 新任务」，正在跑的那条留在后台接着跑，回来照样看得到进度、产出和报错。
// 不排队：每条对话自己一个 dsh 进程同时跑，厂商限并发就报它自己的错（dsh 重试完了报码 + 原文）。
// 一条对话的状态和一轮的流水线在 ./session.mjs；这里管看哪条、窗上的按钮、拖放、贴的东西、小岛那头的「几个在跑」。
// 外部能力（dsh、工作区、模型、对话记录）全从 deps 传进来，不 import electron，node --test 直接测。
// deps：runTask / prepareTask / finishTask / deliverOutput / clearWorkspace /
// snapshotWorkspace / root / model / extensions / recent / onRecent / onPet /
// onView / openSettings / pickFiles / openPath / history（对话记录，可不传） / log。

import { existsSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'
import { addRecent, key } from './paths.mjs'
import { toTaskView } from './view.mjs'
import { createSession } from './session.mjs'
import { dropFiles } from './drop.mjs'
import { count } from '../usage/counts.mjs'
import { unseenNames } from './unseen.mjs'
import { unseenPending } from './pending.mjs'
import { baseName } from './paths.mjs'
import { charsText } from './paste-plan.mjs'
import { statusMap } from './history-view.mjs'
import { isSavedTextName, pasteDir, restoreText, saveImage, saveText } from './paste.mjs'
import { recentTasks } from './recent-tasks.mjs'
import { appPaths, dataPaths } from '../paths.mjs'
import { t } from '../copy/copy.mjs'
import { kindText, THINKING } from './status-kind.mjs'
import { readGrants, revokeGrant, watchGrants } from './grants.mjs'
import { botDir } from '../bots/index.mjs'
import { INTRO_BOTS, createGreeter } from './greet.mjs'

// 选好文件夹以后伙伴还在说话：隔多久再看一次、最多看几次（1 秒一次，一分钟）
const FOLDER_WAIT_MS = 1000
const FOLDER_WAIT_TRIES = 60

// 后台那一轮没做完：出错、停在半路（忙、服务出错、一直没回）、干活的程序中途断了（St608）。
// 左边头像都摆「没做成」，不能当成做完了的「有新消息」（12-10 回归 r2 P1-2）；用户自己点的停下不算
export function unfinished(state) {
  if (!state || state.phase === 'error' || state.phase === 'paused') return Boolean(state)
  const last = Array.isArray(state.flow) ? state.flow[state.flow.length - 1] : null
  return state.phase === 'stopped' && last?.kind === 'note' && last.text === t('St608')
}

export function createRunner(deps = {}) {
  const log = deps.log || (() => {})
  let recent = Array.isArray(deps.recent) ? deps.recent.slice() : []
  let seq = 0
  const newRunId = () => `run-${Date.now().toString(36)}-${(seq += 1)}`
  let foreground = false // 任务窗在不在前台：只有正看着的那条算在前台
  // 还一条任务对话都没有（新用户）：空对话里摆几个能点的例子；发出第一句就不再摆。只在起来时数一次
  let starter = (() => { try { return deps.history ? deps.history.list({ kind: 'task' }).length === 0 : false } catch { return false } })()
  let running = 0 // 上回告诉小岛的「几个在跑」
  let lastSig = '' // 上次告诉界面的状态签名
  const sessions = [] // 正看着的那条，加上切走了还留着的（在跑的、在后台跑完还没回来看的）
  // 在后台做完了一轮、还没切过去看的那几条（切过去就清掉）。
  // 0.5 的 bot 对话一直留在表里，不能拿「不在眼前」当「没看」：去过一次再切走的 bot 会一直挂着新消息的点
  const unread = new Set()

  const make = () => {
    const one = createSession({ deps, log, newRunId, onChange, onSettled, onFolderStart })
    sessions.push(one)
    return one
  }

  // 0.5 起：一个 bot 一段对话（deps.bots 给 bot 列表、现在看哪个）。每个 bot 在表里一条固定的会话，
  // 第一次用到时从它文件夹里的对话记录接上（重启以后接着聊）；切走了也不拆，回来就是原样。
  function sessionFor(id) {
    const known = sessions.find((one) => one.bot()?.id === id)
    if (known) return known
    const bot = deps.bots?.get(id)
    if (!bot) return null
    const one = createSession({ deps, log, newRunId, onChange, onSettled, onFolderStart, bot: { id: bot.id, name: bot.name } })
    let record = null
    try { record = deps.history ? deps.history.get(bot.dir) : null } catch (error) { log('history-failed', { action: 'get', error: error?.message || '' }) }
    if (record) one.restore(record)
    sessions.push(one)
    return one
  }
  let shown = (deps.bots && sessionFor(deps.bots.current())) || make()
  // 「＋」里新建的伙伴：切过去以后它先开口打招呼、问分工（./greet.mjs）
  const greeter = createGreeter({ deps, log, newRunId, find: (id) => sessions.find((one) => one.bot()?.id === id) || null })
  // 桌伴、新闻（./greet.mjs 的 INTRO_BOTS）：对话还空着、第一次给用户看到（任务窗到前台、切过去）就先开口自我介绍（12-11）。
  // 一个进程里每个只试一次；有对话记录的不打（还空着、用户先开口了由 greeter 自己看）。真窗口才开（deps.introduce），测试里的不开
  const introduced = new Set()
  function introduce(one) {
    const bot = deps.introduce === true ? one?.bot() : null
    if (!bot || !INTRO_BOTS.has(bot.id) || introduced.has(bot.id) || one.historyId()) return
    introduced.add(bot.id)
    greeter.later(bot)
  }

  // 在一个文件夹里真开干了：记进右键「最近」（只拖进来不记）
  function onFolderStart(dir) {
    recent = addRecent(recent, dir)
    deps.onRecent?.(recent)
  }

  // 一条对话的状态变了：任务窗看着它就重画；在跑的个数变了告诉小岛（两个以上时冒「执行中 · N 个任务」）
  function onChange(one) {
    const sig = statusSig()
    // 看着的那条变了就重画；后台那条变了、状态签名也变了才重画（历史那头的标记要跟着变）
    if (one === shown || sig !== lastSig) {
      lastSig = sig
      deps.onView?.(view())
    }
    const count = sessions.filter((each) => each.running()).length
    if (count === running) return
    running = count
    deps.onPet?.({ type: 'running', count })
  }

  // 这些对话各是什么状态：在跑的在眼前看的，都摆成一份清单（判断在 ./history-view.mjs）
  function statusRows() {
    return sessions.map((one) => ({ id: one.historyId() || '', running: one.running(), shown: one === shown, unread: unread.has(one) }))
  }

  // 一条对话现在的状态：'running' 在跑、'unread' 在后台跑完了还没回来看、'' 没有
  function statusOf(historyId) {
    const id = String(historyId ?? '')
    if (!id) return ''
    return statusMap(statusRows())[id] || ''
  }

  // 一个 bot 那段对话是不是「后台做完了还没回来看」（小岛的新闻红点照它；没那段对话就是没有）
  function botUnread(botId) {
    const one = sessions.find((each) => each.bot()?.id === String(botId ?? ''))
    return one ? !one.running() && unread.has(one) : false
  }

  // 状态签名：哪些对话在跑、哪些跑完了还没看。变了界面就知道要重新要列表
  function statusSig() {
    const map = statusMap(statusRows())
    // 后台挂着权限卡也算一种状态：左边头像要冒「等你确认」，不然一直是「思考中」（12-10 回归 r4 P1-2）
    const asking = sessions.filter((one) => one.state().flow.some((each) => each.kind === 'permission')).map((one) => one.historyId() || '').sort()
    return Object.keys(map).sort().map((id) => `${id}:${map[id]}`).join(',') + `|ask:${asking.join(',')}`
  }

  // 一条对话这一轮收场了：不在眼前（切走了、在后台跑完的）、而且是干完了的，就收拾它的临时文件，产出留着。
  // 在眼前的先不收拾：接着说还要用那些副本，等用户离开它时再收拾（switchTo、「＋ 新任务」）。
  // 停在「继续」「等你回答」「已停止」、出错停下的，对话流里有装技能卡的，也先不收拾：
  // 回来点「继续」要接着用之前写的草稿，点「安装」要读工作区里的方案。等用户离开它或者收下时再收拾
  function onSettled(one) {
    // bot 这一轮做完了：排着给它的信马上送（不等信箱的兜底定时器）
    if (one.bot()) deps.bots?.idle?.(one.bot().id)
    // 没人看着时做完的：记成有新消息（顶栏切换下拉的点、小岛的新闻红点照它）。
    // 「没人看着」= 不在眼前，或者在眼前但任务窗没在前台（收起来了、在用别的程序）——
    // 看完新闻 bot 就关窗，第二天早上的早报送进来，也得亮红点
    if (one !== shown || !foreground) {
      unread.add(one)
      onChange(one)
      deps.onUnread?.()
    }
    if (one === shown) return
    const now = one.state()
    if (now.phase !== 'done' || now.flow.some((item) => item.kind === 'install')) return
    one.tidy()
  }

  const view = () => {
    const root = deps.root?.() || ''
    const tasks = root ? recentTasks(root) : []
    const allTasks = root && existsSync(appPaths(root).tasks) ? appPaths(root).tasks : ''
    // 小块还在不在：主进程看得到文件在不在（页面看不了）
    const hasVision = () => deps.hasVisionModel?.() === true
    // 顶栏那个「预览」按钮：这次对话有成品或材料才显示（主进程数文件，页面只管显示）
    const place = shown.state().place || {}
    const preview = deps.previewInfo ? deps.previewInfo(place.dir || '') : { path: '', count: 0 }
    const sig = statusSig()
    const rows = botRows()
    // 它的浏览器起着没有（顶栏那个小图标照它露不露；平时不露）
    const browser = shown.bot() ? deps.browserOf?.(shown.bot().id) || null : null
    return { ...toTaskView(shown.state(), { root, recent, recentTasks: tasks, allTasks, historyId: shown.historyId() || '', exists: (p) => Boolean(p) && existsSync(p), unseen, hasVision, preview, starter, bots: rows, side: sideNow(rows), palette: deps.bots?.palette?.() || [], asks: shown.bot() ? deps.bots?.asks?.of(shown.bot().id) : null, browser }), statusSig: sig }
  }

  // 右边那块侧栏（0.5 起，只有伙伴有）：开没开、在哪一页、在不在预览哪份文件；开着时问主进程要这个伙伴的资料和定时任务。
  // 预览（12-08 定稿 ⑪）：点成品卡、资料里的文件，侧栏那个位置换成这份文件的预览（宽一点），点 × 回到侧栏
  let side = { open: false, tab: 'activity', preview: '' }
  function sideNow(rows = null) {
    const bot = shown.bot()
    if (!bot || !side.open) return null
    let info = {}
    try { info = deps.bots?.side?.(bot.id) || {} } catch (error) { log('side-failed', { error: error?.message || '' }) }
    // 齿轮里「删除这个伙伴」：叫什么（rows 是刚读的伙伴列表，改过名的照新名字）、能不能删（桌伴不能）、在不在干活（在干活不让删）
    const name = rows?.find((one) => one.id === bot.id)?.name || bot.name
    // 「动态」里「放行过的」那一节：伙伴目录里的 grants.json（./grants.mjs）
    const grants = readGrants(grantsDir(bot.id))
    return { ...side, ...info, bot: bot.id, name, grants, removable: deps.bots?.removable?.(bot.id) === true, busy: shown.running() }
  }
  // 设置 · 能力 · 权限里收回、改成始终允许了：侧栏开着就重画（「放行过的」每次画都现读）
  const unwatchGrants = watchGrants(() => { if (side.open && shown.bot()) deps.onView?.(view()) })
  // 伙伴自己的目录（grants.json 在这儿，不在 files\ 里）：没有数据根就空着（读出来是空清单）
  function grantsDir(id) {
    const root = deps.root?.() || ''
    try { return root ? botDir(root, id) : '' } catch { return '' }
  }
  function setSide(next) {
    if (!shown.bot()) return
    const open = next.open !== undefined ? next.open === true : side.open
    const tab = typeof next.tab === 'string' ? next.tab : side.tab
    // 关了、换了页签：预览收掉；给了新的那份就换成它
    const preview = !open || typeof next.tab === 'string' ? '' : typeof next.preview === 'string' ? next.preview : side.preview
    side = { open, tab, preview }
    deps.onSide?.(open, preview)
    deps.onView?.(view())
  }

  // 现在看着的这条对话用的模型自己看不看得了图
  const sees = () => shown.sees()
  // 输入框上方那句话：现在的模型看不了图时，带着的图、扫描的 PDF 哪几份它读不了内容（./unseen.mjs）
  const unseen = (files) => (deps.visionOf ? unseenNames(files, { sees }) : [])
  // 拦：还没发出去的那几份里，有现在的模型读不了内容的（图片、扫描的 PDF）——这几份带着就发不出去
  const blocked = () => (deps.visionOf ? unseenPending(shown.state(), { sees }).length > 0 : false)
  // 拦下来时记一行：带的是什么、拦的是哪一种操作（不发出去，页面上按钮也灰着）
  const refuse = (what) => {
    if (!blocked()) return false
    const names = unseenPending(shown.state(), { sees }).map((one) => one.name)
    log('send-blocked', { what, files: names })
    return true
  }

  // 换去看另一条：正看着的那条在跑就留在后台接着跑（跑完时收拾）；没在跑就收拾掉临时文件、不留了（对话记录里还有）
  function switchTo(next) {
    const old = shown
    if (old === next) return
    if (old.running()) old.feed({ type: 'window', foreground: false })
    // bot 的那段对话一直留在表里（回来就是原样）；0.4 那种任务没在跑就收拾掉、不留了
    else if (!old.bot()) {
      old.tidy()
      sessions.splice(sessions.indexOf(old), 1)
    }
    shown = next
    // 侧栏里正在预览上一个伙伴的文件：收掉，回到侧栏
    if (side.preview) { side = { ...side, preview: '' }; deps.onSide?.(side.open, '') }
    unread.delete(next) // 切过来看了：新消息算看过
    if (!sessions.includes(next)) sessions.push(next)
    next.feed({ type: 'window', foreground })
    log('switch', { historyId: next.historyId() || '', background: sessions.filter((one) => one !== next && one.running()).length })
    lastSig = statusSig()
    deps.onView?.(view())
    deps.onSees?.(sees())
    paintPet()
  }

  // 小岛是你最后跟哪个 bot 说话就是哪个的颜色（0.5 定稿：桌伴照旧墨色，别的用自己的颜色；0.4 那种任务也是墨色）。
  // 0.5.1：再带上它叫什么、用户是不是还算新手（悬停时老用户写伙伴的名字，新手照旧冒玩法提示）
  function paintPet() {
    const bot = shown.bot()
    let color = ''
    let name = ''
    try { const one = bot ? deps.bots?.get(bot.id) : null; color = one?.color || ''; name = one?.name || bot?.name || '' } catch { /* 读不出来就墨色 */ }
    let newbie = false
    try { newbie = deps.newbie?.() === true } catch { newbie = false }
    deps.onPet?.({ type: 'bot', color, name, newbie })
  }

  // 「＋ 新任务」（只有 0.4 那种任务有）：看着的这条在跑就留在后台接着跑，另开一条空的；没在跑就照旧收下、清空。
  // 伙伴的那段对话不清空（12-08 起「清空对话」去掉了）：一直接着说，长了 dsh 自己压缩
  //（compaction-basic），压缩前先让它把要紧的事记进记忆（./flush.mjs），跟 OpenClaw 一个做法
  function fresh() {
    if (shown.bot()) return
    if (shown.running()) switchTo(make())
    else shown.feed({ type: 'new' })
    deps.onSees?.(sees())
  }

  // 换去看另一个 bot：现在看着的在干活就留在后台接着干
  function showBot(id) {
    const next = typeof id === 'string' ? sessionFor(id) : null
    if (!next) return { ok: false }
    deps.bots?.setCurrent?.(id)
    switchTo(next)
    deps.onSees?.(sees())
    if (foreground) introduce(next)
    return { ok: true }
  }

  // 这个 bot 开了新的一轮（用户说了话、来了信、清空对话）：上一轮给的「下一步」「要登录」作废（./bot-asks.mjs）
  function dropAsks(one) {
    const bot = one?.bot()
    if (bot) deps.bots?.asks?.clear(bot.id)
  }

  // 人在右边浏览器里登好了点「交还」：这个 bot 刚好在等登录、也没在干活，就替人说一句「登好了」让它接着做
  function loginBack(botId) {
    if (!deps.bots?.asks?.dropLogin(botId)) return
    const one = sessions.find((each) => each.bot()?.id === botId)
    if (!one || one.running()) return
    dropAsks(one)
    one.feed({ type: 'send', text: t('flow.loginDone'), runId: newRunId() })
  }

  // 用户在选文件夹框里选好了（或者关掉了）：悄悄告诉那个伙伴（不显示在对话里），它接着做（app/bots/folders.mjs）。
  // 它这一轮还没收场（调了 ask_folder 正在说那句「请你选」）：等它停下再说，最多等 FOLDER_WAIT_TRIES 回
  function folderBack(botId, text, tries = 0) {
    const one = sessions.find((each) => each.bot()?.id === String(botId ?? ''))
    if (!one || !text) return
    if (one.running()) {
      if (tries < FOLDER_WAIT_TRIES) setTimeout(() => folderBack(botId, text, tries + 1), FOLDER_WAIT_MS).unref?.()
      return
    }
    one.feed({ type: 'send', text: `${t('deskHint')}${text}`, runId: newRunId(), hidden: true, utterance: t('usage.folderTask') })
  }

  // 这个 bot 的浏览器页面列表来了（宿主那边报的）：记在它那段对话的这一轮上，
  // 这一轮用过浏览器、或者模型叫了 show_page，做完就在这一轮后面挂一张网页卡
  function notePages(botId, pages) {
    const one = sessions.find((each) => each.bot()?.id === String(botId ?? ''))
    if (one) one.notePages(pages)
  }

  // 信箱报上来的动静（app/mailbox 的 onEvent）：某个 bot 主动发了一封信，就记在它正在跑的这一轮上（回答下面挂「问了谁」）
  function noteMail(event) {
    if (event?.type !== 'queued' || event.kind !== 'message') return
    count('feature.mail')
    const from = sessions.find((one) => one.bot()?.id === event.from)
    const to = deps.bots?.get(event.to)
    if (from && to) from.noteAsked(to.name)
  }

  // 信箱往某个 bot 的会话里送一封信（app/mailbox 的 deliver）：那个 bot 不在干活就开一轮，等这一轮做完把回答交回去；
  // 正在干活（用户刚好在跟它说话）就立刻回 busy：信箱把信放回队首，等它这一轮做完（kick）再送，这期间不占名额。
  // text 是带信头的整封信（给模型），said 是界面上那句。
  // files：随信来的成品（定时任务这一期做出来的，12-09 u4 P1-7）：这一轮收场时挂成成品卡、记进对话记录（第一轮的对话记录要等开工才有），
  // 点了照常在侧栏预览；模型自己已经交过同一份的不重复挂
  async function deliverTo(botId, text, { said, from, files = [] } = {}) {
    const one = sessionFor(botId)
    if (!one) return { text: '', error: t('bots.wire.noSuchBot', { id: botId }) }
    const wait = one.mail(text, { said, from })
    if (!wait) return { text: '', busy: true }
    dropAsks(one)
    const taskId = one.state().runId
    const answer = await wait
    const now = one.state()
    if (now.runId !== taskId) return answer
    const have = new Set(now.cards.filter((card) => card.round === now.round).map((card) => key(card.to || '')))
    for (const path of Array.isArray(files) ? files : []) {
      if (typeof path !== 'string' || !path || have.has(key(path)) || !existsSync(path)) continue
      have.add(key(path))
      one.feed({ type: 'output', taskId, name: baseName(path), to: path, kind: 'made' })
    }
    return answer
  }

  // 这个 bot 那段对话正在干活：信箱先不挑它的信
  function botBusy(botId) {
    return sessions.some((one) => one.bot()?.id === botId && one.running())
  }

  // 新建一个 bot：名字和颜色，建一个空白的。「＋」里的现成伙伴 12-10 去掉了，带 preset 也只看名字。
  // 颜色是弹层里选的那个（默认选中用得最少的，12-10）；没带、不是 #RRGGBB 就不传，create 自己挑用得最少的。
  // 空名字不建；建不出来记一行日志，界面不动
  function newBot({ name, color } = {}) {
    if (typeof deps.bots?.create !== 'function') return { ok: false }
    const clean = typeof name === 'string' ? name.trim() : ''
    if (!clean) return { ok: false }
    const fields = /^#[0-9a-fA-F]{6}$/.test(String(color ?? '')) ? { name: clean, color } : { name: clean }
    let bot = null
    try { bot = deps.bots.create(fields) } catch (error) { log('bot-create-failed', { error: error?.message || '' }) }
    if (!bot) return { ok: false }
    log('bot-create', { bot: bot.id })
    // 建了几个（只记次数，不记名字）
    count('feature.botNew')
    const went = showBot(bot.id)
    // 建好、切过去了：隔一小会儿它先开口（只有新建这一次；用户先开口了就不打，./greet.mjs）
    if (went.ok) greeter.later(bot)
    return went
  }

  // 删一个伙伴（12-09 u4 P1-4）：桌伴不能删、正在干活不能删（齿轮里那一行也灰着）。
  // 记号、它的定时任务、同事名单由 deps.bots.remove 收拾（app/task/bots-wire.mjs）；它做过的文件、对话记录都留在磁盘上。
  // 删完切回桌伴（列表第一个），它那段对话从表里拿掉
  function removeBot(id) {
    const one = sessions.find((each) => each.bot()?.id === id)
    if (one?.running() || deps.bots?.removable?.(id) !== true) return { ok: false }
    let ok = false
    try { ok = deps.bots.remove?.(id) === true } catch (error) { log('bot-remove-failed', { error: error?.message || '' }) }
    if (!ok) return { ok: false }
    log('bot-remove', { bot: id })
    deps.bots.asks?.clear?.(id)
    const main = deps.bots.list()[0]
    if (main && one === shown) showBot(main.id)
    if (one && one !== shown) {
      unread.delete(one)
      sessions.splice(sessions.indexOf(one), 1)
    }
    deps.onView?.(view())
    deps.onUnread?.()
    return { ok: true }
  }

  // 左边一排头像要的伙伴列表：每个伙伴的名字、颜色、管什么，和它那段对话现在的状态
  // （在干活 / 后台做完了没回来看 / 后台出错了没回来看——12-09 u3 P1-1，原来出错也算「有新消息」）。
  // say：状态一变它头像旁边冒的那一句——在干活就是它这会儿在干哪一类（思考中、搜索中……），做完了没回来看是「有新消息」，出错了是「没做成」
  function botRows() {
    if (!deps.bots) return null
    const SAY = { unread: 'top.botUnread', error: 'top.botError' }
    const map = statusMap(statusRows())
    return deps.bots.list().map((bot) => {
      const one = sessions.find((each) => each.bot()?.id === bot.id)
      let status = one ? (one.running() ? 'running' : map[one.historyId() || ''] || '') : ''
      if (status === 'unread' && unfinished(one.state())) status = 'error'
      const asking = status === 'running' && one.state().flow.some((each) => each.kind === 'permission')
      const say = asking ? t('perm.wait') : status === 'running' ? kindText(one.state().step) || t(THINKING) : SAY[status] ? t(SAY[status]) : ''
      return { id: bot.id, name: bot.name, color: bot.color, about: bot.about, current: one === shown, status, say }
    })
  }

  // 事件的总口：带 taskId 的（干活那头报的）送到那一条对话；不带的（窗上的）送到看着的那条
  function feed(event) {
    if (!event || typeof event.type !== 'string') return null
    if (event.type === 'new') return fresh()
    if (event.type === 'window') {
      foreground = event.foreground === true
      if (foreground) introduce(shown)
      // 任务窗回到前台：眼前这条的新消息算看过
      if (foreground && unread.delete(shown)) {
        onChange(shown)
        deps.onUnread?.()
      }
    }
    const one = event.taskId ? sessions.find((each) => each.owns(event.taskId)) : shown
    if (!one) return null
    const step = one.feed(event)
    // 换了模型、窗回到前台（设置里可能刚改过）：告诉小岛现在的模型看不看得了图
    if (one === shown && (event.type === 'model' || (event.type === 'window' && event.foreground === true))) deps.onSees?.(sees())
    return step
  }

  // 拖放的总口：正好一个文件夹就装文件夹，否则只留普通文件。
  // fresh：从小岛那边拖来的（新的一件事）——上一条做完了就另开一条；拖进任务窗的接着当前这条对话
  // dragged：真是拖进来的（任务窗、小岛），记一次「拖进来几次文件」；选文件对话框、「最近」不算
  function drop(paths, { fresh = false, dragged = false } = {}) {
    const got = dropFiles(paths, deps.extensions)
    if (!got) return
    if (dragged) count('feature.drop')
    // bot 的那段对话：拖进来的（拖文件夹就拆成里面认得的那几份）一律挂在这段对话上，跟下一句一起发。
    // 不另开、不清空：0.4 那种「从小岛拖来就换新任务」放在 bot 上等于悄悄把对话清掉
    if (shown.bot()) {
      feed({ type: 'drop', files: got.files, skip: got.skip })
      return
    }
    // skip：收不下的那几份和原因，小签上灰着写出来（./drop.mjs）
    if (got.folder) {
      // 只是拖进来不记「最近」：真在这个文件夹里开干了才记（见 onFolderStart）
      feed({ type: 'drop', folder: got.folder, files: got.files, skip: got.skip })
      return
    }
    feed({ type: 'drop', files: got.files, fresh, skip: got.skip })
  }

  // 贴的图：主进程存成文件（存在哪、怎么编号在 ./paste.mjs），加小签；
  // 一次贴几张就存几张、加几张小签。一张都没存上的，输入框上方一行提示（Si702 / Si704）。
  // 图照原样存成文件，不缩小（dsh 发给模型前自己会缩）。
  function pasteImages(list) {
    const root = deps.root?.() || ''
    if (!root) return
    const files = []
    let code = ''
    for (const one of Array.isArray(list) ? list : []) {
      if (!one || typeof one.mime !== 'string' || !one.mime) continue
      const saved = saveImage(pasteDir(root), Buffer.from(one.bytes ?? []), one.mime)
      if (saved.ok) files.push({ path: saved.path, name: saved.name, kind: 'image' })
      else if (!code) code = saved.code || ''
    }
    feed({ type: 'paste', files, code })
  }

  // 贴的长文字：存成 md 文件挂上，不往输入框里塞；小签第二行写字数
  function pasteText(text) {
    const root = deps.root?.() || ''
    if (typeof text !== 'string' || !text || !root) return
    const saved = saveText(pasteDir(root), text)
    feed({ type: 'paste', files: [{ path: saved.path, name: saved.name, kind: 'text', sub: charsText(saved.chars) }] })
  }

  // 改回文字：把存下来的长文字取回输入框、去掉小签。
  // 只认 data\paste 里的 贴的文字-数字.md，别的文件一律不碰。
  function restorePaste(path) {
    const root = deps.root?.() || ''
    if (typeof path !== 'string' || !path || !root) return { ok: false }
    const rel = relative(resolve(dataPaths(root).paste), resolve(path))
    if (!rel || rel.startsWith('..') || isAbsolute(rel) || !isSavedTextName(baseName(path))) return { ok: false }
    try {
      const text = restoreText(path)
      feed({ type: 'remove', path, pasted: true })
      return { ok: true, text }
    } catch (error) {
      log('restore-failed', { error: error?.message || '' })
      return { ok: false }
    }
  }

  // 窗上那排按钮和宠那头的入口：都对着看着的那条对话（「停下」只停这一条）
  function act(action) {
    if (!action || typeof action.type !== 'string') return
    const type = action.type
    if (type === 'send' && typeof action.text === 'string') {
      if (refuse('send')) return
      starter = false
      dropAsks(shown)
      // 人开口了：bot 之间的来回重新数（信箱的轮数上限）
      if (shown.bot()) deps.bots?.userSpoke?.(shown.bot().id)
      // pick：点的是提问卡上第几个选项（跟打字发出去走同一条路，./ask-card.mjs 照它标上点了哪个）
      feed({ type: 'send', text: action.text, runId: newRunId(), pick: action.pick })
    } else if (type === 'steer' && typeof action.text === 'string') {
      if (refuse('steer')) return
      shown.steer(action.text)
    } else if (type === 'retry') {
      if (refuse('retry')) return
      dropAsks(shown)
      feed({ type: 'retry', runId: newRunId() })
    } else if (type === 'continue') {
      if (refuse('continue')) return
      dropAsks(shown)
      feed({ type: 'continue', runId: newRunId() })
    }
    // 换模型：选中的模型管下一轮
    else if (type === 'model') feed({ type: 'model', entry: action.entry, model: action.model, effort: action.effort ?? null })
    else if (type === 'stop' || type === 'accept' || type === 'dismiss' || type === 'new') feed({ type })
    // 换去看另一个 bot（顶栏的切换）；新建一个 bot（切换下拉最下面那一行），建好就切过去
    else if (type === 'bot') showBot(action.id)
    else if (type === 'new-bot') newBot({ name: action.name, color: action.color })
    // 侧栏齿轮里改名字和颜色：只改现在看着的这个伙伴
    else if (type === 'bot-edit' && shown.bot()) {
      try { deps.bots?.update?.(shown.bot().id, { name: action.name, color: action.color }) } catch (error) { log('bot-edit-failed', { error: error?.message || '' }) }
      deps.onView?.(view())
      paintPet()
    }
    // 侧栏齿轮里「删除这个伙伴」：只删现在看着的这个（页面带着 id，对不上不删）
    else if (type === 'bot-delete' && shown.bot() && action.id === shown.bot().id) removeBot(action.id)
    // 右边侧栏：开、关、换页签；预览看完点 ×（preview: ''）回到侧栏
    else if (type === 'side') setSide({ open: action.open, tab: action.tab, preview: action.preview === '' ? '' : undefined })
    // 「要登录」卡：「我来登录」开它的浏览器窗口、人接管；「不用了」卡收掉
    else if (type === 'login-go' && shown.bot() && deps.bots?.asks?.going(shown.bot().id)) deps.takeover?.()
    else if (type === 'login-skip' && shown.bot()) deps.bots?.asks?.dropLogin(shown.bot().id)
    // 抽屉里浏览器那一页的「打开」：单开它的浏览器窗口看；网页卡点开：看卡上那一页
    else if (type === 'browser-open' && shown.bot()) deps.openBrowser?.(typeof action.url === 'string' && action.url ? { url: action.url } : undefined)
    // 例行那一行的开关：只认这个 bot 自己的例行
    else if (type === 'routine-on' && shown.bot()) {
      try { deps.bots?.setRoutine?.(shown.bot().id, String(action.id ?? ''), action.on === true) } catch (error) { log('routine-on-failed', { error: error?.message || '' }) }
      deps.onView?.(view())
    }
    // 定时任务那一行的 ×：删掉这一条（只认这个伙伴自己的）
    else if (type === 'routine-delete' && shown.bot()) {
      try { deps.bots?.removeRoutine?.(shown.bot().id, String(action.id ?? '')) } catch (error) { log('routine-delete-failed', { error: error?.message || '' }) }
      deps.onView?.(view())
    }
    // 「放行过的」那一行点了「收回」（侧栏里已经问过一句）：从这个伙伴的 grants.json 里删掉，以后同类的又弹卡
    else if (type === 'grant-revoke' && shown.bot()) {
      const dir = grantsDir(shown.bot().id)
      if (dir && revokeGrant(dir, String(action.id ?? ''), { log })) log('grant-revoke', { bot: shown.bot().id })
      deps.onView?.(view())
    }
    // 资料页「加一个文件夹」：弹系统的选文件夹框，用户自己选（app/bots/folders.mjs）；选好了 FOLDERS.md 跟着换，伙伴下一句就知道
    else if (type === 'folder-add' && shown.bot()) {
      Promise.resolve(deps.bots?.pickFolder?.(shown.bot().id, {})).then(() => deps.onView?.(view())).catch((error) => log('folder-add-failed', { error: error?.message || '' }))
    }
    // 资料页文件夹右边的 ×：收回，它以后看不到
    else if (type === 'folder-remove' && shown.bot()) {
      try { deps.bots?.removeFolder?.(shown.bot().id, String(action.path ?? '')) } catch (error) { log('folder-remove-failed', { error: error?.message || '' }) }
      deps.onView?.(view())
    }
    // 资料里点一个文件：在侧栏那个位置预览它（没有侧栏预览的壳就单开预览窗）。路径只认侧栏上列出来的（含新闻伙伴那组「以前的新闻」）
    else if (type === 'side-file') {
      const now = sideNow()
      const path = typeof action.path === 'string' ? action.path : ''
      if (!now || ![...(now.made || []), ...(now.given || []), ...(now.old || [])].some((one) => one.path === path)) return
      if (deps.sidePreview) setSide({ preview: path })
      else deps.openPreview?.(path)
    }
    else if (type === 'remove') feed({ type: 'remove', path: action.path })
    else if (type === 'install-skill') shown.install(action.id)
    else if (type === 'install-drop') shown.decline(action.id)
    // 权限卡上的钮：允许一次 / 以后这类都允许（'always'，会话那头记一条放行）/ 拒绝
    else if (type === 'permission') {
      const id = typeof action.id === 'string' ? action.id : ''
      const decision = typeof action.decision === 'string' ? action.decision : ''
      if (!id || !decision) return
      // 卡在眼前这条对话上；不在就找别的对话（后台跑的那条）
      const one = sessions.find((each) => each.hasPermission(id)) || shown
      void Promise.resolve(one.answerPermission(id, decision)).catch((error) => log('permission-failed', { error: error?.message || '' }))
    }
    else if (type === 'settings') deps.openSettings?.('models')
    // 通行证退出了的横幅上「重新登录」：开设置的通行证页
    else if (type === 'pass') deps.openSettings?.('user')
    else if (type === 'add') Promise.resolve(deps.pickFiles?.()).catch((error) => log('pick-failed', { error: error?.message || '' }))
    else if (type === 'recent' && recent.includes(action.dir)) drop([action.dir])
    else if (type === 'open-recent' || type === 'all-tasks') {
      const now = view()
      const listed = type === 'all-tasks' ? now.top.recent.allTasks : ''
      const path = listed && listed === action.dir ? listed : knownPath(action.dir)
      const isTask = now.top.recent.tasks.some((one) => one.dir === path)
      if (path && (type === 'all-tasks' ? path === listed : isTask)) deps.openPath?.(path, false)
    } else if (type === 'open' || type === 'reveal') {
      const path = knownPath(action.path)
      if (path) deps.openPath?.(path, type === 'reveal')
    }
    // 预览这次对话：打开预览窗，选中最新的一份成品（没有成品就看第一份材料）
    else if (type === 'preview-folder') {
      const path = knownPath(action.path)
      if (path) deps.openPreviewFolder?.(path)
    }
    // 另存为：系统另存为对话框，拷一份到用户选的地方
    else if (type === 'save-as') {
      const path = knownPath(action.path)
      if (path) void deps.saveAs?.(path)
    }
    // 预览：预览这份文件（预览窗还没做好，主进程那边先退回成用系统程序打开）
    else if (type === 'preview') {
      const path = knownPath(action.path)
      // 成品卡点开：伙伴的对话在侧栏那个位置看（12-08 定稿 ⑪，不另开窗）；0.4 那种任务单开预览窗
      if (path && shown.bot() && deps.sidePreview) setSide({ open: true, preview: path })
      else if (path) deps.openPreview?.(path)
    }
  }

  // 气泡里灰着的那块（拷贝被清掉了，比如从历史里打开的旧对话）：原件在哪。
  // 只认当前视图气泡上的小块，别的路径一概不答；在不在由主进程异步查（shell.mjs）
  function originOf(path) {
    if (typeof path !== 'string' || !path) return ''
    const onChip = view().blocks.some((one) => (one.kind === 'user' || one.kind === 'steer') && (one.files || []).some((f) => f.path === path))
    if (!onChip) return ''
    const hit = shown.copied().find((one) => key(one.to) === key(path))
    return hit ? hit.from : ''
  }

  // 打开 / 显示只认当前视图里出现过的路径
  function knownPath(path) {
    if (typeof path !== 'string' || !path) return ''
    const now = view()
    if (now.top.path.open === path || now.top.recent.allTasks === path) return path
    if (now.top.recent.tasks.some((one) => one.dir === path)) return path
    return now.bottom.cards.some((card) => card.path === path) ? path : ''
  }

  // 宠那头点开了任务窗：fresh 开新任务，recent 装那个文件夹，paths 当拖放，
  // taskId 切到那一轮所在的那条对话（小岛说「做完了！」「需要关注！」「出错了！」说的是它，不一定是眼前这条）
  function opened(detail) {
    if (!detail || typeof detail !== 'object') return
    if (typeof detail.taskId === 'string' && detail.taskId) {
      const one = sessions.find((each) => each.owns(detail.taskId))
      if (one) switchTo(one)
    // 小岛右键「新任务」：0.4 那种开一条新的；bot 只是把窗打开，不清对话（清空只走顶栏那个钮）
    } else if (detail.fresh === true) { if (!shown.bot()) fresh() }
    else if (typeof detail.recent === 'string' && recent.includes(detail.recent)) drop([detail.recent])
    else if (Array.isArray(detail.paths)) drop([...detail.paths, ...savedImages(detail.images)], { fresh: true, dragged: true })
  }

  // 从小岛拖来的没路径的图：先存成「贴的图-N」，再跟别的文件一起当拖放
  function savedImages(list) {
    const root = deps.root?.() || ''
    if (!root || !Array.isArray(list)) return []
    const paths = []
    for (const one of list) {
      if (!one || typeof one.mime !== 'string') continue
      const saved = saveImage(pasteDir(root), Buffer.from(one.bytes ?? []), one.mime)
      if (saved.ok) paths.push(saved.path)
    }
    return paths
  }

  // 关桌伴：每条对话正在跑的那一轮都收手；新建的伙伴还没开口的不开了
  function quit() {
    greeter.stop()
    unwatchGrants()
    for (const one of sessions) one.quit()
  }

  // 打开一条历史对话：干活中也能开，正看着的那条在跑就留在后台接着跑。
  // 还在表里的（在后台跑着、或跑完还没回来看）直接切过去，进度、产出、报错都在；
  // 别的从对话记录里拼回来：工作区还在就接着聊，不在了只读，再说一句提醒重开。
  function openHistory(id) {
    const key = String(id ?? '')
    if (key && shown.historyId() === key) return { ok: true }
    const known = key ? sessions.find((one) => one.historyId() === key) : null
    if (known) {
      switchTo(known)
      return { ok: true }
    }
    let record = null
    try {
      record = deps.history ? deps.history.get(key) : null
    } catch (error) {
      log('history-failed', { action: 'get', error: error?.message || '' })
    }
    if (!record) return { ok: false, message: t('St802') }
    const next = createSession({ deps, log, newRunId, onChange, onSettled, onFolderStart })
    next.restore(record)
    switchTo(next)
    return { ok: true }
  }

  // 正在跑的任务在用哪些模型（'条目/模型'）：设置里删模型前要知道有没有人在用
  function inUse() {
    const out = []
    for (const one of sessions) {
      if (!one.running()) continue
      const model = one.state().model
      if (model && model.entry && model.model) out.push(`${model.entry}/${model.model}`)
    }
    return out
  }

  // 中断正在跑的会话：choices 是 '条目/模型' 的名单，不给就全停
  // 停了以后走现有的停下后状态（用户点「继续」接着做）；
  // note 记成 'settings'：界面上说的是「改了模型设置」，不是用户点的停下
  function interrupt(choices) {
    const wanted = Array.isArray(choices) && choices.length > 0 ? new Set(choices) : null
    let count = 0
    for (const one of sessions) {
      if (!one.running()) continue
      const model = one.state().model
      const id = model && model.entry && model.model ? `${model.entry}/${model.model}` : ''
      if (wanted && !wanted.has(id)) continue
      one.stop('settings')
      count += 1
    }
    return count
  }

  return {
    view, feed, act, drop, opened, quit, openHistory, pasteImages, pasteText, restorePaste, recent: () => recent.slice(),
    // 换去看另一个 bot；现在看着的是哪个 bot（0.4 那种任务是空串）
    showBot,
    // 信箱往某个 bot 的会话里送信；这个 bot 在不在干活；信箱报上来的动静
    deliverTo,
    botBusy,
    noteMail,
    // 这个 bot 的浏览器页面列表来了：记在它那段对话的这一轮上
    notePages,
    // 「下一步」「要登录」变了：重画；人登好了点「交还」
    redraw: () => deps.onView?.(view()),
    loginBack,
    folderBack,
    currentBot: () => shown.bot()?.id || '',
    // 起来时告诉小岛现在是哪个 bot 的颜色（小岛在任务窗之后才起来，壳等一拍再调）
    paintPet,
    // 正在跑的任务在用哪些模型 / 中断它们（设置那边改模型、删模型时用）
    inUse,
    interrupt,
    // 任务窗选的模型（没选是 null）：主进程 task:models 拿去算当前显示哪个
    model: () => shown.state().model ?? null,
    // 现在干活的模型自己看不看得了图：小岛平时那几句里要不要加「拖个图片试试？」
    sees,
    // 现在看着的这个任务的工作区：点气泡里的小块时用它核路径（只放工作区里的文件）
    workspace: () => shown.workspace(),
    originOf,
    // 有没有对话在干活（看着的、后台的都算）：小岛的新闻红点等手头的活干完再亮
    busy: () => sessions.some((one) => one.running()),
    // 一条对话现在的状态：'running' 在跑、'unread' 在后台跑完了还没回来看、'' 没有
    statusOf,
    // 一个 bot 那段对话是不是「后台做完了还没回来看」（小岛的新闻红点照它）
    botUnread,
  }
}
