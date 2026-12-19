// 任务窗里一条对话的纯状态层：事件归约、状态机。只算，不碰窗口和文件。
// 字都在 app/copy，页面那份视图在 ./view.mjs，路径名字的小工具在 ./paths.mjs。

import { baseName, key } from './paths.mjs'
import { waitLine } from './wait.mjs'
import { t } from '../copy/copy.mjs'
import { rawText } from '../copy/line.mjs'
import { codeOf, errorText, reasonForError, shownRaw, stopKey, stopText } from './codes.mjs'
import { stepLine } from './step-line.mjs'
import { pendingFiles, sentNames } from './pending.mjs'
import { THINKING, toolStep } from './status-kind.mjs'
import { outputCard } from './output-card.mjs'
import { ASK_KIND, answerAsks, askItem, askOf } from './ask-card.mjs'
import { brokenReason, poisoned } from './broken.mjs'
import { pendingPerm, permAnswer } from './perm-record.mjs'

export { addRecent, fitName, fitPath } from './paths.mjs'
export { materialName, stepLine } from './step-line.mjs'
export { toTaskView } from './view.mjs'

const RETRY = { action: 'retry', label: t('output.retry') }
const SETTINGS = { action: 'settings', label: t('desk.goSettings') }
const STOP = { action: 'stop', label: t('input.stop') }
// 模型忙、超时停在这儿：接着干（同一个会话里往下干；12-15 起不给「切换模型」，点了也不在对话里出「继续」气泡）
const CONTINUE = { action: 'continue', label: t('input.continueLabel') }
// 停下那一行的钮（你让我停下了、设置变了、程序被退出；重开对话时最后一样是停下的那行，./history-open.mjs 补回来）：
// 12-15 审：只给「重试」
export const STOP_BUTTONS = Object.freeze([RETRY])
// 通行证退出了：去设置的通行证页重新登录
const PASS = { action: 'pass', label: t('pass.login') }
// 体验码无效：「设置」，开的是设置的通行证页（换个码）
const PASS_SETTINGS = { action: 'pass', label: t('desk.goSettings') }
// 通行证额度用完、用户受限、DeepSeek 余额不足：只给「重试」（充好、查好了再点）
const RETRY_ONLY = new Set(['passLimit', 'passBlocked', 'balance'])
const SETTLED = new Set(['asking', 'done', 'error', 'stopped', 'paused'])

const entry = (p) => ({ path: p, name: baseName(p) })
const item = (kind, text, round, buttons, extra) => ({ kind, text, ask: false, buttons: buttons || [], round, ...(extra || {}) })
const ageCards = (cards) => cards.map((c) => (c.old ? c : { ...c, old: true }))

function result(state, pet, notify, extra) {
  const more = extra || {}
  return {
    state,
    start: more.start || null,
    cancel: more.cancel === true,
    settle: more.settle === true,
    pet: pet || null,
    notify: notify || '',
    petText: more.petText || '',
    // 用户正看着这条对话（任务窗在前台）：小岛照常换样子，只是不弹系统通知
    quiet: more.quiet === true,
  }
}

const same = (state) => result(state)

// 后台事件只认这条对话正在跑的这一轮；还没开跑（runId 空）也不收。
// 好几条对话同时在跑时，事件按 taskId 送到哪一条由 ./run.mjs 管
const foreign = (state, event) => !state.runId || event.taskId !== state.runId

// 这几种给「去设置」，开的是设置窗的「模型」页
const MODEL_SETTINGS = new Set(['key', 'missing', 'model'])

// 统一的开跑：换状态、清旧按钮和 ask、记 prompt、给 start。选的模型只管这个任务，
// 开工时交给 resolveModel；没选（null）就用清单默认。
// carry 是「接着干」那句：它不是用户的新要求，用户原来那句（prompt）留着别覆盖，点「重来」时还发它。
// said 是气泡上、对话记录里写的那句（不给就是 prompt）：点「继续」发给模型的是一句话，用户看到的是「继续」。
function startRun(state, prompt, runId, round, resume, cards, extra) {
  const more = { ...(extra || {}) }
  const carry = more.carry === true
  delete more.carry
  const retry = more.retry === true
  const said = typeof more.said === 'string' && more.said ? more.said : prompt
  const flow = state.flow.map((one) => ({ ...one, ask: false, buttons: [] }))
  // 这一轮带的文件：重试只带上一轮自己带的那几份（不把以前各轮的重发，用户后来去掉的那几份也不带）；接着同一个会话说的只摆这一句
  // 新带的（发过的模型那边有，session.mjs 也只给新拷进去的）；开新会话的（第一句、会话废了的重来）全部重发，全摆。先摆名字，拷贝到了再补上
  // 用户那句太长、那张图不行那种：旧材料发过去照样错，只带还没发出去的那几份
  const still = new Set(state.files.map((one) => key(one.path)))
  const going = resume
    ? retry ? (state.roundFiles || []).filter((one) => one && still.has(key(one.path))) : pendingFiles(state)
    : poisoned(more.recover) ? pendingFiles(state) : state.files
  const files = going.map((one) => ({ name: one.name, path: '', kind: '' }))
  // 别的 bot 的来信：那一条标上是谁来的（界面上写「来自 某某」，不算用户说的）
  // at：哪天说的（对话流按天分隔用；对话记录里每句也记着）。hidden：桌伴替伙伴开的那一轮（./greet.mjs），这句不进气泡
  if (retry) {
    // 重试不叠新的气泡：上一轮那个用户气泡挪到这一轮，文件换成这一轮带的
    const idx = flow.map((one) => one.kind === 'user' && one.round === state.round).lastIndexOf(true)
    if (idx >= 0) flow[idx] = { ...flow[idx], round, files }
  } else if (!more.hidden && !more.steered) {
    // 排队的那几句已经画成插话气泡了：发成新一轮时不再画一遍用户气泡（不然多一个一样的气泡）
    flow.push(item('user', said, round, [], { files, at: Date.now(), ...(typeof more.from === 'string' && more.from ? { from: more.from } : {}), ...(more.routine ? { routine: true } : {}) }))
  }
  // 发下一句：输入框上方那行提示收起；挂着的都算发出去了（小签上不再摆）
  const sent = state.files.map((one) => (one.sent === true ? one : { ...one, sent: true }))
  const next = { ...state, phase: 'working', runId, prompt: carry ? state.prompt : prompt, round, flow, files: sent, look: false, cards, startedAt: Date.now(), step: '', stepAt: 0, pulse: '', quietSince: 0, notice: null, roundFiles: going, interrupted: false, runs: { ...(state.runs || {}), [runId]: round } } // 「被打断」只用一次：这一轮接着做（或者重做）以后就不再是那一轮了。runs：任务号 → 那一轮的号（产出晚到时照它挂回那一轮）
  // 留着的那句（点「重来」再发的）是不是不进气泡的那种：重来照样不进
  next.hiddenPrompt = carry ? state.hiddenPrompt === true : more.hidden === true
  // utterance：用户要的那句。接着干的那句不算，用用户原来那句（用量的任务名看它）
  const utterance = carry && state.prompt ? state.prompt : prompt
  // files：挂过的全部（工作区副本照这份对，小签上去掉的才删）；shown：这一句气泡里摆哪几份
  const start = { runId, round, prompt, utterance, resume, place: { kind: state.place.kind, dir: state.place.dir }, files: state.files.map((one) => one.path), shown: going.map((one) => one.path), model: state.model ?? null, ...more }
  // 图不行、太长那种悄悄重来：上一轮带的那几份不再当附件发（发了照样错），但要告诉模型是哪几份，
  // 不然它拿对话里以前的图来答（12-15 x8e P1）
  if (retry && poisoned(more.recover)) start.recoverFiles = (state.roundFiles || []).filter((one) => one && one.path).map((one) => one.path)

  return result(next, 'work', '', { start })
}

