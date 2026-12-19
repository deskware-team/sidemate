// 对话记录：每个任务的记录放在它自己那个任务文件夹里（.sidemate\conversation.json），
// 新闻的记录放在它自己那次的 news\<主题id>\<日期>\ 里。
// 历史列表是扫出来的：扫 tasks\ 下每个文件夹、扫 news\ 下每个主题的每一期；
// 用户把任务文件夹删了，那条历史就没了。标题从记录里取，不看文件夹名。
// 这里只管存和取、搜索；按天分组、时间标签这些给界面看的在 ./history-view.mjs。

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

import { countPaperItems } from '../news/entry.mjs'
import { PAPER_FILE } from '../news/topics.mjs'
import { t } from '../copy/copy.mjs'
import { askList, closeAsks } from './ask-card.mjs'
import { permRecord } from './perm-record.mjs'

// 任务名：先用第一句话的前 16 个字占位，dsh 起好名字再换上（setTitle）
const TITLE_CHARS = 16

// 单条消息最多留这么多字，超了只留前面
export const MAX_MESSAGE_CHARS = 20000

// 消息太长时末尾加的标记
const TOO_LONG = t('history.tooLong')

// 没写要求时的标题
const EMPTY_TITLE = t('history.emptyTitle')

// 把消息文字缩到不超过上限
function clipText(text) {
  const chars = Array.from(String(text ?? ''))
  if (chars.length <= MAX_MESSAGE_CHARS) return chars.join('')
  return chars.slice(0, MAX_MESSAGE_CHARS).join('') + TOO_LONG
}

// 标题：去掉头尾空白，换行换成空格，只留前 16 个字
function makeTitle(prompt) {
  const flat = String(prompt ?? '').trim().replace(/\s*\r?\n\s*/g, ' ')
  const chars = Array.from(flat)
  if (!chars.length) return EMPTY_TITLE
  return chars.slice(0, TITLE_CHARS).join('').trim()
}

// 记录文件在哪儿：<任务文件夹>\.sidemate\conversation.json
export function conversationFile(folder) {
  return join(String(folder ?? ''), '.sidemate', 'conversation.json')
}

// 这个文件夹是不是某个能放记录的地方：tasks\ 下的一个任务文件夹，或 news\ 下的某一期
function within(root, target) {
  if (!root) return false
  const rel = relative(resolve(root), resolve(target))
  if (!rel || isAbsolute(rel)) return false
  return rel !== '..' && !rel.startsWith(`..${sep}`)
}

// 编号对不上格式就不给碰，免得拼出目录外的路径
function checkId(id) {
  const text = String(id ?? '')
  if (!isAbsolute(text)) throw new TypeError('bad conversation id')
  return resolve(text)
}

// 消息里带的小块：材料在工作区里的那份拷贝（名字、路径、是不是图）
function chipFiles(list) {
  return (Array.isArray(list) ? list : [])
    .filter((one) => one && typeof one === 'object' && typeof one.name === 'string' && one.name)
    .map((one) => ({
      name: one.name,
      path: typeof one.path === 'string' ? one.path : '',
      kind: one.kind === 'image' || one.kind === 'text' ? one.kind : '',
      // 没收下的那份：为什么（重开对话时灰着那块照样写得出原因）
      ...(typeof one.skip === 'string' && one.skip ? { skip: one.skip } : {}),
    }))
}

// 对话里出过的成品卡：名字、路径、这一版拷下的那份（keep，没拷的空）、文件生成还是文件变动、
// 挂在第几句话后面（after：出卡时记录里已经有几句话，这一轮的回答收尾时才记，所以卡跟着这一轮）
function cardList(list) {
  return (Array.isArray(list) ? list : [])
    .filter((one) => one && typeof one === 'object' && typeof one.path === 'string' && one.path)
    .map((one) => ({
      name: typeof one.name === 'string' ? one.name : '',
      path: one.path,
      keep: typeof one.keep === 'string' ? one.keep : '',
      kind: one.kind === 'changed' ? 'changed' : one.kind === 'partial' ? 'partial' : 'made',
      after: Math.max(0, Math.floor(Number(one.after) || 0)),
    }))
}

// 「这一轮开工了」的记号：什么时候开的（at）、哪一轮（runId）。
// 这一轮以任何方式收场就清掉；记号还在 = 程序被关在这一轮里（重开时照这个判，./history-open.mjs）
function openOf(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const at = Number(value.at)
  return { at: Number.isFinite(at) && at > 0 ? at : 0, runId: typeof value.runId === 'string' ? value.runId : '' }
}

