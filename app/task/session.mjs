// 任务窗里的一条对话：自己的状态、任务文件夹、对话记录、正在跑的那一轮。好几条可以同时在跑，每条自己一个 dsh 进程、自己一个任务文件夹；任务窗只显示其中一条（./run.mjs 管看哪条）。
// 一轮的七个步骤、收尾、插话都在这里。外部能力全从 deps 传进来（见 ./run.mjs 开头），不 import electron。

import { existsSync, mkdirSync } from 'node:fs'
import { basename, dirname, isAbsolute, relative, resolve } from 'node:path'
import { createTask, reduceTask } from './state.mjs'
import { fileHasImage } from './unseen.mjs'
import { pendingFiles, savePending, withPending } from './pending.mjs'
import { retryWait } from './wait.mjs'
import { restoreBotTask, restoreState, restoreTask } from './history-open.mjs'
import { baseName } from './paths.mjs'
import { noteUsage, noteRound } from '../usage/index.mjs'
import { count, errorKind, featureOfFile } from '../usage/counts.mjs'
import { RECEIVED_NAME, isDeskWorkspace } from '../workspace/index.mjs'
import { createInstallFlow } from './install-flow.mjs'
import { codeFor, errorCodeLine, httpOf, reasonForError } from './codes.mjs'
import { chipsOfFiles, chipsOfRound, carriedRound, clearFailed, copiesOf, copiesOfPaths, fileHints, freshFiles, isFailed, knownList, markFailed, markReceivedFiles, removeDeleted, retryFiles, steerFiles } from './attach.mjs'
import { skippedBoth } from './skipped.mjs'
import { keepVersion, outputCards, partialCards, rootFiles, withPartial } from './outputs.mjs'
import { lockedNote, snapshotVersions } from './versions.mjs'
import { appPaths, appRoot } from '../paths.mjs'
import { t } from '../copy/copy.mjs'
import { createFlusher } from './flush.mjs'
import { createFlowRecord } from './flow-record.mjs'
import { createAskFlow } from './ask-flow.mjs'
import { enqueueSteer, flushQueued, lateQueued } from './steer-queue.mjs'
import { memoryStamp, rememberedSince } from './round-notes.mjs'
import { botDir, botWorkDir } from '../bots/index.mjs'
import { createMuteGuard, createQuietGuard, dropQuietReplies } from './quiet-reply.mjs'
import { createWebPages } from './web-pages.mjs'
import { grantScope, guardTell, noteAnswer, touchesRecords, useGrant, writeTarget } from './grants.mjs'
import { workLine } from './status-kind.mjs'
import { recoverPrompt } from './broken.mjs'
import { pendingPerm } from './perm-record.mjs'
import { keyChecked } from './key-probe.mjs'
import { noteWrote } from '../bots/made-outside.mjs'
import { addFolder } from '../bots/folders.mjs'

const beat = () => new Promise((done) => setImmediate(done))
const LOCKED = /^(EBUSY|EPERM|EACCES)$/
// 这一句太长、图模型看不了：不当报错，开新会话悄悄重来一次（12-15 审，照 dsh / OpenClaw 交给模型）
const RECOVER = new Set(['tooLong', 'badImage'])

