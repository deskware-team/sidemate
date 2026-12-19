// 例行引擎：存、算到点、错过补跑、往期，都从这儿出（createRoutines）。
// 真正去跑的那一下是主进程传进来的 run：在这个 bot 的文件夹里开一段单独的会话，跑完给回答。
// 回答正好是 HEARTBEAT_OK 就不出声。本模块不管并发上限（主进程那边管），也不碰界面。
// 时刻算法在 schedule.mjs，存取在 store.mjs，给 bot 的四个工具在 tools.mjs。
//
// 计时不算轮询：算出最近一个到点的时刻，只设一个定时器；到点先对账（该跑没跑的补上
// 或记错过），再算下一个。定时器一次最多等三十分钟，没到点就对一遍账再接着等：电脑
// 睡着、系统时间被改的时候 Node 的定时器按单调时间走，真到点会晚很久，多醒几次没关系
// （幂等）；睡醒、改完时间再调一次 start() 也一样对上账。
//
// 几条要紧的规矩：
//   写盘失败不能停摆：改名带重试，写不进去就只在内存里记着（这天算跑过了），定时器照设。
//   同一个 bot 一次只跑一件例行：它们共用一个文件夹，会一起改 MEMORY.md，排成队一件一件来；
//   不同 bot 可以同时跑。
//   bot 的文件夹没了（用户删了）：到点跳过，不跑也不记失败。

import { appendRun, readRunRows, readRoutines, writeRoutines, RUNS_KEEP_DAYS, RUNS_MAX_LINES } from './store.mjs'
import { CATCHUP_SKIP_MS, dueOccurrence, FUTURE_TOLERANCE_MS, nextAllowedRun, onceAt, todayString } from './schedule.mjs'
import { assertRoutineFields, formatAt, isQuietText, makeRoutineId, normalizeDays, normalizeRoutine, routineName } from './routine.mjs'
import { t } from '../copy/copy.mjs'
import { createRoutineTools } from './tools.mjs'
import { ROUTINE_OUT } from '../bots/index.mjs'

// 定时器一次最多等 30 分钟：到了没到点也对账再设下一个，别把醒来的事全押在主进程身上
const TIMER_MAX_MS = 30 * 60 * 1000
// 读不了例行文件时过多久再试
const RETRY_WAIT_MS = 60 * 1000
// 一个 bot 最多几件例行
export const MAX_ROUTINES_PER_BOT = 20

// 被拒的那一步要碰的文件夹：目标路径的上一层（目标不给路径就空）
function folderOfTarget(target) {
  const one = String(target ?? '').trim()
  const cut = Math.max(one.lastIndexOf('\\'), one.lastIndexOf('/'))
  if (cut <= 0) return ''
  const folder = one.slice(0, cut)
  const name = folder.slice(Math.max(folder.lastIndexOf('\\'), folder.lastIndexOf('/')) + 1)
  return name
}

// 跑命令的工具名
const COMMAND_TOOLS = /^(pwsh|bash|shell|exec|command|cmd|powershell|terminal)$/

// 命令里的删文件写法：伙伴不一定用 Remove-Item/del/rm（常用 .NET、Python 的写法），
// 只看开头认不出来，所以整句里找；这些是词（del 不认 DeleteFile 里的 del）
const DELETE_PATTERNS = [
  /\b(remove-item|ri|del|erase|rm|rmdir|rd)\b/i,
  /\bfile\s*\]\s*::\s*delete\b/i,
  /\bdeletefile\b/i,
  /\bdeletedirectory\b/i,
  /\bos\s*\.\s*(remove|unlink|rmdir)\b/i,
  /\bshutil\s*\.\s*rmtree\b/i,
  /\bsend2trash\b/i,
  /\bpath\s*\([^)]*\)\s*\.\s*unlink\b/i,
  /\bfs\s*\.\s*(unlinksync|rmsync|rm)\b/i,
]

// 这条命令里有没有删文件的写法
function deletesFiles(command) {
  const one = String(command ?? '')
  return DELETE_PATTERNS.some((re) => re.test(one))
}

// 被拒的几步里挑一句说得上话的：跑命令、删文件的那一步优先（要说清是哪一步要用户点允许）
function pickDenied(denied) {
  const list = Array.isArray(denied) ? denied : []
  const specific = list.find((one) => {
    const tool = String(one?.tool ?? '').trim().toLowerCase()
    return COMMAND_TOOLS.test(tool) || /^(delete|delete_file|remove|rm|unlink|del)$/.test(tool)
  })
  return specific ?? list[0]
}

