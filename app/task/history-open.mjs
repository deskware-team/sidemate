// 历史接线的纯函数：把一条对话记录拼回两样东西——
// ./session.mjs 里那个 task（接着聊过的工作区、文件副本、会话）和
// 任务窗要显示的状态（一来一回的消息、产出卡、顶栏文件夹）。
// 只算形状：工作区还在不在，由 ./session.mjs 拿 workspace 去查，这里不碰文件。

import { STOP_BUTTONS, createTask } from './state.mjs'
import { baseName, key } from './paths.mjs'
import { askItem, askList } from './ask-card.mjs'
import { permRecord } from './perm-record.mjs'
import { t } from '../copy/copy.mjs'

const PLACES = new Set(['files', 'folder'])

const text = (v) => (typeof v === 'string' ? v : '')

// 记录里的 resume：老记录、坏文件都可能没有，统一取成对象或空
function resumeOf(record) {
  const one = record && typeof record === 'object' ? record.resume : null
  return one && typeof one === 'object' && !Array.isArray(one) ? one : null
}

// 地点：拖进来的文件夹（folder），其余都是任务自己的文件夹（files）；dir 必须是文字
function placeOf(resume) {
  const place = resume && typeof resume.place === 'object' && resume.place ? resume.place : null
  const kind = place && PLACES.has(place.kind) ? place.kind : 'files'
  return { kind, dir: place ? text(place.dir) : '' }
}

// 记录里的模型选择：形状不对就当没选，回清单默认
function modelOf(record) {
  const one = record && typeof record.model === 'object' && record.model ? record.model : null
  if (!one || !text(one.entry) || !text(one.model)) return null
  return { entry: text(one.entry), model: text(one.model), effort: one.effort == null ? null : text(one.effort) }
}

