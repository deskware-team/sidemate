// 例行的两个文件（都在 dir 下面）：
//   routines.json —— 全部例行，加每条跑到哪个点了（lastRuns：{ id: 时刻 }）
//   runs.jsonl    —— 每跑一次（含错过、跳过）一行，同一个 runId 以最后一行为准
// 写法照 0.4 新闻（app/news/runs.mjs）：先写临时文件再改名顶上。
// routines.json 坏了不当空的：改名留底（routines.json.bad-时间戳）再当空，
// 免得下一回写盘拿空列表把还能救的数据盖掉。
// 读的时候别的错（文件被占着）往上抛：调用方这时别写盘，过一会儿再试。
// runs.jsonl 只留最近 90 天、最后 2000 行；追加前先看看上一行有没有换行。

import {
  appendFileSync,
  closeSync,
  fstatSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'

export const ROUTINES_VERSION = 1
// runs.jsonl 留多久、留多少行
export const RUNS_KEEP_DAYS = 90
export const RUNS_MAX_LINES = 2000

// 改名时目标文件被别的程序短暂开着（杀毒、索引）：Windows 报这几种，隔一下再试
const LOCKED = new Set(['EPERM', 'EBUSY', 'EACCES'])
const RETRY_MS = [20, 50, 100, 200]
// 主进程里同步地等一小会儿（最多加起来 370ms，只在碰上占用时才等）
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

// 改名带重试：rename 只给测试换（模拟文件被占着）
export function renameWithRetry(rename, from, to) {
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

// 全部例行那个文件。
export function routinesFile(dir) {
  return join(String(dir ?? ''), 'routines.json')
}

// 往期那个文件。
export function runsFile(dir) {
  return join(String(dir ?? ''), 'runs.jsonl')
}

// 写临时文件：写完 fsync 再改名顶上（断电也不留半个文件）。
function writeTemp(file, body) {
  const temp = `${file}.tmp`
  const fd = openSync(temp, 'w', 0o600)
  try {
    writeFileSync(fd, body, 'utf8')
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  return temp
}

// 读全部例行和跑到哪个点了：
// 文件没有 → 空的；文件坏了 → 改名留底再当空的；别的错（被占着）→ 抛出去。
export function readRoutines(dir, { now = Date.now } = {}) {
  const file = routinesFile(dir)
  let raw = null
  try {
    raw = readFileSync(file, 'utf8')
  } catch (error) {
    // 文件没有：就是还没有例行
    if (String(error?.code || '') === 'ENOENT') return { routines: [], lastRuns: {} }
    // 别的错（被占着）：抛出去，调用方别写盘，过一会儿再试
    throw error
  }
  let parsed = null
  try {
    parsed = JSON.parse(raw)
  } catch {
    // 坏了：改名留底（routines.json.bad-时间戳），再当空的
    const stamp = String(now())
    renameWithRetry(renameSync, file, `${file}.bad-${stamp}`)
    return { routines: [], lastRuns: {} }
  }
  const routines = Array.isArray(parsed?.routines)
    ? parsed.routines.filter((one) => one && typeof one === 'object')
    : []
  const lastRuns = {}
  const source = parsed?.lastRuns && typeof parsed.lastRuns === 'object' && !Array.isArray(parsed.lastRuns) ? parsed.lastRuns : {}
  for (const [id, value] of Object.entries(source)) {
    const stamp = Number(scalar(value)) // 对象拿去 Number() 可能直接抛：只认数和数字串
    if (Number.isFinite(stamp)) lastRuns[id] = stamp
  }
  return { routines, lastRuns }
}

// 写全部例行：先写临时文件（fsync）再改名顶上。
export function writeRoutines(dir, state) {
  const file = routinesFile(dir)
  const body = `${JSON.stringify({ version: ROUTINES_VERSION, routines: state.routines, lastRuns: state.lastRuns }, null, 2)}\n`
  mkdirSync(dirname(file), { recursive: true })
  const temp = writeTemp(file, body)
  renameWithRetry(renameSync, temp, file)
}

// 文件末尾是不是换行：上次崩了可能留下半行，追加前先补一个，别跟下一行粘在一起。
function endsWithNewline(file) {
  let fd = null
  try {
    fd = openSync(file, 'r')
    const size = fstatSync(fd).size
    if (size === 0) return true
    const buf = Buffer.alloc(1)
    readSync(fd, buf, 0, 1, size - 1)
    return buf[0] === 0x0a
  } catch {
    return true
  } finally {
    if (fd !== null) {
      try { closeSync(fd) } catch { /* 算了 */ }
    }
  }
}

// 每个文件夹记着现在多少行：超了才去裁，不用每次都读整个文件。
const lineCounts = new Map()

function countLines(file) {
  let raw = ''
  try {
    raw = readFileSync(file, 'utf8')
  } catch {
    return 0
  }
  return String(raw).split('\n').filter((one) => one.trim()).length
}

// 裁剪：只留最近 90 天，还多的只留最后 2000 行。
function trimRuns(file, stamp) {
  let raw = ''
  try {
    raw = readFileSync(file, 'utf8')
  } catch {
    return
  }
  const cutoff = Number(stamp) - RUNS_KEEP_DAYS * 24 * 60 * 60 * 1000
  const kept = []
  for (const line of String(raw).split('\n')) {
    const text = line.trim()
    if (!text) continue
    let row = null
    try {
      row = JSON.parse(text)
    } catch {
      continue
    }
    if (!row || typeof row !== 'object') continue
    if (stampOf(row.startedAt) < cutoff) continue
    kept.push(text)
  }
  const lines = kept.length > RUNS_MAX_LINES ? kept.slice(kept.length - RUNS_MAX_LINES) : kept
  const temp = writeTemp(file, `${lines.map((one) => `${one}\n`).join('')}`)
  renameWithRetry(renameSync, temp, file)
  lineCounts.set(file, lines.length)
}

// 记一行跑：直接往后添一行 JSON。
export function appendRun(dir, row, { now = Date.now } = {}) {
  const file = runsFile(dir)
  mkdirSync(dirname(file), { recursive: true })
  if (!lineCounts.has(file)) lineCounts.set(file, countLines(file))
  // 上一行没换行（上次崩了）先补一个
  if (!endsWithNewline(file)) appendFileSync(file, '\n', 'utf8')
  appendFileSync(file, `${JSON.stringify(row)}\n`, 'utf8')
  const count = (lineCounts.get(file) ?? 0) + 1
  lineCounts.set(file, count)
  if (count > RUNS_MAX_LINES) trimRuns(file, now())
}

// 文件里的值不可信（手改、别的程序写坏）：只认字符串和有限数，对象、数组一律当没有。
// 对象拿去 String()/Number() 可能直接抛（toString/valueOf 都是 null），一条坏行不能拖垮整张表。
const SCALAR_FIELDS = ['startedAt', 'endedAt', 'day', 'status', 'text', 'note', 'tell']
function scalar(value) {
  if (typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value)) return value
  return undefined
}

// 时间戳：数或数字串；别的当 0（跟没写一样）
function stampOf(value) {
  const one = scalar(value)
  return one === undefined ? 0 : (Number(one) || 0)
}

// 一行跑记录：runId 得是非空字符串（有限数转成字符串），routineId 有就得是字符串，不然整行跳过；
// 常用的几个字段不是字符串/数的去掉。只在内存里清，文件不改。
function cleanRunRow(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null
  const runId = scalar(row.runId)
  if (runId === undefined || runId === '') return null
  if (row.routineId !== undefined && typeof row.routineId !== 'string') return null
  const clean = { ...row, runId: String(runId) }
  for (const key of SCALAR_FIELDS) {
    if (clean[key] !== undefined && clean[key] !== null && scalar(clean[key]) === undefined) delete clean[key]
  }
  return clean
}

// 读全部跑：坏的行跳过；同一个 runId 以最后一行为准（值取最后一行，位置不动）。
export function readRunRows(dir) {
  let raw = ''
  try {
    raw = readFileSync(runsFile(dir), 'utf8')
  } catch {
    return []
  }
  const byRun = new Map()
  for (const line of String(raw).split(/\r?\n/)) {
    const text = line.trim()
    if (!text) continue
    let row = null
    try {
      row = JSON.parse(text)
    } catch {
      continue
    }
    row = cleanRunRow(row)
    if (!row) continue
    byRun.set(row.runId, row)
  }
  return [...byRun.values()]
}