// 壳自己的那一步：拷文件
const SHELL_STEP = { copy: 'St201' }

// 换得太快会闪：上一句还没站够 1.5 秒就不换
const STEP_HOLD_MS = 1500

// 记下这一句人话。同一句不重复记；换得太快就先压着。
function setStep(state, line, at) {
  if (!line) return state
  if (state.step === line) return state
  const now = Number(at) || Date.now()
  if (state.step && now - state.stepAt < STEP_HOLD_MS) return state
  return { ...state, step: line, stepAt: now }
}

// 挂上一批文件（拖进来的、贴的）：已经挂着的不重复，新的接在后面；没东西可挂返回 null。
// 发过的那份等这一轮完了再拖一次：挪到后面重新挂上，跟下一句一起发（不然小签上看不见、拖了像没反应）；
// 干活中又拖到这一轮刚带着的那份，照旧不重复挂。
// 名字跟发过的撞了的记 sent: false（待发按名字对气泡，不记就当发过了）。
// 干活中挂上的先不发：跟下一句、或者插进去的那句一起发出去（跟开工前拖进来一样）。
function attach(state, list) {
  const taken = new Set((state.phase === 'working' ? state.files : pendingFiles(state)).map((one) => key(one.path)))
  const said = sentNames(state)
  const again = new Set()
  const fresh = []
  for (const one of list) {
    if (!one || !one.path || taken.has(key(one.path))) continue
    taken.add(key(one.path))
    again.add(key(one.path))
    fresh.push(said.has(one.name) ? { ...one, sent: false } : one)
  }
  if (!fresh.length) return null
  const kept = state.files.filter((one) => !again.has(key(one.path)))
  return { ...state, phase: state.phase === 'empty' ? 'ready' : state.phase, files: [...kept, ...fresh] }
}

// 装一次拖进来的东西；没东西可装返回 null。带文件夹就清空重装。
function loadDrop(state, list, folder) {
  if (!folder) return attach(state, list)
  const seen = new Set()
  const files = []
  for (const one of list) {
    if (seen.has(key(one.path))) continue
    seen.add(key(one.path))
    files.push(one)
  }
  return { ...state, place: { kind: 'folder', dir: folder }, files, phase: 'ready' }
}

// 输入框上方那行提示（错误码里的 notice 级：不停工）。同一时刻只留一行，后来的顶掉先前的。
// code 是 Si 码；text 不给就照码表说停下来那句；bare 是不带码的那种
function withNotice(state, one) {
  const code = one.code || ''
  const text = one.text || stopText(one, code)
  return { ...state, notice: { text, code: one.bare ? '' : code, raw: rawText(one.raw) } }
}

// 换成新的空任务：对话流是空的，什么也不说
function freshTask(state) {
  return { ...createTask(), foreground: state.foreground }
}

// 拖进来的：什么都收（12-15 起不再拦类型、大小、子文件夹，也不再在输入框上方说「这几份没收下」）
function onDrop(state, event) {
  return dropIn(state, event)
}

function dropIn(state, event) {
  const folder = typeof event.folder === 'string' && event.folder ? event.folder : ''
  // skip：拖进来就看得出收不下的那几份（类型不认、太大），小签上灰着写原因
  const skip = event.skip && typeof event.skip === 'object' ? event.skip : {}
  const files = (Array.isArray(event.files) ? event.files : []).filter(Boolean)
    .map((p) => (typeof skip[p] === 'string' && skip[p] ? { ...entry(p), skip: skip[p] } : entry(p)))
  // 干活中拖进来的：挂在输入框上，跟下一句或插的那句一起发出去（拖的是文件夹就挂上里面的文件）
  if (state.phase === 'working') {
    const loaded = attach(state, files)
    return loaded ? result(loaded, null) : same(state)
  }
  // 做完了、停在这儿、问一句……这时拖进任务窗的文件：挂在这条对话的输入框上，下一句接着这个会话一起发，不另开新对话。
  // 拖到小岛上的（fresh，新的一件事）、或者拖的是一整个文件夹（换了干活的地方）才换成新任务
  if (SETTLED.has(state.phase)) {
    if (!folder && event.fresh !== true) {
      const loaded = attach(state, files)
      return loaded ? result(loaded, null) : same(state)
    }
    const base = freshTask(state)
    const loaded = loadDrop(base, files, folder)
    if (!loaded) return same(state)
    return result(loaded, 'idle', '', { settle: true })
  }
  const loaded = loadDrop(state, files, folder)
  return loaded ? result(loaded, null) : same(state)
}

// 贴的图、贴的长文字：已经存成了文件，加进当前这个任务。
// 跟拖放不一样的地方：不重开任务——收下以后接着说时贴的，也进下一轮；干活中贴的跟下一句或插的那句一起发。
function onPaste(state, event) {
  const files = (Array.isArray(event.files) ? event.files : [])
    .filter((one) => one && typeof one.path === 'string' && one.path)
    .map((one) => ({
      path: one.path,
      name: typeof one.name === 'string' && one.name ? one.name : baseName(one.path),
      kind: one.kind === 'image' || one.kind === 'text' ? one.kind : '',
      sub: typeof one.sub === 'string' ? one.sub : '',
    }))
  // 没贴上：什么都不说（12-15 起不再提示「图片格式不支持」「粘贴失败」）
  if (!files.length) return same(state)
  const loaded = attach(state, files)
  return loaded ? result(loaded, null) : same(state)
}