// 记录 → ./session.mjs 那个 task：工作区、产出目录、文件副本照 resume 里记的拼；
// 老记录里还留着的切块字段照旧忽略，不报错；会话在记录自己的字段上。
// bot 接着聊：记录就是它自己的（在它文件夹根上），工作目录一律是它的 files\（work），不看记录里记的是哪儿——
// 记的那个可能是老结构下的 bot 文件夹本身、或者后来改过名的文件夹，在不在都不要紧，记录缺字段也接得上。
// 记的不是 work（在别的目录开的 dsh 会话）：dsh 不许一个会话换目录，丢掉 sessionId，下一句开一个新的
//（话照旧在，moved 给外面记日志）。拷进去的材料只认 work\received\ 里的
const plainPath = (p) => String(p ?? '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
export function restoreBotTask(record, work) {
  const resume = resumeOf(record) || {}
  const moved = plainPath(text(resume.workspace)) !== plainPath(work)
  const inbox = `${plainPath(work)}\\received`
  const copied = (Array.isArray(resume.copied) ? resume.copied : [])
    .filter((one) => one && typeof one === 'object' && text(one.from) && text(one.to))
    .map((one) => ({ from: text(one.from), to: text(one.to), ...(text(one.stamp) ? { stamp: text(one.stamp) } : {}) }))
    .filter((one) => plainPath(one.to).replace(/\\[^\\]*$/, '') === inbox)
  return {
    workspace: work, news: false, bot: true, moved,
    prepared: { kind: 'files', workspace: work, copied, skipped: [], snapshot: [] },
    sessionId: moved ? undefined : text(record?.sessionId) || undefined,
  }
}

export function restoreTask(record) {
  const resume = resumeOf(record)
  if (!resume) return null
  const workspace = text(resume.workspace)
  if (!workspace) return null
  const copied = (Array.isArray(resume.copied) ? resume.copied : [])
    .filter((one) => one && typeof one === 'object' && text(one.from) && text(one.to))
    .map((one) => ({ from: text(one.from), to: text(one.to), ...(text(one.stamp) ? { stamp: text(one.stamp) } : {}) }))
  const place = placeOf(resume)
  return {
    workspace,
    // 新闻的文件夹是产出本身，不是临时工作区：收下 / 换新任务时不清它，接着问照常在里面干
    news: Boolean(record && record.kind === 'news'),
    prepared: {
      kind: place.kind,
      workspace,
      copied,
      skipped: [],
      snapshot: [],
    },
    sessionId: text(record.sessionId) || undefined,
  }
}

// 记录里的消息带的小块：文件在工作区里的那份拷贝（重开对话时照这个画）
function filesOf(one) {
  const list = one && Array.isArray(one.files) ? one.files : []
  return list
    .filter((f) => f && typeof f === 'object' && typeof f.name === 'string' && f.name)
    .map((f) => ({
      name: f.name,
      path: typeof f.path === 'string' ? f.path : '',
      kind: f.kind === 'image' || f.kind === 'text' ? f.kind : '',
      ...(typeof f.skip === 'string' && f.skip ? { skip: f.skip } : {}),
    }))
}

// 记录里挂着的文件：现在记成一份 files；老记录分开记的 template（范本）+ materials（材料）照旧认，
// 拼成一份（范本排在前面），同一份只留一个。
// 以前没收下的那几份：气泡里那块灰着的小块没有路径（没拷进工作区），只认得名字
// 重开以后靠它认出「这份以前没收下」
function skippedNames(record) {
  const names = new Set()
  for (const one of record && Array.isArray(record.messages) ? record.messages : []) {
    for (const file of one && Array.isArray(one.files) ? one.files : []) {
      if (!file || typeof file.name !== 'string' || !file.name) continue
      if (typeof file.path === 'string' && file.path) continue
      names.add(file.name.toLowerCase())
    }
  }
  return names
}

// 拷进过工作区的那几份：模型已经见过了，标成 sent —— 认得，但不跟着新一句再发一遍；
// 以前没收下的那几份（skipped）也标成 sent：它们从来没进过工作区，挂回输入框只会跟着下一句不相干的话走
function resumeFiles(resume, skipped = new Set()) {
  if (!resume) return []
  const raw = Array.isArray(resume.files) ? resume.files
    : [resume.template, ...(Array.isArray(resume.materials) ? resume.materials : [])]
  const given = new Set((Array.isArray(resume.copied) ? resume.copied : []).map((one) => key(text(one?.from))))
  const seen = new Set()
  const out = []
  for (const one of raw) {
    const path = text(one)
    if (!path || seen.has(path)) continue
    seen.add(path)
    const name = baseName(path)
    out.push({ path, name, sent: given.has(key(path)) || skipped.has(name.toLowerCase()) })
  }
  return out
}

// 记录里要留着的灰字（照放行过的放行了、桌伴拦下了、你让我停下了，./history.mjs 的 addNote）：
// 挂在第 after 句话后面；越界的（坏记录）收到头尾，没字的跳过
function notesOf(record, count) {
  const list = record && Array.isArray(record.notes) ? record.notes : []
  return list
    .filter((one) => one && typeof one === 'object' && typeof one.text === 'string' && one.text.trim())
    .map((one) => ({ text: one.text, quiet: one.quiet === true, stop: one.stop === true, perm: permRecord(one.perm), after: Math.min(Math.max(1, Math.floor(Number(one.after) || 0)), count) }))
}

// 记录里的成品卡 → 状态里的卡（新的排在前面，跟干活时一样）。
// 记了每张卡的（cards）：每张挂回出它的那一轮、带着当时拷下的那一版（keep），老卡开的还是当时那一版；
// 升级前的老卡定格过的（legacy，./history.mjs 的 markLegacy）：挂在升级前最后一轮，带着老位置里的最后一版，不跟新卡比路径去重；
// 没定格过的老记录只有 files（每个文件一条、最新那份）：照旧排在最后那轮后面。
// 新老交界、还没定格的记录（升级前做的文件只在 files 里）：没记卡的那几份排在第一张记了的卡那一轮
function cardsOf(record, roundAt, last) {
  const files = Array.isArray(record?.files) ? record.files : []
  const kept = (Array.isArray(record?.cards) ? record.cards : []).filter((one) => one && typeof one === 'object' && text(one.path))
  const frozen = Array.isArray(record?.legacy) ? record.legacy.filter((one) => one && typeof one === 'object' && text(one.path)) : null
  const seen = new Set(kept.map((one) => one.path))
  const before = kept.length ? roundAt(kept[0].after) : last
  const legacy = frozen
    ? frozen.map((one) => ({ name: text(one.name), path: one.path, keep: text(one.keep), kind: 'made', round: roundAt(one.after) }))
    : files.filter((one) => one && typeof one === 'object' && text(one.path) && !seen.has(one.path))
      .map((one) => ({ name: text(one.name), path: one.path, keep: '', kind: 'made', round: before }))
  const list = [...legacy, ...kept.map((one) => ({ name: text(one.name), path: one.path, keep: text(one.keep), kind: one.kind === 'changed' ? 'changed' : one.kind === 'partial' ? 'partial' : 'made', round: roundAt(one.after) }))]
  return list.map((one, i) => ({
    id: String(i + 1),
    name: one.name || baseName(one.path),
    to: one.path,
    pages: null,
    round: one.round,
    old: true,
    kind: one.kind,
    ...(one.keep ? { keep: one.keep } : {}),
  })).reverse()
}

// 记录里「这一轮开工了」的记号（./history.mjs 的 openRound）：这一轮以任何方式收场就清掉。
// 记号还在 = 程序被关在这一轮里（照 Cline 的 Resume Task 那样）：重开时补一行「上次没做完」和「继续」「重试」。
// 老记录没有这个记号：一律不算（宁可不提示，不误报）。
function openedOf(record) {
  const one = record && typeof record === 'object' ? record.open : null
  if (!one || typeof one !== 'object' || Array.isArray(one)) return null
  return one
}

// 记录里这一轮出错收场的：错在哪（reason、码）、那句人话、横幅给哪些钮。
// 老记录没有这一段：一律不算（宁可不提示，不误报）。
function errorOf(record, count) {
  const list = record && Array.isArray(record.errors) ? record.errors : []
  const one = list.filter((it) => it && typeof it === 'object' && typeof it.text === 'string' && it.text.trim()).at(-1)
  if (!one) return null
  return {
    after: Math.min(Math.max(1, Math.floor(Number(one.after) || 0)), count),
    text: one.text,
    code: text(one.code),
    raw: text(one.raw),
    hideRaw: one.hideRaw === true,
    reason: text(one.reason),
    phase: one.phase === 'paused' ? 'paused' : 'error',
    buttons: (Array.isArray(one.buttons) ? one.buttons : [])
      .filter((b) => b && typeof b.action === 'string' && b.action)
      .map((b) => ({ action: b.action, label: typeof b.label === 'string' ? b.label : '' })),
  }
}

// 记录 → 任务窗的状态：消息按记录里的一来一回重画，要留着的灰字、提问卡挂回原处（上面的 notesOf、./ask-card.mjs 的 askList），
// 产出卡挂回出它的那一轮（cardsOf），顶栏和文件小签照 resume 里记的拼。phase 给 done：能接着说，也随时能「＋ 新任务」。
// 最后一张提问卡还没答：选项照样能点（./view.mjs 只让最后一张、没答过的能点）
export function restoreState(record, options = {}) {
  const resume = resumeOf(record)
  const messages = record && Array.isArray(record.messages) ? record.messages : []
  const notes = notesOf(record, messages.length)
  const asks = askList(record?.asks).map((one) => ({ ...one, after: Math.min(Math.max(1, one.after), messages.length) }))
  const flow = []
  const rounds = [] // 记录里第几句话 → 它在第几轮（重画后的轮次）
  let round = 0
  let origin = ''
  let lastUser = -1 // 最后一个用户气泡在流里的位置（重试时把它挪到新一轮）
  for (const [index, one] of messages.entries()) {
    // 空的、只有空白的跳过：记录里本来就不会有，并在一起保险
    const body = one && typeof one === 'object' && typeof one.text === 'string' && one.text.trim() ? one.text : ''
    if (body && one.role === 'me') {
      round += 1
      if (!origin) origin = body
      // 重试同一句：对话记录里不叠第二条气泡——上一条挪到这一轮（跟当场一样，./state.mjs 的 startRun）
      if (one.retry === true && lastUser >= 0) {
        flow[lastUser] = { ...flow[lastUser], round, files: filesOf(one) }
      } else {
        flow.push({ kind: 'user', text: body, ask: false, buttons: [], round, files: filesOf(one), at: Number(one.at) || 0, ...(typeof one.from === 'string' && one.from ? { from: one.from } : {}), ...(one.routine === true ? { routine: true } : {}) })
        lastUser = flow.length - 1
      }
    } else if (body) {
      flow.push({ kind: 'reply', text: body, ask: false, buttons: [], round: round || 1 })
    }
    rounds.push(round || 1)
    // 挂在这句话后面的灰字：照样是灰字 / 淡字，按钮不带（当场那几个钮只管当时那一轮）
    for (const line of notes.filter((it) => it.after === index + 1)) {
      // 权限卡：照样画成卡，记着点了什么（点不了）
      if (line.perm) { flow.push({ kind: 'permission', text: '', ask: false, buttons: [], round: round || 1, permission: line.perm }); continue }
      flow.push({ kind: 'note', text: line.text, ask: false, buttons: [], round: round || 1, lasting: true, ...(line.quiet ? { quiet: true } : {}), ...(line.stop ? { stop: true } : {}) })
    }
    // 挂在这句话后面的提问卡：答过的照样标着点了哪个
    for (const { at: _at, after: _after, ...card } of asks.filter((it) => it.after === index + 1)) flow.push(askItem(card, round || 1))
  }
  const last = round || 1
  // 最后一样是停下的那行（你让我停下了…）：「继续」「重试」补回来，跟当场一样能接着做（12-10 定）。
  // 继续在原来那个会话里说一句短话；重试要那一轮的要求，取最后一句我说的话
  const tail = flow[flow.length - 1]
  const stopped = tail?.kind === 'note' && tail.stop === true
  if (stopped) flow[flow.length - 1] = { ...tail, buttons: [...STOP_BUTTONS] }
  // 干到一半被关掉（退出、断电、杀进程）：那一轮在记录里还留着「开工」的记号（./history.mjs 的 openRound）。
  // 当成「被打断」：补一行灰字和「继续」「重试」，跟停下一样能接着做（点「继续」时给模型的是另一句话）
  const interrupted = !stopped && Boolean(openedOf(record))
  if (interrupted) flow.push({ kind: 'note', text: t('interrupted.note'), ask: false, buttons: [...STOP_BUTTONS], round: last, lasting: true })
  const lastAsk = [...flow].reverse().find((one) => one.kind === 'user')
  // 卡挂在第 after 句话后面：那句话所在的那一轮（这一轮的回答收尾时才记，记在卡后面，也是这一轮的）
  const roundAt = (after) => rounds[Math.min(Math.max(1, Number(after) || 0), rounds.length) - 1] || last
  // 这一轮出错收场的（记录里记着错在哪、那句人话、横幅给哪些钮）：照旧摆出横幅和按钮（重开还是那个错）
  const failed = errorOf(record, messages.length)
  const failedRound = failed ? roundAt(failed.after) : 0
  if (failed && failedRound === last) {
    flow.push({ kind: 'error', text: failed.text, ask: false, buttons: failed.buttons, round: last, code: failed.code, raw: failed.raw, ...(failed.hideRaw ? { hideRaw: true } : {}), ...(failed.reason ? { reason: failed.reason } : {}) })
  }
  const errored = Boolean(failed) && failedRound === last
  const cards = cardsOf(record, roundAt, last)
  return {
    ...createTask(),
    phase: errored ? failed.phase : (stopped || interrupted ? 'stopped' : 'done'),
    ...((stopped || interrupted || errored) && lastAsk ? { prompt: lastAsk.text } : {}),
    // 被打断（程序被关了）：点「继续」时给模型的话跟停下不一样
    interrupted,
    place: placeOf(resume),
    files: resumeFiles(resume, skippedNames(record)),
    flow,
    cards,
    round: last,
    seq: cards.length,
    origin,
    model: modelOf(record),
    startedAt: Number(record && record.startedAt) || 0,
    foreground: options.foreground === true,
  }
}