// 对话里要留着的灰字（照放行过的放行了、桌伴拦下了、你让我停下了）：说了什么、是不是更淡的那种（quiet）、
// 挂在第几句话后面（after：记它时记录里已经有几句话；前面那几段回答先记上了，所以位置跟屏上一样）
function noteList(list) {
  return (Array.isArray(list) ? list : [])
    .filter((one) => one && typeof one === 'object' && typeof one.text === 'string' && one.text.trim())
    .map((one) => ({
      text: one.text,
      quiet: one.quiet === true,
      // 停下的那一行（你让我停下了…）：重开时它要是最后一样，「继续」「重试」补回来（./history-open.mjs）
      ...(one.stop === true ? { stop: true } : {}),
      // 权限卡（12-15）：重开时照样画成卡，记着点了什么（./perm-record.mjs）
      ...(permRecord(one.perm) ? { perm: permRecord(one.perm) } : {}),
      at: Number(one.at) || 0,
      after: Math.max(0, Math.floor(Number(one.after) || 0)),
    }))
}

// 对话里出过的错（这一轮出错收场的）：错在哪（reason、码）、那句人话、横幅给哪些钮、挂在第几句话后面。
// 重开对话时照它摆出横幅和按钮（./history-open.mjs）
function errorList(list) {
  return (Array.isArray(list) ? list : [])
    .filter((one) => one && typeof one === 'object' && typeof one.text === 'string' && one.text.trim())
    .map((one) => ({
      text: one.text,
      code: typeof one.code === 'string' ? one.code : '',
      // 服务商回的原话：截一段，别把整份报错存进记录
      raw: typeof one.raw === 'string' ? one.raw.slice(0, 2000) : '',
      // 横幅上不摆原话（只接 DeepSeek 的，app/task/codes.mjs 的 shownRaw）
      ...(one.hideRaw === true ? { hideRaw: true } : {}),
      reason: typeof one.reason === 'string' ? one.reason : '',
      // 停在这儿（服务忙）还是停工（出错）：横幅的样子不一样
      phase: one.phase === 'paused' ? 'paused' : 'error',
      buttons: (Array.isArray(one.buttons) ? one.buttons : [])
        .filter((b) => b && typeof b.action === 'string' && b.action)
        .map((b) => ({ action: b.action, label: typeof b.label === 'string' ? b.label : '' })),
      at: Number(one.at) || 0,
      after: Math.max(0, Math.floor(Number(one.after) || 0)),
    }))
}

// 改名时目标文件被别的程序短暂开着（杀毒、模型刚在工作区里跑过命令）：Windows 报这几种，隔一下再试
const LOCKED = new Set(['EPERM', 'EBUSY', 'EACCES'])
const RETRY_MS = [20, 50, 100, 200]
// 主进程里同步地等一小会儿（最多加起来 370ms，只在碰上占用时才等）
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

function renameRetry(rename, from, to) {
  for (let i = 0; ; i += 1) {
    try {
      rename(from, to)
      return
    } catch (error) {
      if (!LOCKED.has(String(error?.code || '')) || i >= RETRY_MS.length) throw error
      pause(RETRY_MS[i])
    }
  }
}