function onRemove(state, event) {
  if (!event.path) return same(state)
  const want = key(event.path)
  // 干活中只能去掉还没发出去的（干活中挂上的那几份）；这一轮带着的不动
  if (state.phase === 'working' && !pendingFiles(state).some((one) => key(one.path) === want)) return same(state)
  const files = state.files.filter((one) => key(one.path) !== want)
  if (files.length === state.files.length) return same(state)
  // 干活中、收尾态里去掉小签：任务还停在原地，下一轮（重来、接着说）照当前的小签走。
  // 去掉读不了的那份，再点重来就不带它了。
  if (!(state.phase === 'empty' || state.phase === 'ready')) return result({ ...state, files }, null)
  // 还没开工、小签全去掉了：回到空的；拖进来的文件夹那种还是那个文件夹
  const phase = !files.length && state.place.kind === 'files' ? 'empty' : state.phase
  return result({ ...state, files, phase }, null)
}

// 选的模型只管当前这个任务：记在状态里，下一句开工用；清单的默认不动（默认去设置改）。
// 干活中不收（页面那头也点不开）；选同一个不重复记。
function onModel(state, event) {
  if (state.phase === 'working') return same(state)
  const entry = typeof event.entry === 'string' ? event.entry.trim() : ''
  const model = typeof event.model === 'string' ? event.model.trim() : ''
  if (!entry || !model) return same(state)
  const effort = event.effort == null ? null : typeof event.effort === 'string' ? event.effort : ''
  if (effort === '') return same(state)
  const picked = { entry, model, effort }
  if (state.model && state.model.entry === entry && state.model.model === model && state.model.effort === effort) return same(state)
  return result({ ...state, model: picked }, null)
}

function onSend(state, event) {
  const text = typeof event.text === 'string' ? event.text.trim() : ''
  if (!text || !event.runId || state.phase === 'working') return same(state)
  // 桌伴替伙伴开的那一轮（建好以后打招呼，./greet.mjs）：这句不进气泡、不进对话记录，用量记在 utterance（它的名字）上。
  // 用户自己说的（打字发的、点了提问卡上的选项 pick）：还没答的提问卡算答过了（./ask-card.mjs）
  const hidden = event.hidden === true ? { hidden: true, utterance: typeof event.utterance === 'string' ? event.utterance : '' } : null
  if (!hidden) state = { ...state, flow: answerAsks(state.flow, event.pick, text) }
  if (state.phase === 'empty' || state.phase === 'ready') return startRun(state, text, event.runId, 1, false, state.cards, hidden)
  // 停在这儿、问一句、做完了、点了「停止」：这几种都在同一个会话里接着说（模型记得前面聊过什么）。
  if (state.phase === 'done' || state.phase === 'asking' || state.phase === 'paused' || state.phase === 'stopped') {
    // tail：排队的插话带过的文件那一行，只发给模型，不进气泡
    const extra = { noted: event.noted === true, steered: event.steered === true, tail: typeof event.tail === 'string' ? event.tail : '', ...hidden }
    return startRun(state, text, event.runId, state.round + 1, true, state.cards, extra)
  }
  // 出错以后没点「重试」、直接说下一句：会话没坏就接着原来的会话（前面约好的规矩、暗号、压缩摘要都还在），会话真废了才开新的
  if (state.phase === 'error') {
    const broken = brokenRound(state)
    return startRun(state, text, event.runId, state.round + 1, !broken, ageCards(state.cards), { ...hidden, ...(broken ? { recover: broken } : {}) })
  }
  return startRun(state, text, event.runId, state.round + 1, false, ageCards(state.cards), hidden)
}

// 「＋ 新任务」：干活中那条留在后台接着跑，由 ./run.mjs 另开一条，不走到这里
function onNew(state) {
  if (SETTLED.has(state.phase)) return result(freshTask(state), 'idle', '', { settle: true })
  if (state.phase === 'ready') return result({ ...createTask(), foreground: state.foreground }, null)
  return same(state)
}

// 壳自己的一步（拷文件）：页面上没有过程行，只换掉状态行那句话；小岛照旧是干活中。
// 这一句没带文件（只说了一句话）就没有文件可拷，说「思考中」，不先闪一下「读文件中」
function onStep(state, event) {
  if (foreign(state, event)) return same(state)
  const files = state.flow.some((one) => one.kind === 'user' && one.round === state.round && one.files?.length)
  const line = SHELL_STEP[event.step] ? t(files ? SHELL_STEP[event.step] : THINKING) : ''
  if (!line || state.phase !== 'working') return result(state, state.phase === 'working' ? 'work' : null)
  // 壳自己在干（模型还没开问、或者已经答完）：模型那头的说法和「没动静」都不算了
  const base = state.pulse || state.quietSince ? { ...state, pulse: '', quietSince: 0 } : state
  return result(setStep(base, line, event.at), 'work')
}

// 模型那边在哪一步（等回话、在想、在写回答、调工具）、静了多久：只记这两样，它想的写的不进来。
// 状态行上说哪一种在 ./view.mjs 的 workingOf
const PULSE = new Set(['wait', 'think', 'write', 'tool'])
function onPulse(state, event) {
  if (foreign(state, event) || state.phase !== 'working') return same(state)
  const pulse = PULSE.has(event.phase) ? event.phase : ''
  const quietSince = Number(event.quietSince) || 0
  if (pulse === state.pulse && quietSince === state.quietSince) return same(state)
  let next = state
  // 模型出声了（在想、在写、调工具）：重试起来了，那行等待收掉
  if (!quietSince && pulse && pulse !== 'wait') next = { ...next, flow: dropWait(next.flow) }
  // 请求刚发出去、或者工具都跑完了又在等回话：上一步在干什么不留，只说等待模型响应
  if (pulse === 'wait' && state.pulse !== 'wait') next = { ...next, step: '', stepAt: 0 }
  return result({ ...next, pulse, quietSince }, 'work')
}

// 进收尾态时的宠和通知：前台不打扰
// 宠的五种：work 干活中 · done 做完了（笑眼）· look 要你看一眼 · fail 没干成（平线）· idle 待命
function finish(state, phase, flow, notifyText, petText) {
  const kind = phase === 'done' ? 'done' : phase === 'asking' ? 'look' : 'fail'
  // 任务窗开着、在前台：用户正看着这条对话，小岛照常换个样子，但不弹系统通知（看得见就不用再喊一声）
  if (state.foreground) return result({ ...state, phase, flow, look: true }, kind, '', { petText, quiet: true })
  return result({ ...state, phase, flow, look: true }, kind, notifyText, { petText })
}

// 会话废了的错（这一句太长、那张图不行、工具调用对不上、dsh 说会话没了/坏了/不存在）：那个会话接不下去了，开新的；
// 别的错（网络、密钥、额度、忙、程序重启）跟用户那句无关：会话都还在，下一句接着原来的会话
const brokenRound = (state) => brokenReason((state.flow || []).findLast((one) => one.kind === 'error' && one.round === state.round))