// ctx：deps（同 ./run.mjs）、log、newRunId（新一轮的编号）、onChange（这条对话的状态变了：任务窗看着它就重画，小岛那头数一下还有几个在跑）、
// onSettled（这一轮收场了、后面没接着的一轮：对话表看它在不在眼前，不在就收拾临时文件）
// onFolderStart：在一个文件夹里真开干了（不是只拖进来）——右键「最近」只记这种
// bot（0.5 起）：{ id, name }。带了就是这个 bot 的那一段对话：工作区是它的文件夹（不另建任务文件夹），对话记录记在它文件夹里，收下、收拾临时文件都不清它的文件夹；不带就是 0.4 那种一个任务一个文件夹。
export function createSession({ deps = {}, log = () => {}, newRunId, onChange = () => {}, onSettled = () => {}, onFolderStart = () => {}, bot = null } = {}) {
  // 一句话装能力：方案 → 确认卡 → 用户点了才下载。这摊事在 install-flow.mjs 里。
  const installFlow = createInstallFlow({
    deps,
    workspace: () => task?.workspace || '',
    skillDir,
    log,
    feed,
  })
  let state = bot ? withPending(createTask(), botDir(deps.root?.() || appRoot(), bot.id)) : createTask() // bot：上次挂着没发的小签挂回去
  // bot 的那段对话：快压缩时悄悄提醒它存记忆（./flush.mjs）
  const flusher = bot ? createFlusher({ log }) : null
  // 这个 bot 的内置浏览器：这一轮页面列表变过就是用过浏览器，做完挂一张网页卡（./web-pages.mjs）
  const web = createWebPages()
  let task = null // 这个任务记着的工作区、文件副本、sessionId
  let current = null // 正在准备或在跑的这一轮
  let historyId = null // 这个任务记在哪条对话上
  const said = createFlowRecord(note) // 这一轮屏上的话、插的话、要留着的灰字按先后记进对话记录
  const askFlow = createAskFlow({ bot, deps, feed, note, state: () => state, historyId: () => historyId }) // 提问卡：收场前挂上、记进对话记录
  let ghost = false // 打开的历史工作区不在了：只看，再说一句就提醒重开
  let lastRun = null
  let steers = 0 // 插话的编号
  const perms = new Map() // 权限申请：编号 → 那一轮（用户点了回给 dsh）
  let steerTurn = Promise.resolve() // 插话一句一句按顺序送：前一句还在等文件备好，后一句排在它后面
  let queuedFiles = [] // 排队的插话带的那几份文件：下一轮跟着那句话一起给模型
  // 同一条对话里一轮接一轮：上一轮的 python 没退完，下一轮不碰工作区。别的对话不排在这里
  let chain = Promise.resolve()

  // 现在干活的模型自己看不看得了图（shell.mjs 的 visionOf，只看它自己的看图标记）
  const sees = () => (deps.visionOf ? deps.visionOf(state.model ?? null) === true : false)
  // 这一轮带的文件里夹着图的那几份（Word / PPT / 有字的 PDF 里夹着图）：只读文字
  const imagesIn = (start) => (start?.files || []).filter(Boolean).filter((path) => fileHasImage(path))

  // 停下来的报错：日志里另写一行码 + 细节（哪一步、退出码、报错原文前几百字，不写密钥）
  function feed(event) {
    // 拖进来的：用户又拖了一次上次没拷进来的那份（被别的程序占着），重新试
    if (event?.type === 'drop') clearFailed(task, event.files || [])
    if (event?.type === 'error') {
      const stop = errorCodeLine(event)
      if (stop) log(stop.event, { ...stop, taskId: event.taskId })
      if (current && event.taskId === current.runId && event.reason) current.errorReason = event.reason
    }
    if (event?.type === 'end') { noteResult(event); noteRoundResult(event) }
    if (event?.type === 'end' && mailWaiters.size) setImmediate(() => answerMail(event.taskId, event))
    if (event?.type === 'end') askFlow.end(event) // 模型这一轮叫了 ask_user：收场前把提问卡挂上（./ask-flow.mjs）
    const step = reduceTask(state, event)
    const changed = step.state !== state
    if (bot && step.state.files !== state.files) savePending(botHome(), step.state) // 挂着没发的小签存盘，重启还在
    state = step.state
    // 这一轮收场了：用过浏览器、或者模型叫了 show_page，就挂一张网页卡
    if (event?.type === 'end') noteWebCard(event)
    // 换成新任务（空状态）了：之前那条对话不再是「当前」，下拉里不再高亮
    if (state.phase === 'empty' && state.round === 0) historyId = null
    if (event.type === 'step') log('step', { step: event.step, taskId: event.taskId })
    if (step.pet) toPet(step.pet, step.notify, step.petText, step.quiet)
    if (changed) onChange(self)
    if (step.start) void begin(step.start)
    if (step.cancel) stop()
    if (step.settle) settle()
    recordHistory(event)
    return step
  }

  // 这一轮收场：用过浏览器、或者模型叫了 show_page（它叫的优先），就在这一轮后面挂一张网页卡（不进对话记录）
  function noteWebCard(event) {
    if (!bot || event.taskId !== state.runId) return
    const card = web.card(state.round, deps.bots?.asks?.takePage?.(bot.id) || null)
    if (card) feed({ type: 'web-card', taskId: event.taskId, round: state.round, card })
  }

  // 记对话：记不上写日志，绝不挡干活
  function note(action, ...args) {
    if (!historyId || !deps.history) return
    if (current?.abandoned && action === 'addNote' && args[0]?.stop) return // 桌伴退出：这一轮是被关掉的，不是用户停的（那行「你让我停下了」不记，重开走「被打断」那条）
    try {
      deps.history[action]?.(historyId, ...args)
    } catch (error) {
      log('history-failed', { action, error: error?.message || '' })
    }
  }

  // 接着聊要用的东西记进 resume：工作区、地点、挂着的文件、文件副本。
  // 每轮备完文件、插话拷进文件后都重写一次（预览窗靠 copied 找回收下以后的材料，只记第一轮会漏）
  let resumeStart = null
  function saveResume(start, task) {
    if (!historyId || !deps.history) return
    resumeStart = start
    try {
      const kind = start.place.kind
      deps.history.setResume(historyId, {
        place: { kind, dir: kind === 'files' ? task.workspace : String(start.place.dir || '') },
        // 挂着的文件里，上次没拷进来的那几份不算（重启以后别把它们自动附进下一句不相干的话里）
        files: Array.isArray(start.files) ? start.files.filter((path) => typeof path === 'string' && !isFailed(task, path)) : [],
        workspace: task.workspace,
        copied: (task.prepared.copied || []).map((one) => ({ from: one.from, to: one.to, stamp: one.stamp || '' })),
      })
    } catch (error) {
      log('history-failed', { action: 'setResume', error: error?.message || '' })
    }
  }

  // 新任务开工：开一条新对话。文件夹任务的记那个文件夹，其余记任务文件夹。
  // 任务名先用第一句话的前 16 个字，dsh 起好名字再换上（runTask 报的 title）
  function beginHistory(start, task, chips) {
    historyId = null
    said.reset()
    ghost = false
    if (!deps.history) return
    try {
      const folder = bot ? botHome() : start.place.kind === 'folder' ? start.place.dir : task.workspace
      historyId = deps.history.start({
        // 记录存在这个任务自己的文件夹里（.sidemate\conversation.json）；bot 的记在它的文件夹根上（不在「资料」里），
        // 标题就是它的名字。第一句是别的 bot 的来信：记界面上那句（「来自 某某 的信」+ 正文），不记带信头的原文；不进气泡的那句（hidden）不记
        workspace: bot ? botHome() : task.workspace,
        prompt: start.hidden ? '' : start.mail ? start.said || start.prompt : start.prompt,
        ...(bot ? { title: bot.name } : {}),
        folder,
        folderName: bot ? bot.name : baseName(folder),
        kind: bot ? 'bot' : 'task',
        model: start.model ?? null, open: { at: Date.now(), runId: String(start.runId || '') }, // 这一轮开工了：记录里留个记号，收场了清掉（记号还在 = 程序被关在这一轮里）
        files: chips || [], ...(start.from ? { from: start.from } : {}), ...(start.routine ? { routine: true } : {}),
      })
      saveResume(start, task)
    } catch (error) {
      historyId = null
      log('history-failed', { action: 'start', error: error?.message || '' })
    }
  }

  // 这一批有拷不进来的（被占着、原件没了）：给模型那头带上的话（没有就空串），由模型自己跟用户说（12-15 起对话里不画那行灰字）
  function noteSkipped(list, round, folder) {
    const skip = skippedBoth(list, { folder })
    if (skip.line) log('skipped', { taskId: round.runId, count: list.length })
    return skip.hint
  }

  // 干活时顺手记对话：屏上的话按先后记（./flow-record.mjs，收场时全记上），出一张卡记一份交付的文件
  function recordHistory(event) {
    const end = event.type === 'end' && event.taskId === state.runId
    if (historyId && deps.history && (end || state.phase === 'working')) said.flush(state, end, current?.abandoned) // 收场了就把「开工」的记号清掉（桌伴正在退出时不清：那一轮是被关掉的）
    askFlow.sync() // 提问卡挂上了、答过了：记进对话记录（挂上的等这一轮的话记完再记）
    if (event.type === 'output' && event.taskId === state.runId && event.to) {
      note('addFile', { name: event.name, path: event.to, keep: event.keep || '', kind: event.kind }) // 半成品也记（kind 是 partial）：重开时它还挂在「没做完」那张卡上
    }
  }

  // 宠的五种：
  // work 干活中 · done 做完了（笑眼）· look 要你看一眼（睁大 + 红点）· fail 没干成（平线）· idle 待命
  function toPet(kind, notify, petText, quiet = false) {
    // 权限卡还挂着：心跳、读文件这些 work 别把小岛的「等你确认」盖回「执行中 · N 分」（12-10 老赵：看着它干等了 25 分钟）
    if (kind === 'work' && state.flow.some(pendingPerm)) return
    const taskId = state.runId || lastRun
    const mute = quiet ? { notify: false } : {} // 用户正看着这条对话：只换样子，不弹系统通知
    // 在等重试：带上倒数到头的时刻和错的种类，小岛上照种类说「模型忙 / 模型服务出错 / 模型服务暂不可用，N 秒后重试」（没在等就不带，小岛那头当 0）
    const wait = state.flow.find((one) => one.kind === 'wait')
    const until = wait?.until || 0
    if (kind === 'work') deps.onPet?.({ type: 'progress', taskId, text: petText || workLine(state), ...(until ? { wait: until, waitKind: wait.waitKind || '' } : {}) })
    // 回完了：小岛说「有新消息」（不给打开文件夹，12-11），通知带上是哪个伙伴
    else if (kind === 'done') deps.onPet?.({ type: 'end', status: 'done', taskId, ...(bot?.name ? { who: bot.name } : {}), ...(current?.routine ? { routine: current.routine } : {}), ...mute })
    else if (kind === 'idle') deps.onPet?.({ type: 'end', status: 'cancelled', taskId })
    else if (kind === 'look') deps.onPet?.({ type: 'ask', taskId, message: petText || notify || '', notice: notify || '', ...mute })
    // 有任务在等确认（权限卡）：小岛说「等你确认」
    else if (kind === 'confirm') deps.onPet?.({ type: 'confirm', taskId, message: petText || notify || '', notice: petText || notify || '', ...mute })
    else if (kind === 'fail') deps.onPet?.({ type: 'error', taskId, message: petText || notify || '', ...mute, ...failGo() })
  }

  // 这一轮横幅上的按钮定小岛去哪：通行证退出了去通行证页，配置错（「去设置」）去模型页，别的错（比如干活的程序崩了）不给按钮
  function failGo() {
    const buttons = state.flow.filter((one) => one.kind === 'error' && one.round === state.round).flatMap((one) => one.buttons || [])
    return buttons.some((b) => b.action === 'pass') ? { go: 'pass' } : buttons.some((b) => b.action === 'settings' && b.label === t('desk.goSettings')) ? { go: 'models' } : {}
  }

  // 停下：只停这一条对话。note 说明是谁让停的（设置变化中断：'settings'）
  function stop(note = '') {
    if (!current) return
    current.controller?.abort() // 还在排队等的：别等了
    if (current.handle) { current.handle.cancel(note); return } // dsh 自己发 end cancelled
    // 还在准备文件、或者在等上一轮退完：立刻停，后面每一步都会看到 stopped 悄悄收手
    current.stopped = true
    feed({ type: 'end', status: 'cancelled', taskId: current.runId, ...(note ? { note } : {}) })
    flushQueued(current, feed, newRunId) // 停之前排着队的插话：另起一轮发出去（./steer-queue.mjs）
  }

  // 收下也排队：等这条对话还在收尾的那一轮退完再清场
  function settle() {
    ghost = false // 收下就是新的一段：历史那套只读状态跟着作废
    flusher?.forget() // bot 清空对话：下一句开新的会话，压缩前提醒从头算
    const hold = task
    const prev = chain
    chain = (async () => {
      await prev
      // 新闻的文件夹是产出本身、bot 的文件夹是它的家：都不清，下一段照常接着用
      if (hold?.workspace && !hold.news && !hold.bot) {
        log('settle', { dir: hold.workspace })
        try { deps.clearWorkspace(hold.workspace) } catch (error) { log('clear-failed', { error: error?.message || '' }) }
      }
      if (task === hold) task = null
    })()
  }

  // 收拾临时文件：跟收下时清的一样（拷进来的副本、带标副本这些），任务文件夹根目录里的成品留着。
  // 跟收下不同的是对话还留着：会话、任务名、对话流都不动，回来还能接着聊（副本不在了的，接着说时重新拷）
  function tidy() {
    const hold = task
    if (!hold?.workspace || hold.news || hold.bot) return
    const prev = chain
    chain = (async () => {
      await prev
      log('tidy', { dir: hold.workspace })
      try { deps.clearWorkspace(hold.workspace) } catch (error) { log('clear-failed', { error: error?.message || '' }) }
    })()
  }

  // 这一轮停下来：停工那句 + 错误码（Si），日志里另写一行码 + 细节。
  // extra：code / stop / vars（停工那句用哪条、填什么）、name（文件名）、step / detail（只进日志）
  function fail(round, reason, extra = {}) {
    log('failed', { reason, code: extra.code || '', detail: extra.detail || '', name: extra.name || '', taskId: round.runId })
    const chips = chipsOfFiles(state.files, task)
    if (chips.length) feed({ type: 'chips', taskId: round.runId, files: chips })
    feed({ type: 'error', reason, ...extra, code: extra.code || codeFor(reason, extra.raw), taskId: round.runId })
    feed({ type: 'end', status: 'error', taskId: round.runId })
  }

  // 这一轮的 HTTP 状态码：dsh 给的 failure.status 优先；没有就从报错原文里找（app/task/codes.mjs 的 httpOf）
  const statusOfRound = (round) => Number(round.failure?.status) || httpOf(round.failure?.raw || '')

  // 这一轮怎么收的场记一次（只有次数）：完成 / 出错（分哪一类）/ 拒答 / 中途停止，按线路分。
  // 没走到选模型那步就停了的（没配密钥这种）线路记 unknown；只读的历史对话回的那句（没真跑）不算
  const RESULT_ROUTES = new Set(['sidepass', 'deepseek', 'custom'])
  function noteResult(event) {
    const round = current
    if (!round || event.taskId !== round.runId || round.resulted) return
    if (!round.route && event.status !== 'error') return
    round.resulted = true
    const route = RESULT_ROUTES.has(round.route) ? round.route : 'unknown'
    // dsh 意外退出（interrupted）跟用户点停下一样：中途停止，不算出错
    if (event.status === 'cancelled' || event.status === 'interrupted') count(`result.${route}.stopped`)
    else if (event.status === 'done' && event.note === 'refusal') count(`result.${route}.refused`)
    else if (event.status === 'done') {
      count(`result.${route}.done`)
      // 回话里直接画的统计图、流程图也算「做了几个图」：这一轮说完的话里数（流式的前缀不数）
      const said = state.flow.filter((one) => one.kind === 'reply' && one.round === state.round).map((one) => String(one.text || '')).join('\n')
      const charts = said.match(/```(chart|mermaid)\b/g)
      if (charts) count('feature.chart', charts.length)
    } else {
      count(`result.${route}.error`)
      count(`result.${route}.error.${errorKind(round.errorReason, statusOfRound(round))}`)
    }
  }

  // 这一轮的结果记进用量记录里「每一轮的结果」那一段（诊断要看每个任务的结果、出错类、用时）。
  // token 那边照旧（只有出了用量的轮次才记），这里每一轮都记：出错的、拒答的、停下的也有
  function noteRoundResult(event) {
    const round = current
    if (!round || event.taskId !== round.runId || round.roundRecorded) return
    round.roundRecorded = true
    const outcome = event.status === 'cancelled' || event.status === 'interrupted' ? 'stopped'
      : event.status === 'done' ? (event.note === 'refusal' ? 'refused' : 'done')
      : 'error'
    const status = statusOfRound(round)
    noteRound({
      at: Date.now(),
      task: taskKey(),
      route: round.route || '',
      outcome,
      ...(outcome === 'error' ? { errorKind: errorKind(round.errorReason, status) } : {}),
      ...(status > 0 ? { status } : {}),
      ms: Math.max(0, Date.now() - (round.startedAt || Date.now())),
    })
  }

  // 这一轮出哪些卡（算法在 ./outputs.mjs）：用户给的那份副本不算产出；之前几轮出过卡的又改了才算「文件变动」
  function roundCards(round) {
    return outputCards({
      workspace: task?.workspace || '',
      presented: round.presented,
      artifacts: round.artifacts,
      given: (task?.prepared?.copied || []).map((one) => one.to),
      delivered: state.cards.filter((card) => card.round !== state.round && card.kind !== 'partial').map((card) => card.to),
    })
  }

  // 干活中途插一句：插进这一轮的下一步；插不进去就排队，等这一轮干完再发。
  // 还在准备文件、读文件（dsh 还没起来或者已经退了）时打的话也不丢：直接排队
  async function steerNow(text) {
    const body = typeof text === 'string' ? text.trim() : ''
    if (!body) return
    const round = current
    if (!round || round.stopped) return
    const id = `steer-${Date.now().toString(36)}-${(steers += 1)}`
    // 干活中挂上的文件跟这句一起发：拷进工作区，这句后面列出文件名；气泡里摆成小块
    // （任务文件夹还没建好时先不拷，文件留在小签上，下一轮照新挂上的文件拷进去、告诉模型）
    const before = task?.prepared?.copied?.length || 0
    const extra = steerFiles(deps, task, pendingFiles(state), log)
    const fresh = extra && task?.prepared ? task.prepared.copied.slice(before) : []
    if (fresh.length && resumeStart) saveResume(resumeStart, task)
    const chips = extra?.chips || []
    // 先当「我说的」冒出来，走哪条路的那行灰字随后补上
    feed({ type: 'steer', id, text: body, files: chips, taskId: round.runId })
    // 跟这句一起挂上的有没收下的：说一句，插进去的那句后面也带上（不进气泡）
    const hint = noteSkipped(extra?.skipped, round, false)
    const noted = Boolean(historyId && deps.history)
    if (noted) said.steer(id, state) // 插的话进对话历史，记之前先把前面那个气泡记上（它在把半句说完就等它说完）：重开时先后跟屏上一样
    // 一句一句按顺序插：后一句排在前一句后面
    const turn = steerTurn.then(() => deliverSteer(round, id, body, extra?.files || [], fresh, noted, hint))
    steerTurn = turn.catch(() => {})
    await turn
  }

  // 插话带的文件：已经拷进工作区了，插进去的那句后面带上这几份的链接。hint：没收下的那几份（桌伴提示，只给模型）
  async function deliverSteer(round, id, body, files, fresh, noted, hint = '') {
    // 这一轮开头还在备文件：等它备完再插
    if (fresh.length) await round.prepared // 这一轮开头还在备文件：等它备完再插
    // 前面有一句排着队：后面的跟着排，不超车（排队的等这一轮干完才发得出去）
    let mode = 'queue'
    if (!round.queued && round.handle && typeof round.handle.steer === 'function') {
      try {
        const result = await round.handle.steer(hint ? `${body}\n${hint}` : body, files)
        if (result?.mode === 'steer') mode = 'steer'
      } catch (error) {
        log('steer-failed', { error: error?.message || '' })
      }
    }
    log('steer', { mode })
    feed({ type: 'steer-status', id, status: mode, taskId: round.runId })
    if (mode !== 'steer') {
      enqueueSteer(round, body, hint, noted)
      queuedFiles = [...queuedFiles, ...files]
      lateQueued(round, current, feed, newRunId) // 这一轮已经收过场了（停下后插话那头回得晚）：照样发出去，不静悄悄丢
    }
  }

  // 收尾：模型交稿的出「文件生成」卡，没交稿但任务文件夹根目录有文件动了出「文件变动」卡 → 存着的出错 → 结束。
  // 每个让出点之后、每次喂之前都看一眼 stopped：停了就悄悄收手，不再出卡。note：这一轮怎么收的场（'refusal' 是内容安全审核拦下了，任务窗说一句、不给重试）
  async function collect(round, status, note = '') {
    if (round.stopped) return
    const taskId = round.runId
    for (const one of roundCards(round)) {
      if (round.stopped) return
      // 做出了几个 Word / 表格 / PPT / 图（只看扩展名、只记个数）：只数模型真交了稿的（presented），
      // 这一轮动过、模型没交稿的文件不算交稿
      if (one.presented) {
        const feature = featureOfFile(one.path)
        if (feature) count(`feature.${feature}`)
      }
      // keep：这一版拷一份，以后同名的被覆盖了，这张卡还拿得到这一版（./outputs.mjs 的 keepVersion）
      feed({ type: 'output', taskId, name: one.name, to: one.path, kind: one.kind, pages: one.pages ?? null, keep: keepVersion(task.workspace, state.round, one.path) })
    }
    if (round.stopped) return
    // 收尾再报一次错（Si 码、原文都带上）；这一句太长、图模型看不了的不出横幅，收场后开新会话悄悄重来一次（round.recovering）
    if (round.failure) {
      const { type: _type, at: _at, taskId: _taskId, ...failure } = round.failure
      round.recovering = !round.autoRecover && RECOVER.has(reasonForError(failure))
      if (round.recovering) log('auto-recover', { taskId, reason: reasonForError(failure) })
      feed({ type: 'error', ...failure, taskId, ...(round.recovering ? { recovering: true } : {}) })
    }
    installFlow.offer(round.runId)
    // 这一轮整句是「没什么好说的」：画过的气泡抽掉，对话记录里也别留（兜底）
    if (round.guard?.quiet()) { state = dropQuietReplies(state, state.round); onChange(self) }
    feed({ type: 'end', status, taskId, ...(note ? { note } : {}) })
  }

  // 来信那一轮（start.mail）收场了：把这一轮最后的回答交回信箱（它再送回发信的 bot）
  const mailWaiters = new Map() // runId → resolve
  function waitMail(runId) {
    return new Promise((resolve) => mailWaiters.set(runId, resolve))
  }
  function answerMail(runId, end) {
    const done = mailWaiters.get(runId)
    if (!done) return
    mailWaiters.delete(runId)
    const replies = state.flow.filter((one) => one.kind === 'reply' && one.round === state.round && one.text)
    const text = replies.length ? replies[replies.length - 1].text : ''
    if (end?.status === 'done') done({ text, ...(end.note === 'refusal' ? { stopReason: 'refusal' } : {}) })
    else done({ text, error: t(end?.status === 'cancelled' ? 'bots.wire.stopped' : 'bots.wire.failed') })
  }

  async function begin(start) {
    // utterance：用户要的那句（点「继续」时是用户原来那句，不是发给模型的「接着干」）：用量的任务名看它。
    // 桌伴替伙伴悄悄开的那一轮（hidden）不拿发给模型的那句当名字：给了名字用名字，没给就空着
    const round = { runId: start.runId, autoRecover: start.autoRecover === true, recovering: false, stopped: false, abandoned: false, handle: null, artifacts: [], presented: [], failure: null, utterance: start.hidden === true ? (start.utterance || '') : (start.utterance || start.prompt || ''), queued: '', queuedTail: '', queuedUnnoted: false, controller: new AbortController(), releaseKey: null, roundRecorded: false, startedAt: Date.now(), routine: typeof start.routine === 'string' && start.routine.trim() ? start.routine.trim() : '' }
    // 这一轮开头的文件备好了没（或者这一轮已经收场）：插话带的文件等它
    round.prepared = new Promise((ok) => { round.markPrepared = ok })
    current = round
    // 上一轮剩下的（定时任务那一轮叫的 show_page、ask_user）不带进这一轮
    if (bot) { deps.bots?.asks?.takePage?.(bot.id); askFlow.begin() }
    // 在这条对话里接着说了：上一轮停在小岛上的「做完了 / 问你 / 没干成」算看过了，新一轮的动静能顶掉它
    if (lastRun) deps.onPet?.({ type: 'seen', taskId: lastRun })
    lastRun = start.runId
    log('start', { taskId: start.runId, round: start.round, resume: start.resume === true, place: start.place.kind })
    // 打开的历史工作区不在了：只看。再说一句就提醒重开，一次 dsh 都不起
    if (ghost) {
      feed({ type: 'reply', text: t('St803'), taskId: start.runId })
      feed({ type: 'end', status: 'done', taskId: start.runId })
      round.markPrepared()
      if (current === round) current = null
      return
    }
    if (start.place.kind === 'folder' && start.place.dir) {
      try { onFolderStart(start.place.dir) } catch { /* 记不上最近不耽误干活 */ }
    }
    // 排在这条对话上一轮后面：上一轮还没退完就不碰工作区；
    // 等的时候被停了，醒来悄悄收手，一次 runTask 都不起
    const prev = chain
    const tail = (async () => {
      try {
        await prev
        if (round.stopped) return
        await work(start, round)
      } catch (error) {
        if (round.stopped) return
        // 文件被占着（EBUSY / EPERM）也算这一类（12-15 起不单说「文件被锁定」；干活中写不进去的，dsh 的工具把错回给模型）
        fail(round, 'other', { detail: `${LOCKED.test(String(error?.code || '')) ? `${error.code} ` : ''}${error?.message || ''}` })
      } finally {
        round.markPrepared() // 没备完就收场了（停下、出错）：等着的插话别一直等
        round.releaseKey?.() // 这一轮排队的位子：不管收没收场都放掉
        round.releaseKey = null
        // 这一轮收场了，后面也没接着的一轮（排队的插话会另起一轮）：告诉对话表
        if (current === round) {
          current = null
          onSettled(self)
        }
      }
    })()
    chain = tail.catch(() => {})
  }

  async function work(start, round) {
    // 送信来的那一轮（quiet）：模型可能没什么好说的（HEARTBEAT_OK）。这一轮的话先攒着（./quiet-reply.mjs）；mute：定时任务没要伙伴做的事，回什么都不要
    round.guard = start.mute === true ? createMuteGuard() : start.quiet === true ? createQuietGuard() : null
    // 开工前先算模型：算不通就照它给的码和停工那句说，不拷文件
    const picked = deps.model?.(start.model ?? null)
    if (!picked?.ok) {
      const reason = picked?.reason || 'key'
      const extra = { code: picked?.code || (reason === 'key' ? 'Si101' : ''), stop: picked?.stop, vars: picked?.vars, detail: picked?.message || '' }
      return fail(round, reason, extra)
    }
    round.route = picked.route
    round.choice = picked.entry && picked.modelId ? `${picked.entry}/${picked.modelId}` : '' // 实际用的（跟默认的也算上），设置里删模型要认得出
    round.modelName = picked.vendor || '' // 这一轮用的是哪个模型（给人看的名字）
    flusher?.setLimits(picked.limits)
    // 上次没拷进来的（被别的程序占着）：不跟着这一句不相干的话走；用户再拖一次才重试
    const files = (start.files || []).filter((path) => typeof path === 'string' && path && !isFailed(task, path))
    // 接着同一个会话：手里得真有那个会话；wanted 是要接的那个会话号（接不上时下面退回开新会话）
    const resume = start.resume === true && Boolean(task?.sessionId)
    const wanted = resume ? task.sessionId : ''
    // 这一轮交给模型的文件：工作区里的那些副本（当资源链接发过去）
    let roundFiles = []
    let fresh = []
    let skippedNow = [] // 这一轮拷的时候跳过的（太大、读不了、子文件夹）
    if (!task?.workspace) {
      feed({ type: 'step', step: 'copy', taskId: round.runId })
      await beat()
      if (round.stopped) return
      // 什么都没拖也建任务文件夹：每个任务自己一个。bot 不另建：就在它自己的文件夹里干
      const paths = start.place.kind === 'folder' ? [start.place.dir] : files
      const prepared = bot ? await deps.prepareBot({ botId: bot.id, paths }) : await deps.prepareTask({ paths, prompt: start.prompt })
      if (round.stopped) return
      if (start.place.kind === 'folder') removeDeleted(prepared, files)
      skippedNow = prepared.skipped || []
      task = { workspace: prepared.workspace, prepared, sessionId: undefined, bot: Boolean(bot) }
      markFailed(task, skippedNow, prepared.copied)
      log('workspace', { dir: prepared.workspace })
      // 这一轮带的文件：气泡里出小块，指向工作区里的那份拷贝
      const chips = chipsOfRound(task, start)
      feed({ type: 'chips', taskId: round.runId, files: chips })
      // 用户给的文件：工作区里的那些副本，交给模型（资源链接）
      roundFiles = copiesOf(task, task.prepared.copied)
      beginHistory(start, task, chips) // 新任务开一条对话记录
    } else {
      // 同一个任务里再说一句：记在同一张对话上。任务文件夹不在了（被人删了）就再建出来接着用
      if (!existsSync(task.workspace)) mkdirSync(task.workspace, { recursive: true })
      ghost = false
      note('setModel', start.model ?? null)
      // 收拾临时文件时副本删掉了的（在后台跑完、离开过）：从「拷过的」里去掉，下面照新挂上的重新拷，并把名字告诉模型
      task.prepared = { ...task.prepared, copied: (task.prepared.copied || []).filter((one) => existsSync(one.to)) }
      const before = task.prepared.copied.length
      const skipBefore = task.prepared.skipped?.length || 0
      roundFiles = freshFiles(deps, task, files, log)
      fresh = task.prepared.copied.slice(before)
      skippedNow = (task.prepared.skipped || []).slice(skipBefore)
      markFailed(task, skippedNow, fresh)
      // 交给模型的只有这一句带的那几份：整段对话攒下的旧材料不跟着这一句走
      // （重试就是这一句带的那几份；不是接着同一个会话：早先那几份说清还在工作区里，knownList）
      if (start.retry === true) roundFiles = retryFiles(deps, task, start.shown || [], log)
      else roundFiles = carriedRound(task, start, roundFiles)
      // 用户在小签里去掉了哪几份：工作区里那份副本也删掉，别让模型还看得见它
      if (start.place.kind === 'files') removeDeleted(task.prepared, files)
      saveResume(start, task)
      // 这一轮带的文件：气泡里出小块，指向工作区里的那份拷贝
      const chips = chipsOfRound(task, start)
      feed({ type: 'chips', taskId: round.runId, files: chips })
      // 排队的插话已经记过一遍了：别记第二遍。点「继续」记的是按钮上那两个字，不是发给模型的那句；不进气泡的那句（hidden）不记。重试同一句标 retry（重开时不叠成两条气泡）
      if (!start.noted && !start.hidden) note('say', 'me', start.said || start.prompt, chips, start.from || '', { ...(start.retry === true ? { retry: true } : {}), ...(start.routine ? { routine: true } : {}) }) // 记下用户那句 = 这一轮开工了（对话记录里留个记号，./history.mjs 的 say）
      else if (start.hidden) note('openRound', { runId: start.runId }) // 不进气泡的那一轮（点「继续」、招呼）：不记那句话，「开工」的记号照留（被关掉重开认得出）
    }
    // 排队的插话带的那几份文件：跟着那句话一起给模型
    if (start.steered && queuedFiles.length) {
      roundFiles = [...roundFiles, ...queuedFiles]
      queuedFiles = []
    }
    if (start.place.kind === 'files') feed({ type: 'workspace', dir: task.workspace, taskId: round.runId })
    if (round.stopped) return
    // 没收下的那几份：对话里说一句，给模型的话前面也带上（它才不会说「没发过来」、数漏）
    const skippedHint = noteSkipped(skippedNow, round, start.place.kind === 'folder')
    // 给模型的话里还要说的：拖进来的文件夹里子文件夹没带进来、老格式要先转成新格式
    const hints = fileHints({ files: roundFiles, known: knownList(task, start, !resume, roundFiles) })

    // 这一轮的文件里夹着图，而现在的模型看不了图：说一句 St407（图里的内容读不出来，文字照读）
    if (!sees() && imagesIn(start).length) feed({ type: 'note', text: t('St407'), taskId: round.runId })

    feed({ type: 'step', step: 'copy', taskId: round.runId })
    await beat()
    if (round.stopped) return

    let prompt = start.prompt
    round.markPrepared()
    // 给模型的话里点到的文件换成工作区里的相对路径（副本在 received\ 里，模型照那个找得到）
    prompt = markReceivedFiles(prompt, task.prepared.copied, task.workspace)
    // 排队的插话带过的文件那一行：文件干活中就拷进去了，上面不会再提，这里接上
    if (start.tail) prompt = `${prompt}\n${start.tail}`
    if (start.cut) prompt = `${t('deskHint')}${t('retryCut')}\n${prompt}` // 被停下、被关掉以后点「重试」：告诉模型做到一半被打断过
    const lead = [skippedHint, ...hints, lockedNote(task.workspace)].filter(Boolean).join('\n') // lockedNote：资料里被 Word 占着的那几份，告诉模型写不进去不是权限问题（12-16 x12）
    if (lead) prompt = `${lead}\n${prompt}`

    // 重新打开一份新闻接着说：第一句前面悄悄带一行指路的话，模型拿得到工作区里的整页原文。
    // 每份新闻自己一个文件夹、里面只有一份新闻.md，指不错。这一行不进界面、不进历史，只在打开后的第一句带；桌伴自己带的话要标出来，模型别当成用户说的。
    if (task.news && !task.newsNoted) {
      prompt = `${t('deskHint')}${t('newsHint', { file: t('report.file') })}\n${prompt}`
      task.newsNoted = true
    }
    // 现在这个模型看不了图（通行证、DeepSeek 都是）：这个任务第一句前面悄悄说一声，免得它每次先调 office_render / read_image
    // 报错白跑一步。换成能看图的模型以后再说一次能看
    if (deps.visionOf && task.visionNoted !== sees()) {
      if (!sees()) prompt = `${t('deskHint')}${t('noVisionHint')}\n${prompt}`
      else if (task.visionNoted === false) prompt = `${t('deskHint')}${t('visionHint')}\n${prompt}`
      task.visionNoted = sees()
    }

    // 会话废了、另开一段对话：前面约好的规矩不在新会话里了，指模型去读对话记录（伙伴读得到的那份）
    if (start.recover) prompt = recoverPrompt(start.recover, prompt, { workspace: task.workspace, home: bot ? botHome() : '', place: start.place, files: copiesOfPaths(task, start.recoverFiles) })

    // 这一轮用的这把密钥：同一把钥匙同时只能跑几个请求，前面那个没完就排着
    if (deps.keyQueue && picked.entry) {
      try {
        round.releaseKey = await deps.keyQueue.acquire(picked.entry, {
          signal: round.controller.signal,
          onQueued: () => feed({ type: 'note', text: t('St410'), taskId: round.runId }),
        })
      } catch {
        // 排队的时候被停了：这一轮不跑了
        return
      }
      if (round.stopped) {
        round.releaseKey()
        round.releaseKey = null
        return
      }
    }

    // 根目录上现有的文件：停下时比一比，这一轮已经写出来的半成品给一张「没做完」的卡
    round.before = rootFiles(task.workspace)
    // 这一轮开工前把根目录上的成品留一份版本（改过的才留，拷不动就跳过）
    snapshotVersions(task.workspace, { log })
    // bot：记下 USER.md、MEMORY.md 这会儿的样子，收场时看这一轮记没记东西（./round-notes.mjs）
    round.memory = bot ? memoryStamp(botHome()) : null
    round.handle = deps.runTask({
      taskId: round.runId,
      apiKey: picked.apiKey,
      env: picked.env,
      patchTexts: picked.patchTexts,
      model: picked.model,
      vendor: picked.vendor,
      // 外部工具服务：ACP 原生做法，建会话时随参数带给 dsh
      mcpServers: picked.mcpServers,
      // 外部工具服务的钥匙：只在内存里传，用来打码（回复、进度行、报错里不能出现）
      mcpSecrets: picked.mcpSecrets,
      workspace: task.workspace,
      prompt,
      // 用户给的文件：资源链接（看图的模型再带上图片本身）
      files: roundFiles,
      vision: sees(),
      sessionId: resume ? task.sessionId : undefined,
      onEvent: (event) => {
        if (event.type === 'progress') feed({ type: 'progress', text: event.text, tool: round.lastTool, taskId: round.runId })
        // 阶段（在读、在写、在想）：只给小岛换神情用，不换状态、不进对话
        else if (event.type === 'phase') deps.onPet?.({ type: 'phase', phase: event.phase, taskId: round.runId })
        // 模型在哪一步、静了多久：状态行用，不进日志
        else if (event.type === 'pulse') feed({ type: 'pulse', phase: event.phase, quietSince: event.quietSince, taskId: round.runId })
        else if (event.type === 'reply') {
          // quiet 的那一轮：可能没话说。回答还只是 HEARTBEAT_OK 的前缀就先压着，不画气泡、不进对话记录（信和成品卡照常在）
          const text = round.guard ? round.guard.push(event.text) : event.text
          if (round.guard?.quiet()) return
          feed({ type: 'reply', text, taskId: round.runId })
        }
        // 模型忙、服务出错、连接断了：dsh 自己要重试，出一行灰字，底下倒数（算的事在 ./wait.mjs）
        else if (event.type === 'retry') feed({ type: 'wait', ...retryWait(event, Date.now()), taskId: round.runId })
        else if (event.type === 'usage') {
          // 这一轮的用量记进设置里看的那份（带线路和模型，分享统计数据按这个分；带本机任务编号，任务数、轮数分得开）
          noteUsage(round.utterance, { ...event, route: picked.route, model: picked.modelId, task: taskKey() })
          feed({ ...event, taskId: round.runId })
        }
        else if (event.type === 'artifact') round.artifacts.push(event)
        // 上下文用了多少：bot 的那段对话拿去算快不快要压缩了
        else if (event.type === 'context') flusher?.note(event)
        // 模型交稿了：这几份是成品（卡上写「文件生成」）
        else if (event.type === 'present') round.presented.push(...(event.files || []))
        // 工具调用没成功：只记日志。对话里不出那一行，由模型自己决定下一步、自己说。
        // 调了几次技能、几次外部工具（只数次数，不记是哪个）；用了内置浏览器的轮数（一轮只算一次）
        else if (event.type === 'tool-call') {
          const name = String(event.name || '')
          round.lastTool = name // 刚调的那个工具：状态行照它在干什么说话（读文档说「读文件中」，见 ./status-kind.mjs）
          if (name === 'mcp__sidemate__ask_user') feed({ type: 'asked', taskId: round.runId }) // 叫完以后再说的话挂卡时不要（./state.mjs）
          if (name === 'skill') count('feature.skill')
          else if (name.startsWith('mcp__browser__')) {
            if (!round.usedBrowser) { round.usedBrowser = true; count('feature.browser') }
          }
          // 桌伴自带的识别扫描件、读网页（app/abilities/deepseek-tools.mjs）、bot 的信箱和例行（mcp__sidemate__）也走 mcp__ 前缀，不算用户配的外部工具
          else if (name.startsWith('mcp__') && !name.startsWith('mcp__sidemate-tools__') && !name.startsWith('mcp__sidemate__')) count('feature.mcp')
        }
        else if (event.type === 'tool-failed') log('tool-failed', { taskId: round.runId, name: event.name || '', error: event.error || '' })
        else if (event.type === 'wrote') { if (bot) noteWrote(botHome(), task.workspace, event.path) } // 写到资料外面的记一笔，资料列表照样列（app/bots/made-outside.mjs，12-16 ）
        // 外部工具服务的配置 dsh 不认：这一轮没带上它。12-15 起对话里不再说（审：缺了工具模型自己会说），只记日志
        else if (event.type === 'mcp-config-failed') log('mcp-config-failed', { taskId: round.runId, dropped: String(event.dropped || '') })
        // dsh 要权限：动桌伴替伙伴记着的东西直接拒（再插一句告诉模型是桌伴拦的）、放行过的同一类事当允许一次回（./grants.mjs），都不弹卡、对话里一行淡字；别的弹卡
        else if (event.type === 'permission') {
          const id = typeof event.id === 'string' ? event.id : ''
          if (!id) return
          const where = { workspace: task.workspace, root: deps.root?.() || appRoot(), botHome: bot ? botHome() : '' }
          const guarded = Boolean(bot) && touchesRecords(event, where)
          const used = bot && !guarded ? useGrant(botHome(), event, where, { log }) : null
          if (used || guarded) {
            void Promise.resolve().then(() => round.handle?.answerPermission?.(id, guarded ? 'reject' : 'once')).then(() => guarded && round.handle?.steer?.(guardTell(guarded))).catch((error) => log('permission-failed', { error: error?.message || '' }))
            // 放行过的悄悄放行；桌伴拦下的拒了、插一句告诉模型，由模型自己说（12-15 起对话里不出「照你放行过的」「已经拦下了」）
            return
          }
          perms.set(id, round) // 编号里带着 dsh 的会话号：几个会话同时问的时候也知道是哪一条对话的
          const { tool, target, outside, justification, act, files } = event
          feed({ type: 'permission', id, sessionId: typeof event.sessionId === 'string' ? event.sessionId : '', tool, target: writeTarget(event, where, { log }) || target, outside, justification, act, files, grant: bot ? grantScope(event, where) : null, taskId: round.runId })
        }
        // dsh 起好了任务名：换掉先占位的第一句话前 16 个字（新闻的名字是「主题 日期」，不换）
        else if (event.type === 'title') { if (!task.news && !task.bot) note('setTitle', event.text) }
        // dsh 那边模型选项变了（热加载）：模型下拉跟着换
        else if (event.type === 'config-options') deps.modelsChanged?.()
        // 带上这一轮走的哪类线路：自定义线路连不上，横幅给「去设置」
        else if (event.type === 'error') round.failure = { ...event, vendor: picked.vendor, route: picked.route }
      },
    })
    const end = await round.handle.done
    const remembered = rememberedSince(botHome(), round.memory)
    if (remembered.length) feed({ type: 'round-note', remembered, taskId: round.runId })
    round.releaseKey?.() // 这一轮完了：位子放掉，后面排着的接着上
    round.releaseKey = null
    for (const [id, one] of perms) if (one === round) perms.delete(id)
    task.sessionId = round.handle.sessionId ?? task.sessionId
    // 要接的那个会话没了（dsh 换了个新会话，或者压根没接上）：清掉会话号，下一轮退回开新会话，材料重发
    if (wanted && round.handle.sessionId !== wanted && (round.handle.sessionId || /session[^.]{0,40}(not found|unknown|gone|missing|不存在)/i.test(`${round.failure?.detail || ''} ${round.failure?.raw || ''}`))) { log('session-lost', { taskId: round.runId }); task.sessionId = undefined }
    if (task.sessionId) note('setSession', task.sessionId) // 接着聊要接的会话
    round.handle = null // dsh 已结束：这以后点停下走「立刻 cancelled」，不再空喊 cancel
    if (round.stopped || end.status === 'cancelled') {
      for (const one of partialCards(task.workspace, round.before)) feed({ type: 'output', taskId: round.runId, name: one.name, to: one.path, kind: 'partial', keep: keepVersion(task.workspace, state.round, one.path) })
      // note 说清是谁让停的（设置变化中断：'settings'）
      feed({ type: 'end', status: 'cancelled', taskId: round.runId, ...(end.note ? { note: end.note } : {}) })
      return void flushQueued(round, feed, newRunId) // 停下后、旧轮退完前发的那句排着队：另起一轮发出去
    }
    round.failure = await keyChecked(round.failure, picked, deps.probeKey) // DeepSeek 报连不上：钥匙错 + 请求大时 DeepSeek 掐连接不回 401，核一下（./key-probe.mjs）
    await collect(round, end.status, end.note)
    // 这一句太长、图模型看不了：开新会话悄悄重来一次（照 dsh / OpenClaw 交给模型：长的存成文件，图留在资料里让它自己读）
    if (round.recovering && !round.stopped) return void feed({ type: 'retry', runId: newRunId(), auto: true })
    // bot：离压缩不远了，就在同一个会话里悄悄补一轮存记忆（用户看不到）；在插话排队的那句之前，两句不撞
    if (flusher && end.status === 'done' && !round.stopped) {
      await flusher.after({ runTask: deps.runTask, sessionId: task.sessionId, base: { taskId: round.runId, apiKey: picked.apiKey, env: picked.env, patchTexts: picked.patchTexts, model: picked.model, vendor: picked.vendor, mcpServers: picked.mcpServers, mcpSecrets: picked.mcpSecrets, workspace: task.workspace } })
    }
    // 插话排队的：这轮干完了，就把那句发出去（接着同一个会话说）
    if (end.status === 'done') flushQueued(round, feed, newRunId)
  }

  // 本机任务编号（只在本机的用量记录里）：记着对话的用对话编号（重新打开接着聊还是同一个），记不上的这个任务自己编一个
  function taskKey() {
    if (historyId) return String(historyId)
    if (task && !task.statId) task.statId = `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    return task?.statId || ''
  }

  // 技能装到程序数据目录下的 skills\（跟 app/dsh 那套同一个目录）
  function skillDir() {
    const base = deps.root?.() || ''
    return base ? appPaths(base).skills : ''
  }

  // 关桌伴：这条对话正在跑的那一轮收手
  function quit() {
    if (!current) return
    current.stopped = current.abandoned = true // 正在退出：这一轮不算收场（记号留着，重开看得出是被关掉的）
    current.handle?.cancel()
  }

  // 打开一条历史对话：工作区还在就把 task 恢复成那个会话接着聊；
  // 不在了就只读展示，再说一句提醒重开
  // 记录在任务文件夹的 .sidemate\ 里，模型也写得到（被文档注入时）：工作区只认桌伴自己建的（tasks\ 下一层、新闻在 news\ 底下），副本只认这个工作区 received\ 里的
  // 不然接着聊时 dsh 会在别处拿到写权限，去掉小签时 removeDeleted 会删到别处的文件
  // bot 的两块地方：根上是它自己的（规矩、记忆、对话记录），「资料」是干活的地方（app/bots/index.mjs）
  const botHome = () => (bot ? botDir(deps.root?.() || appRoot(), bot.id) : '')
  const botWork = () => (bot ? botWorkDir(deps.root?.() || appRoot(), bot.id) : '')

  function trusted(workspace) {
    const base = deps.root?.() || appRoot()
    if (isDeskWorkspace(workspace, base)) return true
    const rel = relative(resolve(appPaths(base).news), resolve(workspace))
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
  }

  function restore(record) {
    let workspace = record.resume && typeof record.resume.workspace === 'string' ? record.resume.workspace : ''
    const ok = workspace !== '' && trusted(workspace)
    if (workspace && !ok && !bot) log('history-untrusted', { id: record.id })
    // bot：记录是它自己的，工作目录一律是它的 files\，不看记录里记的那个在不在（./history-open.mjs 的 restoreBotTask）
    const back = bot ? restoreBotTask(record, botWork()) : ok && existsSync(workspace) ? restoreTask(record) : null
    resumeStart = null
    if (bot) { mkdirSync(botWork(), { recursive: true }); workspace = back.workspace; if (back.moved) log('bot-session-moved', { bot: bot.id }) }
    if (back) {
      const inbox = resolve(workspace, RECEIVED_NAME).toLowerCase()
      back.prepared.copied = back.prepared.copied.filter((one) => dirname(resolve(one.to)).toLowerCase() === inbox)
    }
    state = withPartial(bot ? withPending(restoreState(record), botHome()) : restoreState(record), record, back?.workspace) // 干到一半被关掉的那一轮：写出来的文件照样挂成品卡（./outputs.mjs）
    ghost = !back
    said.reset()
    task = back
    historyId = back ? record.id : null // 接着聊的话记回同一条
    log('history-open', { id: record.id, live: Boolean(back) })
  }

  // 权限申请：用户点了（允许一次 / 以后这类都允许 / 拒绝），回给 dsh。
  // 以后这类都允许：伙伴目录的 grants.json 里记一条放行，这一次当允许一次回；能长期放行的点了允许一次，记进 grants-once.json（./grants.mjs）
  async function answerPermission(id, decision) {
    const round = perms.get(id)
    if (!round) return { ok: false }
    perms.delete(id)
    const grant = state.flow.find((one) => one.kind === 'permission' && one.permission?.id === id)?.permission?.grant
    if (bot && grant) noteAnswer(botHome(), grant, decision, { log, addFolder: (folder) => { const got = addFolder(botHome(), folder, { root: deps.root?.() || appRoot() }); log('folder-add', { ok: got.ok, why: got.why || '', from: 'permission' }); return got } }) // 读的那种点「始终允许」：文件夹加进任务文件夹（12-16 ）
    feed({ type: 'permission-answered', id, decision, taskId: round.runId })
    if (!round.handle || typeof round.handle.answerPermission !== 'function') return { ok: false }
    try {
      const res = await round.handle.answerPermission(id, decision === 'always' ? 'once' : decision)
      // 小岛回到「干活中」：等确认那阵过去了
      deps.onPet?.({ type: 'progress', taskId: round.runId, text: '' })
      return res
    } catch (error) {
      log('permission-failed', { error: error?.message || '' })
      return { ok: false }
    }
  }

  const self = {
    feed,
    // 别的 bot 来信：不在干活时开一轮，返回这一轮的回答（交回信箱）；在干活就返回 null（信箱自己排队再送）
    mail(text, { said, mailId, from, quiet = false, routine = '', mute = false } = {}) {
      if (state.phase === 'working') return null
      const runId = newRunId()
      const wait = waitMail(runId)
      const step = feed({ type: 'mail', text, said, mailId, from, runId, quiet, routine, ...(mute === true ? { mute: true } : {}) })
      if (!step?.start) { mailWaiters.delete(runId); return null }
      return wait
    },
    stop,
    quit,
    restore,
    tidy,
    steer: (text) => steerNow(text),
    answerPermission: (id, decision) => answerPermission(id, decision),
    hasPermission: (id) => perms.has(id),
    install: (id) => void installFlow.install(id),
    decline: (id) => installFlow.decline(id),
    state: () => state,
    // 这个 bot 的浏览器页面列表来了（宿主那边报的）：这一轮开着哪些页，只在干活的时候记（./web-pages.mjs）
    notePages: (pages) => web.note(pages, state.round, state.phase === 'working'),
    // 正在干活：切走了也在后台接着跑
    running: () => state.phase === 'working',
    usedModel: () => (state.phase === 'working' && current?.choice) || '', // 这一轮实际在用的模型（'条目/模型'）：跟默认的那种 state.model 是空的（12-15 x7a）
    // 这一轮的事件是不是这条对话的
    owns: (taskId) => Boolean(taskId) && state.runId === taskId,
    historyId: () => historyId,
    // 这条是哪个 bot 的那段对话（0.4 那种任务是 null）
    bot: () => bot,
    // 这一轮它给哪个同事发了信（信箱报上来的）：记在这一轮上，回答下面挂「问了谁」
    noteAsked: (name) => { if (state.phase === 'working' && name) feed({ type: 'round-note', asked: [name], taskId: state.runId }) },
    workspace: () => task?.workspace || '',
    // 原件和工作区里那份拷贝的对照：拷贝清掉了的小块靠它找回原件
    copied: () => task?.prepared?.copied || [],
    sees,
    modelName: () => current?.modelName || '', // 这一轮用的是哪个模型：横幅上写清、换默认模型时也用它
  }
  return self
}