// 建对话记录：每个任务（每一期新闻）一个文件，放在它自己那个文件夹里
// rename 只给测试换（模拟文件被占着）
export function createHistory({ tasksDir, newsDir, botsDir = '', now = Date.now, rename = renameSync } = {}) {
  const taskRoot = String(tasksDir ?? '')
  const newsRoot = String(newsDir ?? '')
  const botRoot = String(botsDir ?? '')

  // bot 的文件夹：bots\<botId>，正好一层（0.5 起，一个 bot 一段对话，记录在它自己的文件夹里）
  function isBotFolder(folder) {
    if (!within(botRoot, folder)) return false
    return relative(resolve(botRoot), resolve(folder)).split(/[\\/]/).filter(Boolean).length === 1
  }

  // 这个文件夹能不能放记录
  function allowed(folder) {
    if (isBotFolder(folder)) return true
    if (within(taskRoot, folder)) return true
    // 新闻：news\<主题id>\<日期>
    if (within(newsRoot, folder)) {
      const rel = relative(resolve(newsRoot), resolve(folder))
      return rel.split(/[\\/]/).filter(Boolean).length === 2
    }
    return false
  }

  function fileOf(id) {
    return conversationFile(id)
  }

  // 先写临时文件再改名，免得写到一半断电留下半个文件
  function writeRecord(record) {
    const target = fileOf(record.id)
    mkdirSync(join(record.id, '.sidemate'), { recursive: true })
    const tmp = `${target}.tmp`
    writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`, 'utf8')
    renameRetry(rename, tmp, target)
  }

  // 读一个对话；文件不在或者坏了就当没有，不报错
  function readRecord(id) {
    const path = fileOf(id)
    if (!existsSync(path)) return null
    let raw = ''
    try {
      raw = readFileSync(path, 'utf8')
    } catch {
      return null
    }
    let parsed = null
    try {
      parsed = JSON.parse(raw)
    } catch {
      return null
    }
    if (!parsed || typeof parsed !== 'object') return null
    return normalize(parsed)
  }

  // 存之前把字段补齐，坏文件读回来也照这个形状
  function normalize(record) {
    const messages = Array.isArray(record.messages) ? record.messages : []
    const files = Array.isArray(record.files) ? record.files : []
    return {
      version: 1,
      // 编号就是这条记录所在的那个文件夹
      id: String(record.id),
      title: typeof record.title === 'string' ? record.title : EMPTY_TITLE,
      folder: record.folder ?? null,
      folderName: record.folderName ?? null,
      kind: record.kind === 'news' || record.kind === 'bot' ? record.kind : 'task',
      startedAt: Number(record.startedAt) || 0,
      updatedAt: Number(record.updatedAt) || 0,
      sessionId: record.sessionId ?? null,
      model: record.model ?? null,
      // 接着聊要用的东西（工作区、地点）：原样存取，不在这里猜形状
      resume: record.resume && typeof record.resume === 'object' && !Array.isArray(record.resume) ? record.resume : null,
      messages: messages.map((m) => ({
        role: m && m.role === 'it' ? 'it' : 'me',
        text: typeof m?.text === 'string' ? m.text : '',
        at: Number(m?.at) || 0,
        // 这一句带的材料（气泡里的小块）：重开对话时照这个画
        files: chipFiles(m?.files),
        // 别的伙伴（定时任务）来的信：记着来自谁，重开时还画成来信、照回答排版（12-10 回归 r2 P1-1）
        ...(typeof m?.from === 'string' && m.from ? { from: m.from } : {}), ...(m?.routine === true ? { routine: true } : {}),
        // 重试同一句：标一下，重开时不叠成两条气泡（./history-open.mjs）
        ...(m?.retry === true ? { retry: true } : {}),
      })),
      files: files.map((f) => ({
        name: typeof f?.name === 'string' ? f.name : '',
        path: typeof f?.path === 'string' ? f.path : '',
      })),
      cards: cardList(record.cards),
      // 升级前留下的老卡（只记了 files、没记 cards 的那几份）：升级后第一次写记录时定格（markLegacy），重开时照它摆
      ...(Array.isArray(record.legacy) ? { legacy: cardList(record.legacy) } : {}),
      notes: noteList(record.notes),
      // 出错收场的那几轮：错在哪、那句人话、横幅给哪些钮（重开时照旧摆出来）
      errors: errorList(record.errors),
      // 这一轮开工时留的记号：收场了就没有了（openRound / closeRound）
      open: openOf(record.open),
      // 提问卡（./ask-card.mjs 的 askList）：问了什么、选项、点了哪个，挂在第几句话后面
      asks: askList(record.asks),
    }
  }

  // 升级前（beta.1、0.4）的记录只有 files、没有 cards：升级后第一次往记录里写东西时，把那几份老卡定格下来——
  // 挂在现在这句话后面（after，就是升级前最后一句），各配上老位置（files\.sidemate\versions\<轮>\）里最后一版（keep）。
  // 以后照它摆，不再跟新卡比路径去重、也不挪到第一张新卡那一轮（12-10 升级测试 P2-1：改过的那份老卡没了、没改的挪了位置）
  function markLegacy(record) {
    if (record.legacy || !record.files.length || record.cards.length) return
    record.legacy = cardList(record.files.map((f) => ({ name: f.name, path: f.path, keep: lastVersion(f.path), after: record.messages.length })))
  }

  // 老位置里这个文件最后一版（轮号最大的那份）；没有就空串
  function lastVersion(path) {
    const dir = join(dirname(path), '.sidemate', 'versions')
    let best = -1
    let found = ''
    let names = []
    try { names = readdirSync(dir) } catch { return '' }
    for (const name of names) {
      const n = Number(name)
      const file = join(dir, name, basename(path))
      if (Number.isInteger(n) && n > best && existsSync(file)) { best = n; found = file }
    }
    return found
  }

  // 记一条消息，文字空的就不记。extra.retry：这一句是重试同一句（重开时不叠成两条气泡）
  function say(id, role, text, files, from = '', extra = {}) {
    const good = checkId(id)
    const record = readRecord(good)
    if (!record) throw new Error(`no such conversation: ${good}`)
    const body = String(text ?? '')
    if (!body.trim()) return record
    markLegacy(record)
    const mail = typeof from === 'string' && from ? { from } : {}
    record.messages.push({ role: role === 'it' ? 'it' : 'me', text: clipText(body), at: now(), files: chipFiles(files), ...mail, ...(extra?.retry === true ? { retry: true } : {}), ...(extra?.routine === true ? { routine: true } : {}) })
    // 用户说话了 = 这一轮开工了：留个记号（open）。这一轮收场就清掉（closeRound）；
    // 记号还在 = 程序被关在这一轮里（重开时照这个判，./history-open.mjs）。
    // 已经有记号就不改：记的是这一轮最早开口的那一刻（半截产出的界看它）
    if (role !== 'it' && !record.open) record.open = openOf({ at: now(), runId: '' })
    record.updatedAt = now()
    writeRecord(record)
    return record
  }

  // bot 的这段对话挪进归档：<bot 文件夹>\.sidemate\archive\conversation-<时间>.json，返回挪到哪（没有记录就空串）。
  // 「清空对话」和重新开始一段时用；bot 的规矩里写着以前的对话在这里，用户问起以前的事它去翻
  function archive(id) {
    const good = checkId(id)
    if (!isBotFolder(good)) return ''
    const from = fileOf(good)
    if (!existsSync(from)) return ''
    const dir = join(good, '.sidemate', 'archive')
    mkdirSync(dir, { recursive: true })
    const stamp = new Date(now()).toISOString().replace(/[:.]/g, '-')
    let to = join(dir, `conversation-${stamp}.json`)
    for (let n = 2; existsSync(to); n += 1) to = join(dir, `conversation-${stamp}-${n}.json`)
    renameRetry(rename, from, to)
    return to
  }

  // 有记录的那些文件夹：任务文件夹、新闻的每一期
  function folders() {
    const out = []
    for (const dir of childDirs(taskRoot)) {
      if (existsSync(conversationFile(dir))) out.push(dir)
    }
    for (const topic of childDirs(newsRoot)) {
      for (const issue of childDirs(topic)) {
        if (existsSync(conversationFile(issue))) out.push(issue)
      }
    }
    return out
  }

  return {
    // 开一个新对话，返回编号（就是那个任务文件夹）
    // title 不给就照第一句话占位（新闻那边自己给「主题 日期」）
    // open：这一轮开工了（session 那边给：什么时候开的、哪一轮）；不给就是没开工
    start({ workspace, prompt, title = '', folder = null, folderName = null, kind = 'task', model = null, files = null, open = null, from = '', routine = false } = {}) {
      const at = now()
      const id = checkId(workspace)
      if (!allowed(id)) throw new Error('conversation folder not allowed')
      // bot 的一段对话清空以后重新开始：原来那段挪进归档，不覆盖（bot 以后还能翻）
      if (isBotFolder(id)) archive(id)
      const record = normalize({
        id,
        title: String(title || '').trim() || makeTitle(prompt),
        folder: folder ?? id,
        folderName,
        kind,
        model,
        startedAt: at,
        updatedAt: at,
        // 第一句空着（桌伴替伙伴开的那一轮，那句不进记录，./greet.mjs）：不记，跟 say 一样
        messages: String(prompt ?? '').trim() ? [{ role: 'me', text: clipText(prompt), at, files: chipFiles(files), ...(typeof from === 'string' && from ? { from } : {}), ...(routine === true ? { routine: true } : {}) }] : [],
        files: [],
        // 这一轮开工了：留个记号（open），收场了清掉（closeRound）
        open,
      })
      writeRecord(record)
      return id
    },

    // 加一条消息，顺手更新时间
    say,

    // 这一轮开工了：留个记号（open）。这一轮以任何方式收场就清掉（closeRound）；
    // 记号还在 = 程序被关在这一轮里（重开时照这个判，./history-open.mjs）
    openRound(id, { at, runId } = {}) {
      const good = checkId(id)
      const record = readRecord(good)
      if (!record) return record
      record.open = { at: Number(at) || now(), runId: typeof runId === 'string' ? runId : '' }
      record.updatedAt = now()
      writeRecord(record)
      return record
    },

    // 这一轮收场了：记号清掉（做完、报错、停下、挂上提问卡等都算收场）
    closeRound(id) {
      const good = checkId(id)
      const record = readRecord(good)
      if (!record) return record
      if (!record.open) return record
      record.open = null
      record.updatedAt = now()
      writeRecord(record)
      return record
    },

    // 记下这次对话挂在哪个会话上
    setSession(id, sessionId) {
      const good = checkId(id)
      const record = readRecord(good)
      if (!record) throw new Error(`no such conversation: ${good}`)
      record.sessionId = sessionId ?? null
      record.updatedAt = now()
      writeRecord(record)
      return record
    },

    // dsh 起好了任务名：换掉先占位的那个。一样就不重写
    setTitle(id, title) {
      const good = checkId(id)
      const record = readRecord(good)
      if (!record) throw new Error(`no such conversation: ${good}`)
      const next = String(title ?? '').trim()
      if (!next || next === record.title) return record
      record.title = next
      writeRecord(record)
      return record
    },

    // 记下这次对话用的是哪个模型
    setModel(id, model) {
      const good = checkId(id)
      const record = readRecord(good)
      if (!record) throw new Error(`no such conversation: ${good}`)
      record.model = model ?? null
      record.updatedAt = now()
      writeRecord(record)
      return record
    },

    // 记下接着聊要用的东西（工作区、地点、挂着的文件），打开历史时照这个恢复
    setResume(id, data) {
      const good = checkId(id)
      const record = readRecord(good)
      if (!record) throw new Error(`no such conversation: ${good}`)
      record.resume = data && typeof data === 'object' && !Array.isArray(data) ? data : null
      record.updatedAt = now()
      writeRecord(record)
      return record
    },

    // 加一个交付的文件：files 同一个路径不重复加（列表、搜索看它）；
    // cards 每出一张卡记一条（同一个文件改几轮就几条）：哪一版（keep）、挂在第几句话后面（after），重开对话时每张卡挂回原来那一轮
    addFile(id, file) {
      const good = checkId(id)
      const record = readRecord(good)
      if (!record) throw new Error(`no such conversation: ${good}`)
      const path = String(file?.path ?? '')
      if (!path) return record
      markLegacy(record)
      if (!record.files.some((f) => f.path === path)) {
        record.files.push({ name: String(file?.name ?? ''), path })
      }
      record.cards.push(...cardList([{ ...file, path, after: record.messages.length }]))
      record.updatedAt = now()
      writeRecord(record)
      return record
    },

    // 记一行要留着的灰字（./flow-record.mjs 按屏上的先后来记）：挂在现在这句话后面，重开时摆回原处、照样是灰字 / 淡字
    addNote(id, line) {
      const good = checkId(id)
      const record = readRecord(good)
      if (!record) throw new Error(`no such conversation: ${good}`)
      const text = String(line?.text ?? '').trim()
      if (!text) return record
      record.notes.push(...noteList([{ text, quiet: line?.quiet === true, stop: line?.stop === true, perm: line?.perm, at: now(), after: record.messages.length }]))
      record.updatedAt = now()
      writeRecord(record)
      return record
    },

    // 这一轮出错收场的：记下错在哪、那句人话、横幅给哪些钮（重开时照旧摆出来，./history-open.mjs）
    addError(id, info) {
      const good = checkId(id)
      const record = readRecord(good)
      if (!record) return record
      const one = errorList([{ ...info, at: now(), after: record.messages.length }])
      if (!one.length) return record
      record.errors = [...(record.errors || []), ...one]
      record.updatedAt = now()
      writeRecord(record)
      return record
    },

    // 挂了一张提问卡（./ask-flow.mjs 等这一轮的回答记上以后记）：挂在现在这句话后面，重开时摆回原处；
    // 前面还没答的算答过了（新卡把它顶掉了，跟屏上一样）
    addAsk(id, card) {
      const good = checkId(id)
      const record = readRecord(good)
      if (!record) throw new Error(`no such conversation: ${good}`)
      const one = askList([{ ...card, picked: -1, answered: false, at: now(), after: record.messages.length }])
      if (!one.length) return record
      record.asks = [...closeAsks(record.asks), ...one]
      record.updatedAt = now()
      writeRecord(record)
      return record
    },

    // 用户答了提问卡（点了选项、或者自己打字发了）：还没答的都标上答过，picked 是最后那张点了第几个（打字的是 -1）
    answerAsks(id, { picked = -1 } = {}) {
      const good = checkId(id)
      const record = readRecord(good)
      if (!record) throw new Error(`no such conversation: ${good}`)
      if (record.asks.every((one) => one.answered)) return record
      record.asks = closeAsks(record.asks, picked)
      record.updatedAt = now()
      writeRecord(record)
      return record
    },

    // 取一个对话；没有或者坏了就返回空
    get(id) {
      const good = checkId(id)
      if (!allowed(good)) return null
      return readRecord(good)
    },

    // 列最近的对话，从新到旧；能搜、能筛。新闻还能只看一个主题（topic：主题 id，右键「更多」用）。
    // 扫任务文件夹和新闻的每一期：用户删了任务文件夹，这条就没了。
    list({ query = '', kind = null, folder = null, topic = null } = {}) {
      const q = String(query ?? '').trim().toLowerCase()
      const items = []
      for (const folderPath of folders()) {
        const record = readRecord(folderPath)
        if (!record) continue
        if (kind !== null && record.kind !== kind) continue
        if (folder !== null && record.folder !== folder) continue
        // 新闻那一期在 <news>/<主题id>/<日期>：主题 id 就是上一层文件夹的名字
        const topicId = record.kind === 'news' && record.folder ? basename(dirname(String(record.folder))) : ''
        if (topic !== null && topicId !== topic) continue
        if (q && !matchQuery(record, q)) continue
        items.push({
          id: record.id,
          title: record.title,
          folder: record.folder,
          folderName: record.folderName,
          kind: record.kind,
          // 新闻：哪个主题（id 和那一期生成时的名字），全部对话页按主题分组用
          topicId,
          topicName: record.kind === 'news' ? String(record.folderName || '') : '',
          // 那一期是哪天（文件夹名 YYYY-MM-DD）
          issueDate: topicId && /^\d{4}-\d{2}-\d{2}$/.test(basename(String(record.folder))) ? basename(String(record.folder)) : '',
          updatedAt: record.updatedAt,
          fileCount: record.files.length,
          // 新闻订阅那行右边要写「N 条」：数那份 新闻.md 里的条目（算法在 news/entry.mjs 的 countPaperItems）。
          // 数不出来（文件没了、那一期没有「今天」「进展」两节）就给 null，界面上改写时间。
          count: record.kind === 'news' ? newsItemCount(record) : null,
        })
      }
      items.sort((a, b) => b.updatedAt - a.updatedAt)
      return items
    },

    // 有记录的那些文件夹：任务文件夹、新闻的每一期
    folders,

    // bot 的这段对话挪进归档（清空对话）
    archive,

    // 删掉一个对话（只删记录，任务文件夹留着）
    remove(id) {
      const good = checkId(id)
      const path = fileOf(good)
      if (!existsSync(path)) return false
      rmSync(path, { force: true })
      return true
    },
  }
}

// 一个目录下的子文件夹
function childDirs(root) {
  const out = []
  if (!root) return out
  let entries = []
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    out.push(join(root, entry.name))
  }
  return out
}

// 一份新闻有几条：新闻那一期的内部目录（记录里的 folder）里找 新闻.md，
// 用 countPaperItems 数。找不到文件、或者那一期没有条目就数不出来，给 null。
function newsItemCount(record) {
  const folder = String(record?.folder ?? '')
  if (!folder) return null
  let markdown = ''
  try {
    markdown = readFileSync(join(folder, PAPER_FILE), 'utf8')
  } catch {
    return null
  }
  const count = countPaperItems(markdown)
  return Number.isInteger(count) ? count : null
}

// 搜标题、文件夹名、文件名和消息里的文字，不分大小写
function matchQuery(record, q) {
  if (record.title.toLowerCase().includes(q)) return true
  if (String(record.folderName ?? '').toLowerCase().includes(q)) return true
  for (const f of record.files) {
    if (f.name.toLowerCase().includes(q)) return true
  }
  for (const m of record.messages) {
    if (m.text.toLowerCase().includes(q)) return true
  }
  return false
}