// 这一轮模型动过没有：说过话、调过工具（权限卡、提问卡、技能卡）、交过成品、用过浏览器。
// 动过了：模型知道用户说的是哪件事，接着干就行；一点没动：这一句压根没到模型那儿，得重发用户原来那句
const MOVED = new Set(['reply', 'permission', 'install', ASK_KIND])
function movedRound(state) {
  if (state.cards.some((one) => one.round === state.round)) return true
  if (state.webCards && state.webCards[state.round]) return true
  if (state.pulse && state.pulse !== 'wait') return true
  return state.flow.some((one) => one.round === state.round && MOVED.has(one.kind))
}

// 停工那一行：停工那句（服务商回的人话原话接在后面那截灰字里，截到 80 个字）。
// 记在对话流里；页面不在流里画，画成输入框上方的红色横幅（见 ./view.mjs 的 bannerOf）
// raw 整段留着（会话没了这类判断要看它，./broken.mjs）；more.hideRaw：横幅上不摆原话（./codes.mjs 的 shownRaw：只接 DeepSeek 的）
const errorItem = (state, text, buttons, code, raw, reason = '', more = {}) => item('error', text, state.round, buttons, { code: code || '', raw: rawText(raw), ...(reason ? { reason } : {}), ...more })
// 自动重试都用完、这一轮停下来了：那行等待（「重新连接中（第 5 次，最多 5 次）」）直接收掉，为什么停只在横幅上说一次。
// 12-15 断网实测：原来换成一行「自动重试了 5 次，没有成功」留在流里，跟红色横幅说的是同一件事，两句摆在一起像两个错
const enterError = (state, text, buttons, code, raw, reason = '', more = {}) => finish(state, 'error', [...skipPerms(dropWait(state.flow)), errorItem(state, text, buttons, code, raw, reason, more)], text, text)

// 模型那边一直忙：不算没干成，算「停在这儿」。小岛照「等你回话」的样子。
// 挂死不回也走这里：等够了就停在这儿，做完的都留着。
function enterPaused(state, text, code, raw, reason = '', more = {}) {
  const flow = [...skipPerms(dropWait(state.flow)), errorItem(state, text, [CONTINUE], code, raw, reason, more)]
  if (state.foreground) return result({ ...state, phase: 'paused', flow, look: true }, 'look', '', { petText: text, quiet: true })
  return result({ ...state, phase: 'paused', flow, look: true }, 'look', text, { petText: text })
}

// 权限申请：模型要越过任务文件夹做点什么，来问一声。
// 卡上的按钮（允许一次 / 以后这类都允许 / 拒绝），用户点了才回 dsh。grant：能长期放行的那一条（./grants.mjs），不能就 null
function onPermission(state, event) {
  if (foreign(state, event)) return same(state)
  const id = typeof event.id === 'string' ? event.id : ''
  if (!id) return same(state)
  const one = {
    id,
    action: typeof event.tool === 'string' ? event.tool : '',
    target: typeof event.target === 'string' ? event.target : '',
    outside: event.outside === true,
    justification: typeof event.justification === 'string' ? event.justification : '',
    // 命令要做什么的人话（app/dsh/permission.mjs 的 commandGist）：删除 / 改动 / 运行，哪几个文件
    act: typeof event.act === 'string' ? event.act : '',
    files: Array.isArray(event.files) ? event.files.filter((f) => typeof f === 'string' && f) : [],
    grant: event.grant && typeof event.grant === 'object' ? event.grant : null,
  }
  const card = item('permission', '', state.round, [], { permission: one })
  // 同一张卡又报了一遍才顶掉：只换还没回答的那张。点过的、跳过的留在原处（12-15 x7c：原来连点过的一起删，下一轮一弹卡前面的全没了）
  const flow = state.flow.filter((it) => !(pendingPerm(it) && it.permission.id === id))
  const next = { ...state, flow: [...flow, card] }
  // 任务窗在前台：小岛照样说「等你确认」，只是不弹系统通知（用户正看着这条对话，用不着再喊一声）
  return result(next, 'confirm', '', { petText: t('perm.wait'), quiet: state.foreground })
}

// 用户点了：卡留在原处，记着点了什么（./perm-record.mjs；12-15 起不再收掉，照 Grok Bot 卡都留在聊天里）
function onPermissionAnswered(state, event) {
  const id = typeof event.id === 'string' ? event.id : ''
  if (!id) return same(state)
  const answer = permAnswer(event.decision) || 'once'
  let hit = false
  const flow = state.flow.map((it) => {
    if (it.kind !== 'permission' || it.permission?.id !== id || it.permission.answer) return it
    hit = true
    return { ...it, permission: { ...it.permission, answer } }
  })
  return hit ? result({ ...state, flow }, null) : same(state)
}

// 等待行：模型忙、桌伴自己要重试。同一时刻只留一行。
function onWait(state, event) {
  if (foreign(state, event) || state.phase !== 'working') return same(state)
  const options = { kind: event.kind || '' }
  const text = typeof event.text === 'string' && event.text ? event.text : waitLine(event.seconds, event.retry, event.max, options)
  const flow = state.flow.filter((one) => one.kind !== 'wait')
  // waitKind：错的种类（busy / server / noreply / network），小岛悬停那行照它挑说法
  const extra = { until: event.until || 0, retry: event.retry || 0, max: event.max || 0, waitKind: typeof event.kind === 'string' ? event.kind : '' }
  if (typeof event.head === 'string' && event.head) extra.head = event.head
  if (typeof event.tail === 'string' && event.tail) extra.tail = event.tail
  // 事件里没拆开的三段，就从整句里拆：第一个数是倒数的那几秒
  if (!extra.head) {
    const parts = text.match(/^([\s\S]*?)(\d+)([\s\S]*)$/)
    if (parts) {
      extra.head = parts[1]
      extra.tail = parts[3]
    }
  }
  return result({ ...state, flow: [...flow, item('wait', text, state.round, [STOP], extra)] }, 'work')
}

// 重试起来了或者模型说话了：那行等待就没了
function dropWait(flow) {
  return flow.some((one) => one.kind === 'wait') ? flow.filter((one) => one.kind !== 'wait') : flow
}