// 被拒的那一步要做什么：说人话，不把命令原文塞进来信（命令原文留在记录和日志里）
function deniedTell(one) {
  const tool = String(one?.tool ?? '').trim().toLowerCase()
  const target = String(one?.target ?? '')
  const isCommand = COMMAND_TOOLS.test(tool)
  // 删文件：工具名是删文件，或者跑的命令里有删文件的写法
  const deleting = /^(delete|delete_file|remove|rm|unlink|del)$/.test(tool)
    || (isCommand && deletesFiles(target))
  if (deleting) {
    // 文件夹只从删文件工具自己的路径参数里取；命令文字不猜（记录前截过、猜出来的是半截路径，
    // 真用户的路径里还带着用户名）
    const folder = isCommand ? '' : folderOfTarget(target)
    return folder ? t('routines.permDeniedTell.deleteIn', { folder }) : t('routines.permDeniedTell.delete')
  }
  if (isCommand) return t('routines.permDeniedTell.command')
  return t('routines.permDeniedTell.plain')
}

// nameOf(botId)：伙伴叫什么（list_routines 说别的伙伴名下还有几条时用；不给就只说条数）
// canWatch(botId, folder)：这个文件夹是不是这个伙伴能看的（「来了新文件就做」只认这几个，0.5.1）
export function createRoutines({ dir, run, now = () => Date.now(), onEvent = () => {}, timerMax = TIMER_MAX_MS, exists = () => true, nameOf = null, canWatch = () => false } = {}) {
  const callRun = typeof run === 'function' ? run : async () => ({})
  // 这个 bot 的文件夹还在不在：不在就到点跳过
  const botExists = typeof exists === 'function' ? exists : () => true

  // 听的人出错别把引擎带倒
  function emit(event) {
    try { onEvent(event) } catch { /* 忽略 */ }
  }

  // 正在跑的：routineId → { runId, dueAt, manual, pending }
  const inflight = new Map()
  // 每个 bot 正在跑的那一件：同一个 bot 的例行排成队
  const botBusy = new Map()
  // 写盘失败时的兜底：id → 跑到哪个点了（别再跑一遍）
  const memLast = new Map()
  // runs.jsonl 的缓存：读一次，之后在内存里添
  let rows = null
  let timer = null
  let started = false
  let runSeq = 0
  // 同一个定时任务、同一天、同一秒里跑了几次（目录名要错开）
  const dirSeq = new Map()

  function state() {
    return readRoutines(dir, { now: () => now() })
  }

  function save(next) {
    writeRoutines(dir, next)
  }

  function all() {
    return state().routines.map(normalizeRoutine)
  }

  // runs.jsonl 的缓存：读一次，之后在内存里添
  function allRows() {
    if (rows === null) rows = readRunRows(dir)
    return rows
  }

  // 只留最近 90 天、最多 2000 行（跟文件里裁的一样）
  function pruneRows() {
    const cutoff = now() - RUNS_KEEP_DAYS * 24 * 60 * 60 * 1000
    const kept = rows.filter((one) => Number(one?.startedAt ?? 0) >= cutoff)
    if (kept.length > RUNS_MAX_LINES) kept.splice(0, kept.length - RUNS_MAX_LINES)
    rows.splice(0, rows.length, ...kept)
  }

  // 记一行跑：写文件 + 记在内存里（同一个 runId 以最后一行为准）
  function recordRow(row) {
    appendRun(dir, row, { now: () => now() })
    const list = allRows()
    const index = list.findIndex((one) => String(one?.runId ?? '') === String(row?.runId ?? ''))
    if (index >= 0) list[index] = row
    else list.push(row)
    pruneRows()
    return row
  }

  // 把「这条例行跑到哪个点了」往前推。写不进去也不停摆：内存里记着，别再跑一遍。
  function markLast(id, stamp) {
    const key = String(id)
    const at = Number(stamp) || 0
    const old = Number(memLast.get(key))
    // 记号在将来（系统时间跳到未来又改回来）：改成现在，别一直等到那天
    const value = (Number.isFinite(old) && old > at + FUTURE_TOLERANCE_MS)
      ? at
      : Math.max(at, Number.isFinite(old) ? old : 0)
    memLast.set(key, value)
    try {
      const current = state()
      current.lastRuns[key] = value
      save(current)
    } catch (error) {
      emit({ type: 'error', routineId: key, error: String(error?.message ?? error) })
    }
  }

  // 这条例行上次跑到哪个点了：文件里的和内存里的取大的
  function lastStamp(current, id) {
    const fromFile = current?.lastRuns?.[id]
    const fromMem = memLast.get(id)
    if (fromFile === undefined && fromMem === undefined) return undefined
    return Math.max(Number(fromFile) || 0, Number(fromMem) || 0)
  }

  function list(botId) {
    const everything = all()
    if (botId === undefined || botId === null) return everything
    return everything.filter((one) => one.botId === String(botId))
  }

  function get(id) {
    return all().find((one) => one.id === String(id ?? '')) ?? null
  }

  function add(botId, fields = {}) {
    assertRoutineFields(fields)
    const current = state()
    const mine = current.routines.filter((one) => one && String(one.botId) === String(botId ?? ''))
    if (mine.length >= MAX_ROUTINES_PER_BOT) throw new Error(t('routines.tooMany'))
    const stamp = now()
    const routine = normalizeRoutine({
      id: makeRoutineId(stamp, current.routines.map((one) => one?.id)),
      botId: String(botId ?? ''),
      name: routineName(fields.name),
      task: String(fields.task ?? '').trim(),
      at: formatAt(fields.at),
      days: normalizeDays(fields.days),
      folder: fields.folder,
      once: fields.once,
      every: fields.every,
      monthDay: fields.monthDay,
      enabled: fields.enabled !== false,
      catchUp: fields.catchUp !== false,
      notify: fields.notify !== false,
      createdAt: new Date(stamp).toISOString(),
      updatedAt: new Date(stamp).toISOString(),
    })
    current.routines.push(routine)
    // 从建的那一刻起算：建之前的时间点不算错过，建之后错过的照补跑（或记 missed）
    current.lastRuns[routine.id] = stamp
    memLast.set(routine.id, stamp)
    save(current)
    schedule()
    return routine
  }

  function update(id, patch = {}) {
    assertRoutineFields(patch, { partial: true })
    const current = state()
    const index = current.routines.findIndex((one) => one && one.id === id)
    if (index < 0) return null
    const next = { ...current.routines[index] }
    const before = { at: next.at, days: next.days, enabled: next.enabled, once: next.once, every: next.every, monthDay: next.monthDay }
    if (patch.task !== undefined) next.task = String(patch.task).trim()
    if (patch.name !== undefined) next.name = routineName(patch.name)
    // 换做法：给了哪一种就按哪一种来，别的做法用过的字段清掉（不然旧字段还在，排时间会认错模式）
    const toTimed = () => {
      delete next.once
      delete next.every
      if (next.days === 'monthly') { next.days = 'daily'; delete next.monthDay }
    }
    if (patch.at !== undefined) { next.at = formatAt(patch.at); toTimed() }
    if (patch.once !== undefined) {
      next.once = patch.once
      next.at = ''
      delete next.every
      if (next.days === 'monthly') { next.days = 'daily'; delete next.monthDay }
    }
    if (patch.every !== undefined) {
      next.every = patch.every
      next.at = ''
      delete next.once
      if (next.days === 'monthly') { next.days = 'daily'; delete next.monthDay }
    }
    if (patch.monthDay !== undefined) {
      next.monthDay = patch.monthDay
      next.days = 'monthly'
      delete next.once
      delete next.every
    }
    if (patch.days !== undefined) {
      next.days = normalizeDays(patch.days)
      if (next.days === 'monthly') { delete next.once; delete next.every } else delete next.monthDay
    }
    if (patch.folder !== undefined) next.folder = patch.folder
    if (patch.enabled !== undefined) next.enabled = patch.enabled !== false
    if (patch.catchUp !== undefined) next.catchUp = patch.catchUp !== false
    if (patch.notify !== undefined) next.notify = patch.notify !== false
    // 改完合起来再核一遍：比如改成每月几号却没给号，不能存成一条永远不跑的
    assertRoutineFields(next)
    next.updatedAt = new Date(now()).toISOString()
    current.routines[index] = normalizeRoutine(next)
    // 改了时间、星期、间隔或者开关：不算错过，从改完这一刻起算（不然马上补跑一遍）
    const changed = next.at !== before.at
      || JSON.stringify(next.days) !== JSON.stringify(before.days)
      || next.enabled !== before.enabled
      || next.once !== before.once
      || next.every !== before.every
      || next.monthDay !== before.monthDay
    if (changed) {
      const stamp = now()
      current.lastRuns[id] = stamp
      memLast.set(id, stamp)
    }
    save(current)
    schedule()
    return normalizeRoutine(next)
  }

  function remove(id) {
    const current = state()
    const index = current.routines.findIndex((one) => one && one.id === id)
    if (index < 0) return null
    const [gone] = current.routines.splice(index, 1)
    delete current.lastRuns[String(id)]
    memLast.delete(String(id))
    save(current)
    schedule()
    return normalizeRoutine(gone)
  }

  // 往期：新的在前；同一个 runId 以最后一行为准（缓存里已经归并过了）。
  function runsOf(routineId, { limit } = {}) {
    const rows = allRows().filter((row) => row && row.routineId === routineId)
    rows.sort((a, b) => Number(b.startedAt ?? 0) - Number(a.startedAt ?? 0))
    const count = Number(limit)
    return Number.isInteger(count) && count > 0 ? rows.slice(0, count) : rows
  }

  // 上次跑：内存里的缓存，不整文件读一遍
  function lastRun(routineId) {
    const id = String(routineId ?? '')
    let best = null
    for (const row of allRows()) {
      if (String(row?.routineId ?? '') !== id) continue
      if (!best || Number(row.startedAt ?? 0) >= Number(best.startedAt ?? 0)) best = row
    }
    return best
  }

  // ───────── 跑 ─────────

  function makeRunId() {
    runSeq += 1
    return `rn_${now().toString(36)}_${runSeq.toString(36)}${Math.random().toString(36).slice(2, 6)}`
  }

  // 这次产出放哪（相对 bot 干活的 files\）：files\scheduled\<id>\<日期>\<时分秒>\（app/bots/index.mjs 的 ROUTINE_OUT）
  // 一次运行一个文件夹：同一天跑三次（连「试一次」）各写各的，文件名一样也不会互相盖
  function outputDirOf(routine, day, stamp) {
    const at = new Date(Number(stamp) || 0)
    const clock = [at.getHours(), at.getMinutes(), at.getSeconds()].map((one) => String(one).padStart(2, '0')).join('')
    // 同一秒里又跑了一次：加 -2、-3，别撞在一起
    const key = `${routine.id}/${day}/${clock}`
    const used = dirSeq.get(key) || 0
    dirSeq.set(key, used + 1)
    const tag = used ? `${clock}-${used + 1}` : clock
    return `${ROUTINE_OUT}/${routine.id}/${day}/${tag}/`
  }

  // 记一行「错过了」。
  function missedRow(routine, day, note) {
    const stamp = now()
    return {
      runId: makeRunId(),
      routineId: routine.id,
      botId: routine.botId,
      day: String(day ?? ''),
      startedAt: stamp,
      endedAt: stamp,
      status: 'missed',
      text: '',
      files: [],
      note: String(note ?? ''),
    }
  }

  // 同一个 bot 一次只跑一件：排成队，一件一件来；不同 bot 各跑各的。
  function enqueue(botId, task) {
    const key = String(botId ?? '')
    const prev = botBusy.get(key)
    // 这个 bot 现在没人跑：马上开始；有人跑就排在后面
    const running = prev ? prev.then(() => task(), () => task()) : (async () => task())()
    botBusy.set(key, running)
    const clear = () => { if (botBusy.get(key) === running) botBusy.delete(key) }
    running.then(clear, clear)
    return running
  }

  // 跑一次：开始先写一行 running，结束再写一行最终的，读的时候以后一行为准。
  // dueAt 是这次对应哪个到点时刻：上一次还没做完又到点，就记 missed，不重叠调 run。
  // manual 是「马上跑一次」：那次不吃掉当天正常到点的那次，也不往前推 lastRuns。
  async function startRun(routine, dueAt, note, { manual = false, files = [] } = {}) {
    try {
      const busy = inflight.get(routine.id)
      if (busy) {
        if (Number(dueAt) <= Number(busy.dueAt)) return // 同一次已经在跑，不动
        const row = missedRow(routine, todayString(new Date(dueAt)), t('routines.overlapNote'))
        recordRow(row)
        markLast(routine.id, dueAt)
        emit({ type: 'missed', routine, run: row })
        return
      }
      const runId = makeRunId()
      // 补跑的那次标它该跑的那一天，不是今天
      const day = manual ? todayString(new Date(now())) : todayString(new Date(dueAt))
      const startedAt = now()
      inflight.set(routine.id, { runId, dueAt, manual, pending: null, stopped: false, cancel: null })
      // 这一期开始了：侧栏那张卡上要出「正在做 / 停下」，先说一声（跑完才有事件，界面会慢半拍）
      emit({ type: 'running', routine })
      try {
        recordRow({
          runId,
          routineId: routine.id,
          botId: routine.botId,
          day,
          startedAt,
          endedAt: null,
          status: 'running',
          text: '',
          files: [],
          note: String(note ?? ''),
        })
      } catch (error) {
        emit({ type: 'error', routine, error: String(error?.message ?? error) })
      }
      let result = {}
      let pending = null
      let stopped = false
      try {
        result = (await callRun(routine, { runId, day, outputDir: outputDirOf(routine, day, startedAt), files })) ?? {}
      } catch (error) {
        result = { error: error?.message || String(error) }
      } finally {
        const info = inflight.get(routine.id)
        pending = info?.pending ?? null
        stopped = info?.stopped === true
        inflight.delete(routine.id)
      }
      const row = finalRow(routine, { runId, day, startedAt, note, stopped }, result)
      recordRow(row)
      emit({ type: row.status, routine, run: row })
      // 推到「现在」：把中间错过的那些次一并盖掉（每条只补最近一次，老的不补）
      if (!manual) markLast(routine.id, Math.max(now(), dueAt))
      // 只做一次的：到点那一期做完就从列表里拿掉（照 OpenClaw cron 的一次性任务；做过的那一期记录和来信照常在）。
      //「试一次」那次不算
      if (!manual && onceAt(routine) !== null) dropOnce(routine.id)
      // 「马上跑」那次占着的时候到点了：等它跑完再跑那次
      if (pending) {
        memLast.set(routine.id, pending.dueAt)
        void enqueue(routine.botId, () => startRun(routine, pending.dueAt, pending.note)).catch(() => {})
      }
      // 把这一期做出来的文件带回去（盯文件夹那头要拿它：伙伴自己写的文件不算用户新放的，0.5.2）
      return row
    } catch (error) {
      // 跑的过程中出的错：接住，通过 onEvent 报出去，别让主进程未捕获异常
      emit({ type: 'error', routine, error: String(error?.message ?? error) })
    }
  }

  // 回答怎么记（照 OpenClaw cron 的运行状态 ok / error / skipped）：这一期的状态只看这一期本身的结果，
  // 程序不猜「做没做成」（猜来猜去，夜里同一期来回翻）。被用户停下 = stopped；报错 = failed；
  // 回 HEARTBEAT_OK / 没什么好报 = quiet；其余 = done。
  // 被拒的步骤（后台跑的会话没有人能点「允许」）：不管这一期是什么状态都记下来，
  // 这一行挂 note「这一步要你点允许」，来信末尾补一句（说清要用户点允许的是哪一步）。
  function finalRow(routine, base, result) {
    const text = typeof result?.text === 'string' ? result.text : ''
    // 这一期被拒的步骤（后台跑的会话没有人能点「允许」）：记下来
    const denied = Array.isArray(result?.denied) ? result.denied.filter((one) => one && typeof one === 'object') : []
    // 这一期被用户停下了：记成「已停止」，不算失败、不重试、不发信
    const stopped = base.stopped === true
    const files = Array.isArray(result?.files) ? result.files.filter((one) => typeof one === 'string') : []
    const status = stopped ? 'stopped'
      : result?.error ? 'failed'
        : isQuietText(text) ? 'quiet'
          : 'done'
    return {
      runId: base.runId,
      routineId: routine.id,
      botId: routine.botId,
      day: base.day,
      startedAt: base.startedAt,
      endedAt: now(),
      status,
      text: stopped ? '' : (status === 'failed' ? String(result?.error ?? '') : text),
      files,
      note: stopped ? '' : (denied.length ? t('routines.permDeniedNote') : String(base.note ?? '')),
      // 被拒的是哪一步：记进这一期（不管状态）
      denied: denied.map((one) => ({ tool: String(one.tool ?? ''), target: String(one.target ?? ''), what: String(one.what ?? '') })),
      // 照「始终允许」写到外面的文件（完整路径）：盯文件夹那头拿它认出伙伴自己写回去的（12-15 x8b）
      wrote: (Array.isArray(result?.wrote) ? result.wrote : []).filter((one) => typeof one === 'string' && one),
      // 来信末尾补的那一句：有被拒的就补；说清要做什么，不把命令原文塞进来
      tell: stopped || !denied.length ? '' : deniedTell(pickDenied(denied)),
    }
  }

  // 马上跑一次，不改下次到点的时间，也不吃掉当天正常到点的那次。
  // files：「来了新文件就做」这一次来的新文件（写进发给伙伴的那句话，0.5.1）
  function runNow(id, { files = [] } = {}) {
    const routine = get(id)
    if (!routine || inflight.has(routine.id)) return Promise.resolve(null)
    return enqueue(routine.botId, () => startRun(routine, now(), '', { manual: true, files }))
  }
  // 这一条正在跑吗（盯文件夹那头看：在跑就先攒着，跑完再交）
  const running = (id) => inflight.has(String(id ?? ''))

  // 外面（跑这一段会话的那头）把「怎么停这一期」交进来：用户点「停下」时调它
  function setCancel(id, fn) {
    const info = inflight.get(String(id ?? ''))
    if (!info) return false
    info.cancel = typeof fn === 'function' ? fn : null
    // 已经点了「停下」（这一期刚起、句柄还没交进来）：马上叫它停
    if (info.stopped) {
      try { info.cancel?.() } catch { /* 停不下来也记成停了 */ }
    }
    return true
  }

  // 停正在跑的这一期：记成「已停止」，不算失败、不重试，下一次到点照常
  function stopRun(id) {
    const info = inflight.get(String(id ?? ''))
    if (!info) return null
    info.stopped = true
    try { info.cancel?.() } catch { /* 停不下来也记成停了 */ }
    return { routineId: String(id ?? ''), runId: info.runId }
  }

  // ───────── 到点 ─────────

  // 最近一个将到的时刻（全部例行里最早的那个）：给外面看「下次什么时候跑」。
  function nextDue() {
    const stamp = now()
    let best = null
    for (const routine of all()) {
      if (!routine.id || routine.enabled === false) continue
      const next = nextAllowedRun(routine, stamp)
      if (next === null) continue
      if (best === null || next < best.at) best = { routineId: routine.id, at: next }
    }
    return best
  }

  // 记一行错过。只做一次的错过了也就没有下一次了：一并拿掉
  function recordMissed(routine, dueAt, note) {
    const row = missedRow(routine, todayString(new Date(dueAt)), note)
    recordRow(row)
    markLast(routine.id, dueAt)
    emit({ type: 'missed', routine, run: row })
    if (onceAt(routine) !== null) dropOnce(routine.id)
  }

  // 只做一次的做过了（或错过了）：从列表里拿掉，下次到点不再看它；这一期的记录（runs）留着
  function dropOnce(id) {
    try {
      const current = state()
      const index = current.routines.findIndex((one) => one && one.id === id)
      if (index < 0) return
      current.routines.splice(index, 1)
      delete current.lastRuns[String(id)]
      memLast.delete(String(id))
      save(current)
      emit({ type: 'removed', routineId: String(id) })
    } catch (error) {
      emit({ type: 'error', routineId: String(id), error: String(error?.message ?? error) })
    }
  }

  // 对账：该跑没跑的，补跑或记错过。start() 和每个到点都先走这里。
  function sweep() {
    const stamp = now()
    let current = null
    try {
      current = state()
    } catch (error) {
      // 读不了（比如文件被占着）：这次不动，也别写盘，过一会儿再试
      emit({ type: 'error', error: String(error?.message ?? error) })
      return
    }
    for (const routine of current.routines.map(normalizeRoutine)) {
      if (!routine.id || routine.enabled === false) continue
      // lastRuns 里留着将来的时刻（系统时间跳到未来又改回来）：当成现在，别一直等到那天
      const stored = Number(current.lastRuns[routine.id])
      if (Number.isFinite(stored) && stored > stamp + FUTURE_TOLERANCE_MS) {
        markLast(routine.id, stamp)
        current.lastRuns[routine.id] = stamp
      }
      const due = dueOccurrence(routine, lastStamp(current, routine.id), stamp)
      if (due === null) continue
      // 老数据（没有 lastRuns，新建的建时就记了那一刻）：今天的时间点早过去了的那次不补，
      // 从下一个时间点起算
      if (due.fresh && due.late) {
        markLast(routine.id, due.dueAt)
        continue
      }
      // bot 的文件夹没了（用户删了）：这次跳过，不跑也不记失败
      if (!botExists(routine.botId)) {
        markLast(routine.id, due.dueAt)
        continue
      }
      const busy = inflight.get(routine.id)
      if (busy) {
        // 「马上跑」那次还在跑：今天正常到点的那次留着，等它跑完再跑
        if (busy.manual) {
          busy.pending = { dueAt: due.dueAt, note: due.late ? t('routines.catchupNote') : '' }
          memLast.set(routine.id, due.dueAt)
          continue
        }
        recordMissed(routine, due.dueAt, t('routines.overlapNote'))
        continue
      }
      // 错过了又不补：记一行 missed
      if (due.late && routine.catchUp === false) {
        recordMissed(routine, due.dueAt, t('routines.missedNote'))
        continue
      }
      // 快到下一次到点了：不补跑（免得一天跑两遍），记成错过
      if (due.late) {
        const next = nextAllowedRun(routine, stamp)
        if (next !== null && next - stamp < CATCHUP_SKIP_MS) {
          recordMissed(routine, due.dueAt, t('routines.missedNote'))
          continue
        }
      }
      // 先占住（写盘失败也不怕），再排队跑
      memLast.set(routine.id, due.dueAt)
      const note = due.late ? t('routines.catchupNote') : ''
      void enqueue(routine.botId, () => startRun(routine, due.dueAt, note)).catch(() => {})
    }
  }

  // 只设一个定时器：算最近一个到点，到点再算下一个。
  function schedule() {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    if (!started) return
    let best = null
    try {
      best = nextDue()
    } catch (error) {
      // 读不了例行：一分钟后再试
      emit({ type: 'error', error: String(error?.message ?? error) })
      timer = setTimeout(() => {
        timer = null
        pump()
      }, RETRY_WAIT_MS)
      if (typeof timer.unref === 'function') timer.unref()
      return
    }
    if (best === null) return
    // 一次最多等 timerMax：到了没到点也对账再设下一个（幂等），睡眠、改时间不至于晚太多
    const wait = Math.min(Math.max(best.at - now(), 0), timerMax)
    timer = setTimeout(() => {
      timer = null
      pump()
    }, wait)
    // 不让这一个定时器拖住进程（测试收场、应用退出都不用等它）
    if (typeof timer.unref === 'function') timer.unref()
  }

  function pump() {
    if (!started) return
    try {
      sweep()
    } catch (error) {
      emit({ type: 'error', error: String(error?.message ?? error) })
    } finally {
      // 就算对账出错，定时器也得设上，不然例行就停摆到重启
      try {
        schedule()
      } catch (error) {
        emit({ type: 'error', error: String(error?.message ?? error) })
      }
    }
  }

  // 上次跑了一半就关了桌伴：那些 running 的记成中断，别一直显示「正在跑」。
  function markInterrupted() {
    const running = new Set([...inflight.values()].map((one) => String(one?.runId ?? '')))
    for (const row of allRows()) {
      if (row?.status !== 'running') continue
      if (running.has(String(row.runId ?? ''))) continue
      recordRow({ ...row, endedAt: now(), status: 'interrupted' })
    }
  }

  // 开始计时。电脑睡醒、系统时间被改以后再调一次也一样（对账是幂等的）：
  // 先把上次没收尾的记成中断，再对账、重新设定时器。
  // 主进程在系统唤醒时调 wake()（跟 start() 一件事）。
  function start() {
    started = true
    try {
      markInterrupted()
    } catch (error) {
      emit({ type: 'error', error: String(error?.message ?? error) })
    }
    pump()
  }

  // 睡醒以后调这个：跟 start() 一样，重新对账、重新设定时器。
  function wake() {
    start()
  }

  // stop()：不再到点调 run。已经在跑的那一次让它跑完。
  // stop(id)：停正在跑的那一期（记成「已停止」，不算失败、不重试，下一次到点照常）。
  function stop(id) {
    if (id === undefined || id === null) {
      started = false
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      return null
    }
    return stopRun(id)
  }

  const api = { list, get, add, update, remove, runsOf, lastRun, runNow, running, setCancel, nextDue, start, wake, stop }
  const tools = createRoutineTools(api, { nameOf, canWatch, now })
  return { ...api, routineTools: tools.routineTools, callRoutineTool: tools.callRoutineTool }
}