// 插话落在它一句话中间（12-10 回归 r5 P2-6）：插话前面那个气泡先把这一句说完，下一句起才另起一个摆在插话后面。
// open 记着从全文（prefix + text）第几个字起找这一句的末尾：插话那一刻说到哪儿；正好停在句末标点上就从那个标点起
// （后面可能还跟着右引号、右括号）。停在换行上（一段说完了）不用等，不标
const SENTENCE_END = /\n|[。！？][。！？"'”’」』）)】》*]*/
const isOpen = (one) => Number.isInteger(one?.open)
function openAtSteer(flow, round) {
  const prev = flow[flow.length - 1]
  if (!prev || prev.kind !== 'reply' || prev.round !== round || !prev.text || /\n\s*$/.test(prev.text) || isOpen(prev)) return flow
  const full = (prev.prefix || '') + prev.text
  const stop = /[。！？][。！？"'”’」』）)】》*]*\s*$/.exec(full)
  return [...flow.slice(0, -1), { ...prev, open: stop ? stop.index : full.length }]
}

// 这一句到全文第几个字为止（不含）：句末标点连着后面的引号、括号、粗体记号，或者换行（换行本身不算这一句的）。
// 还没到句末、或者句末后面还没来下一个字（可能还要跟一个右引号），回 -1
function sentenceEnd(text, from) {
  const hit = SENTENCE_END.exec(text.slice(from))
  if (!hit) return -1
  if (hit[0] === '\n') return from + hit.index
  const end = from + hit.index + hit[0].length
  return end < text.length ? end : -1
}

// 这一步说完了（调工具、这一轮收场、出错、换了一段新的话）：在把半句说完的那个气泡不等句末了，到这儿为止
function sealed(flow) {
  if (!flow.some(isOpen)) return flow
  return flow.map((one) => {
    if (!isOpen(one)) return one
    const { open: _open, ...rest } = one
    return rest
  })
}
const STEP_OVER = new Set(['progress', 'end', 'error'])

// 它说的一段长出来了（模型那头给的是从头累积的全文）：同一个气泡里补全，不重复。
// 中间插进了用户插的话（steer）：插话那一刻没说完的那一句还长在原来那个气泡里（open），下一句起另起一个、摆在插话后面
// （12-10 老赵：原来把整段又说一遍；回归 r4：回应插话的几句不该挤在插话上面；回归 r5 P2-6：原来从句子中间切开）。
// prefix 记着另起的那个气泡前面已经摆出去的字
function onReply(state, text) {
  const flow = dropWait(state.flow)
  const work = state.phase === 'working' ? 'work' : null
  let at = flow.length - 1
  while (at >= 0 && flow[at].kind === 'steer') at -= 1
  const prev = flow[at]
  const head = prev?.prefix || ''
  const full = prev && prev.kind === 'reply' && prev.round === state.round && prev.text ? head + prev.text : ''
  // 不是接着前面那段长的：新的一段，另起一个气泡
  if (!full || !text.startsWith(full)) return result({ ...state, flow: [...sealed(flow), item('reply', text, state.round)] }, work)
  const put = (one) => flow.map((each, i) => (i === at ? one : each))
  if (at === flow.length - 1) return result({ ...state, flow: put({ ...prev, text: text.slice(head.length) }) }, work)
  let cut = full.length
  let next = flow
  if (isOpen(prev)) {
    cut = sentenceEnd(text, prev.open)
    if (cut < 0) return result({ ...state, flow: put({ ...prev, text: text.slice(head.length) }) }, work)
    const { open: _open, ...done } = prev
    next = put({ ...done, text: text.slice(head.length, cut) })
  }
  const rest = text.slice(cut)
  if (!rest.trim()) return next === flow ? same(state) : result({ ...state, flow: next }, work)
  const lead = rest.length - rest.trimStart().length
  return result({ ...state, flow: [...next, item('reply', rest.slice(lead), state.round, [], { prefix: text.slice(0, cut + lead) })] }, work)
}

// 还没点的权限卡：这一轮收场了（做完、停下、出错）就标「没有回答，已跳过」，卡留着
function skipPerms(flow) {
  return flow.some(pendingPerm) ? flow.map((one) => (pendingPerm(one) ? { ...one, permission: { ...one.permission, answer: 'skip' } } : one)) : flow
}

// 说一句就装技能：收尾时在工作区里找到 pending-skills，对话流里出一张确认卡。
// 名字没写用 id，从哪来那句由后台拼好送进来。
function onInstall(state, event) {
  const one = event.install
  if (foreign(state, event) || !one || typeof one.id !== 'string' || !one.id) return same(state)
  const install = {
    id: one.id,
    name: typeof one.name === 'string' && one.name ? one.name : one.id,
    source: typeof one.source === 'string' ? one.source : '',
    ref: typeof one.ref === 'string' ? one.ref : '',
    does: typeof one.does === 'string' ? one.does : '',
    ok: one.ok === true,
    problems: Array.isArray(one.problems) ? one.problems.filter((p) => typeof p === 'string' && p) : [],
    busy: false,
    error: '',
  }
  // 同一个技能又找到一回（比如接着聊又点了一遍）：换新的一张，不量两张
  const flow = state.flow.filter((it) => !(it.kind === 'install' && it.install && it.install.id === install.id))
  const card = item('install', install.name, state.round, [], { install })
  return result({ ...state, flow: [...flow, card] }, state.phase === 'working' ? 'work' : null)
}

// 找到那一张确认卡；没有就 null
const installCard = (state, id) => state.flow.find((it) => it.kind === 'install' && it.install && it.install.id === id) || null

// 装好了 / 不装了：卡收掉，对话流里跟一句它说的气泡
function closeInstall(state, id, text) {
  const card = installCard(state, id)
  if (!card) return same(state)
  return result({ ...state, flow: [...state.flow.filter((it) => it !== card), item('reply', text, card.round)] }, null)
}

// 问句当通知：取最后一段的最后一句，超过 60 个字截断
const ASK_NOTICE_MAX = 60
function askNotice(tail) {
  const lines = String(tail).split(/\n+/).map((one) => one.trim()).filter(Boolean)
  const last = lines.length ? lines[lines.length - 1] : ''
  const chars = [...last]
  return chars.length > ASK_NOTICE_MAX ? chars.slice(0, ASK_NOTICE_MAX - 1).join('') + '…' : last
}

// 最后一句在请用户给信息：模型反问时常用句号结尾（「你把用途说一下，我就把表做出来。」），也算在问你。
// 词表留小：「告诉我 / 发我」本身就是冲着用户说的；「说一下 / 补一下」要带「你 / 请 / 麻烦」才算（「最后说一下…」不算）；
// 「需要调整的话告诉我」「有问题随时告诉我」这种做完以后顺口一句不算
const ASK_USER = /(告诉我|发我|发给我|发过来)/
const ASK_MORE = /(说一下|补一下|补充一下|提供一下)/
const ADDRESS = /(你|您|请|麻烦)/
const OFFER = /(如果|如需|若|的话|要是|随时|有问题|有需要|还有)/
function asksUser(tail) {
  const line = String(tail).split(/\n+/).map((one) => one.replace(/[*_`#>\s]+/g, '')).filter(Boolean).pop() || ''
  const last = line.split(/[。！!？?]/).filter(Boolean).pop() || ''
  if (OFFER.test(last)) return false
  return ASK_USER.test(last) || (ASK_MORE.test(last) && ADDRESS.test(last))
}

function onEnd(state, event) {
  if (foreign(state, event) || state.phase !== 'working') return same(state)
  // 这一轮收场了：还没点的权限卡标「已跳过」
  const done = { ...state, flow: skipPerms(state.flow) }
  // 停下的那一行（你让我停下了 / 程序意外停止 / 改了模型设置）记进对话记录，重开还在原处（lasting；按钮不记）
  if (event.status === 'cancelled') {
    // 设置变化（删模型、改钥匙）把这一轮中断的：不是用户点的停下，说另一句
    const said = event.note === 'settings' ? t('St609') : t('St607')
    return result({ ...done, phase: 'stopped', flow: [...dropWait(done.flow), item('note', said, done.round, [...STOP_BUTTONS], { lasting: true, stop: true })], look: false }, 'idle')
  }
  // dsh 意外退出：这一轮标成「已中断」（不报错），跟用户点停下一样能点「重试」
  if (event.status === 'interrupted') {
    return result({ ...done, phase: 'stopped', flow: [...dropWait(done.flow), item('note', t('St608'), done.round, [...STOP_BUTTONS], { lasting: true, stop: true })], look: false }, 'idle')
  }
  // 没带报错就收场了：没归上类的（Si901）
  if (event.status === 'error') return enterError(done, stopText({ reason: 'other' }), [RETRY], 'Si901')
  if (event.status !== 'done') return same(state)
  // 内容安全审核拦下了（模型拒答，或服务器回 Content Exists Risk）：回答下面说一句，不当出错、不给重试
  if (event.note === 'refusal') return finish(done, 'done', [...dropWait(done.flow), item('note', t('St610'), done.round, [])], '', '')
  // 这一轮摆了提问卡（ask_user，收场前挂上的）：就是在问你。小岛照「等你回话」，通知说卡上那句问题
  const asked = done.flow.findLast((one) => one.kind === ASK_KIND && one.round === done.round && !one.card.answered)
  if (asked) return finish(done, 'asking', done.flow, askNotice(asked.card.question), asked.card.question)
  const hasCard = done.cards.some((c) => c.round === done.round)
  let lastReply = null
  for (const one of done.flow) {
    if (one.kind === 'reply' && one.round === done.round) lastReply = one
  }
  const tail = lastReply ? String(lastReply.text).replace(/\s+$/, '') : ''
  // 交了成品的就算末尾问一句「要不要…？」也是做完了
  if (!hasCard && (tail.endsWith('？') || tail.endsWith('?') || asksUser(tail))) {
    // 结尾是问句、或者在请用户给信息：小岛照「等你回话」的样子；对话里不再加「等你回答」那行字，
    // 系统通知就说模型问的那一句，太长截断
    return finish(done, 'asking', done.flow, askNotice(tail), tail)
  }
  // 做完了：不再收过程行，对话流里就是回答和产出卡
  return finish(done, 'done', dropWait(done.flow), '', '')
}

export function createTask() {
  return {
    phase: 'empty', place: { kind: 'files', dir: '' }, files: [], roundFiles: [],
    flow: [], cards: [], usages: [], round: 0, runId: null, prompt: '', model: null,
    foreground: false, look: false, seq: 0, startedAt: 0, step: '', stepAt: 0, pulse: '', quietSince: 0, notice: null,
    // 每一轮做完挂的网页卡：轮次 → { url, title, domain, note, more }（不进对话记录）
    webCards: {},
  }
}

export function reduceTask(state, event) {
  if (!state || !event || typeof event.type !== 'string') return same(state)
  // 这一步说完了：插话前面在把半句说完的那个气泡到这儿为止（见 onReply）
  if (STEP_OVER.has(event.type) && !foreign(state, event) && state.flow.some(isOpen)) state = { ...state, flow: sealed(state.flow) }
  switch (event.type) {
    case 'drop':
      return onDrop(state, event)
    case 'paste':
      return onPaste(state, event)
    case 'remove':
      return onRemove(state, event)
    case 'model':
      return onModel(state, event)
    case 'send':
      return onSend(state, event)
    // 别的 bot 来信（0.5 起，信箱送来的）：不在干活时开一轮，模型收到整封信（带信头）；
    // 对话流里那一句写成「来自 某某 的信」，不算用户说的。在干活时不收（信箱自己排队，等这轮做完再送）
    case 'mail':
      if (state.phase === 'working' || !event.runId || typeof event.text !== 'string') return same(state)
      return startRun(state, event.text, event.runId, state.round + 1, true, ageCards(state.cards), { said: event.said || event.text, mail: true, mailId: event.mailId || '', from: event.from || '', quiet: event.quiet === true, ...(event.mute === true ? { mute: true } : {}), ...(typeof event.routine === 'string' && event.routine.trim() ? { routine: event.routine.trim() } : {}) })
    // bot 这一轮问了哪些同事、记下了什么（回答下面那行灰字右边的两个小图标）
    case 'round-note': {
      if (foreign(state, event)) return same(state)
      const notes = state.roundNotes || {}
      const now = notes[state.round] || { asked: [], remembered: [] }
      const add = (list, more) => [...new Set([...list, ...(Array.isArray(more) ? more.filter((one) => typeof one === 'string' && one) : [])])]
      const next = { asked: add(now.asked, event.asked), remembered: add(now.remembered, event.remembered) }
      return result({ ...state, roundNotes: { ...notes, [state.round]: next } }, null)
    }
    // 模型这一轮头一回叫 ask_user（./session.mjs 看着工具名喂进来）：记下那一刻对话流排到哪儿，挂卡时用
    case 'asked':
      if (foreign(state, event) || state.askAt?.round === state.round) return same(state)
      return result({ ...state, askAt: { round: state.round, at: state.flow.length } }, null)
    // 模型叫 ask_user 摆的提问卡（./ask-card.mjs、./ask-flow.mjs）：这一轮收场前挂在最后，一轮只一张；前面还没答的算答过了。
    // 叫完以后它又说的话不要（12-11 r10：招呼完又补一句「等你选好，我就……」，两个气泡夹着卡；提示词叫它别说也拦不住）
    case 'ask-card': {
      const card = askOf(event.card)
      if (foreign(state, event) || !card) return same(state)
      const cut = state.askAt?.round === state.round ? state.askAt.at : Infinity
      const kept = state.flow.filter((one, i) => !(i >= cut && one.kind === 'reply' && one.round === state.round))
      return result({ ...state, flow: [...answerAsks(kept), askItem({ ...card, picked: -1, answered: false }, state.round)] }, null)
    }
    // 这一轮做完挂的网页卡：这一轮用过内置浏览器、或者模型叫了 show_page。
    // 卡上的字当纯文字看（网页标题是网页自己定的），都裁长度
    case 'web-card': {
      if (foreign(state, event)) return same(state)
      const card = event.card
      if (!card || typeof card.url !== 'string' || !card.url) return same(state)
      const text = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '')
      const more = Number(card.more) || 0
      const one = {
        url: card.url.slice(0, 2000),
        title: text(card.title, 120),
        domain: text(card.domain, 80),
        note: text(card.note, 40),
        more: more > 0 ? more : 0,
      }
      const round = Number(event.round) || state.round
      return result({ ...state, webCards: { ...(state.webCards || {}), [round]: one } }, null)
    }
    case 'retry':
      if (!SETTLED.has(state.phase) || !state.prompt || !event.runId) return same(state)
      // 会话废了的错（工具调用对不上、会话没了）：那个会话接不下去了，重开一轮；别的错接着原来的会话重发这一句
      const broken = brokenRound(state)
      // auto：会话那头悄悄重来的那一次（这一句太长、图不行，./session.mjs）；再不行就不再自己重来
      // cut：上一轮是被停下、被关掉的（12-15 起这种只给「重试」）：给模型的话前面说一句被打断过（12-15 x8c）
      return startRun(state, state.prompt, event.runId, state.round + 1, !broken, ageCards(state.cards), { carry: true, retry: true, ...(broken ? { recover: broken } : {}), ...(state.hiddenPrompt ? { hidden: true } : {}), ...(event.auto === true ? { autoRecover: true } : {}), ...(state.phase === 'stopped' || state.interrupted ? { cut: true } : {}) })
    // 停在这儿、或者按要求停下以后点「接着干」：同一个会话里只说一句短话。
    // 原来那句要求和文件 dsh 那边都记着，不再发一遍。那句短话只给模型：气泡上、对话记录里写按钮上的「继续」
    case 'continue':
      if ((state.phase !== 'paused' && state.phase !== 'stopped') || !event.runId) return same(state)
      // 这一轮模型一点没动过（这一句压根没到模型那儿：服务端拒了、网断了）：照「重试」走，
      // 重发用户原来那句和这一轮带的文件，不然模型不知道说的是哪件事
      if (state.prompt && !movedRound(state)) {
        return startRun(state, state.prompt, event.runId, state.round + 1, !brokenRound(state), ageCards(state.cards), { carry: true, retry: true, ...(state.hiddenPrompt ? { hidden: true } : {}) })
      }
      // 上次做到一半程序被关了：给模型说一句新的话，让它知道自己被打断过
      const resumeText = state.interrupted ? t('resume') : t('continue')
      // 12-15 用户：点了「继续」对话里不出一个「继续」气泡（hidden：这句只发给模型）
      return startRun(state, resumeText, event.runId, state.round + 1, true, state.cards, { carry: true, hidden: true })
    case 'stop':
      return state.phase === 'working' ? result(state, null, '', { cancel: true }) : same(state)
    case 'accept':
      if (!SETTLED.has(state.phase)) return same(state)
      return result(freshTask(state), 'idle', '', { settle: true })
    case 'new':
      return onNew(state)
    case 'window': {
      const fg = event.foreground === true
      if (fg && state.look) return result({ ...state, foreground: true, look: false }, 'idle')
      if (state.foreground === fg) return same(state)
      return result({ ...state, foreground: fg }, null)
    }
    case 'step':
      return onStep(state, event)
    case 'pulse':
      return onPulse(state, event)
    case 'workspace':
      if (foreign(state, event) || state.place.kind !== 'files' || state.place.dir === event.dir) return same(state)
      return result({ ...state, place: { ...state.place, dir: event.dir } }, null)
    // 这一轮带的文件在工作区里的那份拷贝：气泡里的小块靠它（路径、名字、是不是图）
    case 'chips': {
      if (foreign(state, event)) return same(state)
      const files = Array.isArray(event.files) ? event.files : []
      let hit = false
      const flow = state.flow.map((one) => {
        if (one.kind !== 'user' || one.round !== state.round) return one
        hit = true
        return { ...one, files }
      })
      if (!hit) return same(state)
      return result({ ...state, flow }, null)
    }
    case 'progress': {
      // 页面上没有过程行：只把小岛留在「干活中」，原话进日志。
      if (foreign(state, event) || typeof event.text !== 'string' || !event.text.trim()) return same(state)
      // 过程话翻成状态行上的「xxx中」，翻不出来就照旧
      const line = stepLine(toolStep(event.text, event.tool))
      if (!line || state.phase !== 'working') return result(state, state.phase === 'working' ? 'work' : null)
      return result(setStep(state, line, event.at), 'work')
    }
    // 壳自己插进来的一句话：模型看不了文件里的图、这一轮没带上的外部工具服务。
    // 不是它说的话，灰字单独一行，可以带按钮。quiet：更淡的一行小字（照放行过的自动放行了，./grants.mjs）。
    // lasting：跟它说的话一样记进对话记录、重开还在（./flow-record.mjs）；排队中这种过程提示不带
    case 'note': {
      if (foreign(state, event) || typeof event.text !== 'string' || !event.text.trim()) return same(state)
      const buttons = Array.isArray(event.buttons)
        ? event.buttons.filter((one) => one && typeof one.action === 'string' && typeof one.label === 'string')
        : []
      const extra = { ...(event.quiet === true ? { quiet: true } : {}), ...(event.lasting === true ? { lasting: true } : {}) }
      return result({ ...state, flow: [...state.flow, item('note', event.text.trim(), state.round, buttons, extra)] }, state.phase === 'working' ? 'work' : null)
    }
    // 干活中途插进去的那句话：先当「我说的」冒出来，走哪条路的那行灰字随后补上。
    // 干活中挂上的文件跟这句一起发：气泡里摆成小块（工作区里那份拷贝）
    case 'steer': {
      if (foreign(state, event)) return same(state)
      const text = typeof event.text === 'string' ? event.text.trim() : ''
      if (!text) return same(state)
      const id = typeof event.id === 'string' ? event.id : ''
      const files = Array.isArray(event.files) ? event.files : []
      const one = item('steer', text, state.round, [], { steerId: id, status: '', files })
      // 跟这句一起发出去的那几份：从小签上走（任务文件夹还没建好、没拷进去的不算，留在小签上等下一句）
      const went = new Set(files.map((f) => f?.name))
      const waiting = new Set(pendingFiles(state))
      const marked = state.files.map((f) => (waiting.has(f) && went.has(f.name) ? { ...f, sent: true } : f))
      // 落在它一句话中间：前面那个气泡先把这一句说完（openAtSteer）；自己打字插的话也算答了还挂着的提问卡
      return result({ ...state, flow: [...openAtSteer(answerAsks(state.flow), state.round), one], files: marked }, state.phase === 'working' ? 'work' : null)
    }
    // 插话走通了哪条路：steer 插进这一步了 / queue 排队等这轮干完
    case 'steer-status': {
      if (foreign(state, event)) return same(state)
      const id = typeof event.id === 'string' ? event.id : ''
      if (!id) return same(state)
      const status = typeof event.status === 'string' ? event.status : ''
      const flow = state.flow.map((one) => (one.kind === 'steer' && one.steerId === id ? { ...one, status } : one))
      return result({ ...state, flow }, state.phase === 'working' ? 'work' : null)
    }
    // 模型忙、服务出错、连接断了：自己要重试，出一行灰字，底下倒数
    case 'wait':
      return onWait(state, event)
    case 'reply':
      if (foreign(state, event) || typeof event.text !== 'string' || !event.text.trim()) return same(state)
      return onReply(state, event.text)
    // 输入框上方那行灰字（提示条）：说一声，不停工（比如干活中用户换了默认模型）
    case 'notice':
      if (foreign(state, event) || typeof event.text !== 'string' || !event.text.trim()) return same(state)
      return result(withNotice(state, { text: event.text.trim(), bare: true }), null)
    // 用户点了提示那行的 ×
    case 'dismiss':
      return state.notice ? result({ ...state, notice: null }, null) : same(state)
    case 'usage': {
      if (foreign(state, event)) return same(state)
      const tokens = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens'].reduce((sum, one) => sum + (Number(event[one]) || 0), 0)
      if (!tokens && !event.searches) return same(state)
      return result({ ...state, usages: [...state.usages, { round: state.round, tokens, searches: Number(event.searches) || 0 }] }, null)
    }
    case 'output': {
      const card = outputCard(state, event)
      if (!card) return same(state)
      return result({ ...state, seq: state.seq + 1, cards: [card, ...state.cards] }, state.phase === 'working' ? 'work' : null)
    }
    case 'error': {
      if (foreign(state, event) || state.phase !== 'working') return same(state)
      // 停工那句、码、原文：码表和那几句在 app/copy/errors.mjs，哪种停工说哪句在 ./codes.mjs
      const code = codeOf(event)
      const text = stopText(event, code)
      const key = stopKey(code, event)
      // 服务商原话整段留着（会话没了这类判断要看它）；横幅上只接 DeepSeek 的，别家、钥匙类的只有那一句（./codes.mjs 的 shownRaw）
      const raw = event.raw || ''
      const more = shownRaw(event, key) ? {} : { hideRaw: true }
      const reason = reasonForError(event)
      // 这一句太长、图模型看不了：12-15 审，不当报错（照 dsh / OpenClaw 交给模型）。
      // 会话那头马上开新会话悄悄重来一次（长的存成文件、图留在资料里让模型自己读，./session.mjs）：
      // 这里只记下这一轮错在哪（下一轮照它开新会话），不出横幅、小岛不变、不弹通知
      if (event.recovering === true) return result({ ...state, phase: 'error', flow: [...skipPerms(dropWait(state.flow)), errorItem(state, text, [], code, event.raw || '', reason, { recovering: true, hideRaw: true })] }, null)
      // 悄悄重来过一次还是不行：说「模型请求失败」，给「重试」（点了照样开新会话）
      if (reason === 'tooLong' || reason === 'badImage') return enterError(state, t('stops.fail'), [RETRY], code, raw, reason, more)
      // 「忙」「服务出错」「一直没回」不是没干成：停在这儿，做完的都留着，点「继续」接着干
      if (reason === 'busy' || reason === 'server' || reason === 'noreply') return enterPaused(state, text, code, raw, reason, more)
      // 回的话是坏的：点重试
      if (reason === 'badreply') return enterError(state, text, [RETRY], code, raw, reason, more)
      // 通行证退出了（默认被换回没填密钥的 DeepSeek）：去通行证页重新登录，重试没用不给
      if (reason === 'pass') return enterError(state, t('pass.out'), [PASS], code, raw, reason, more)
      // 体验码无效：「设置」开通行证页换个码；额度用完、用户受限、余额不足：只给「重试」（12-15 审）
      if (key === 'passInvalid') return enterError(state, text, [PASS_SETTINGS], code, raw, reason, more)
      if (RETRY_ONLY.has(key)) return enterError(state, text, [RETRY], code, raw, reason, more)
      // 配置类的错只给「设置」：密钥无效、模型不在了
      if (MODEL_SETTINGS.has(reason)) return enterError(state, text, [SETTINGS], code, raw, reason, more)
      // 自定义线路连不上：「设置」（地址多半写错了）、「重试」
      if (reason === 'network' && event.route === 'custom') return enterError(state, text, [SETTINGS, RETRY], code, raw, reason, more)
      return enterError(state, text, [RETRY], code, raw, reason, more)
    }
    case 'permission':
      return onPermission(state, event)
    case 'permission-answered':
      return onPermissionAnswered(state, event)
    case 'install':
      return onInstall(state, event)
    // 装上了：收卡，加一句它说的气泡
    case 'install-done':
      return closeInstall(state, typeof event.id === 'string' ? event.id : '', t('install.done'))
    // 正在下载：卡留着，按钮都灰着
    case 'install-busy': {
      const id = typeof event.id === 'string' ? event.id : ''
      const card = installCard(state, id)
      if (!card) return same(state)
      const next = { ...card, install: { ...card.install, busy: true } }
      return result({ ...state, flow: state.flow.map((it) => (it === card ? next : it)) }, null)
    }
    // 模型自己下的东西被清掉了：说一句
    case 'install-note': {
      if (foreign(state, event)) return same(state)
      const text = typeof event.message === 'string' && event.message ? event.message : t('install.note')
      return result({ ...state, flow: [...state.flow, item('reply', text, state.round)] }, null)
    }
    // 没装上：卡留着，红字写明原因，还能再点
    case 'install-fail': {
      const id = typeof event.id === 'string' ? event.id : ''
      const card = installCard(state, id)
      if (!card) return same(state)
      const message = typeof event.message === 'string' && event.message ? event.message : errorText('Si906')
      const next = { ...card, install: { ...card.install, busy: false, error: message } }
      return result({ ...state, flow: state.flow.map((it) => (it === card ? next : it)) }, null)
    }
    // 不装了：收卡，也说一句
    case 'install-drop':
      return closeInstall(state, typeof event.id === 'string' ? event.id : '', t('install.drop'))
    case 'end':
      return onEnd(state, event)
    default:
      return same(state)
  }
}
