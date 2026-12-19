// 这一轮出哪些产出卡：模型交稿的、这一轮动过的文件，还有停下时已经写出来的半成品。
// 只给主进程用（要看文件在不在、改没改）。卡的标题怎么写在 ./view.mjs 的 cardOf。

import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { baseName, key } from './paths.mjs'
import { isExecutable } from '../preview/model.mjs'
import { PENDING_DIR_NAME, PLAN_DIR_NAME } from '../abilities/install.mjs'
import { RECEIVED_NAME, isTempName } from '../workspace/index.mjs'
import { BOT_OWN, ROUTINE_OUT } from '../bots/index.mjs'
import { processBase } from './process-dir.mjs'

// 任务文件夹里的过程目录（对话记录、脚本这些放这儿）：里面的文件不算产出。
// bot 文件夹根上它自己的那几样（规矩、身份、记忆、每天的记录、例行的往期）也不算：bot 记一笔记忆不该冒一张成品卡
const PROCESS_NAME = '.sidemate'
// 定时任务每期的产出（bot 的 files\scheduled\）：是那件定时任务做的，不算用户这一轮的成品
const NOT_OUTPUT = new Set([RECEIVED_NAME, PROCESS_NAME, PENDING_DIR_NAME, PLAN_DIR_NAME, ROUTINE_OUT, ...BOT_OWN])

// 双击就能跑起来的文件：不出成品卡、不给预览（用户刚拒了安装，模型把下好的安装包当成品交出来过）。
// 名单跟预览窗同一份（app/preview/model.mjs 的 EXECUTABLE_EXTENSIONS）
export const runnable = (path) => isExecutable(path)

// 跑代码顺带生成的（Python 的 __pycache__ / .pyc、node_modules、.git）：不是成品，不出卡（12-16 x18 P3-3）
const BUILD_DIRS = new Set(['__pycache__', 'node_modules', '.git'])
const BUILD_EXT = /\.py[co]$/i
const buildNoise = (parts) => parts.some((one) => BUILD_DIRS.has(one.toLowerCase())) || BUILD_EXT.test(parts[parts.length - 1] || '')

// 任务文件夹里的才算：received\（用户给的副本）、.sidemate\（过程）和装能力那两处的文件不算
function counted(root, path) {
  const rel = relative(root, path)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return false
  const parts = rel.split(/[\\/]/)
  return !NOT_OUTPUT.has(parts[0]) && !buildNoise(parts)
}

// 收尾时的卡：模型交稿的（present）写「文件生成」；这一轮动过的文件里，这条对话里新写出来、还没交过的
// 也算「文件生成」（点「继续」做完、模型没调 present 的，原来写成「文件变动」），交过以后又改了的才是「文件变动」。
// given：用户给的那几份副本；delivered：这条对话里之前出过卡的文件（停下时的半成品不算交过）。
// presented 标着模型真交了稿（只有这些算「做了几个 Word / 表格」）
export function outputCards({ workspace, presented = [], artifacts = [], given = [], delivered = [] }) {
  const root = resolve(workspace || '')
  // 同一份文件只算一份：折成绝对路径、win32 上不分大小写（同一轮交稿和「这一轮动过」报的是同一个文件，
  // 只是路径写法差一点，不该挂两张卡）
  const mine = new Set(given.map((one) => key(resolve(root, one))))
  const done = new Set(delivered.map((one) => key(one)))
  const cards = []
  const seen = new Set()
  for (const one of presented) {
    const path = resolve(root, one.path)
    if (seen.has(key(path)) || !existsSync(path) || runnable(path)) continue
    seen.add(key(path))
    cards.push({ path, name: baseName(path), kind: 'made', presented: true })
  }
  for (const one of artifacts) {
    const path = resolve(one.path)
    if (seen.has(key(path)) || mine.has(key(path)) || runnable(path) || !counted(root, path)) continue
    seen.add(key(path))
    cards.push({ path, name: one.name || baseName(path), kind: done.has(key(path)) ? 'changed' : 'made', pages: one.pages ?? null })
  }
  return cards
}

// 旧卡片拿得到当时那一版（深测办公组 P2-5：改了 4 次、5 张卡同名，点哪张都是最后那版）：
// 每轮出卡时把那份拷到 .sidemate\versions\<轮次>\，同名的以后被覆盖了，旧卡片指着这一份。
// 超过上限的不拷（旧卡片就还指着任务文件夹根上那份）
export const KEEP_MAX = 32 * 1024 * 1024

// .sidemate 模型也写得到：一层一层往下建，碰到链接（目录联接）或者不是目录的就不拷，免得被引到外面去写
function realDir(workspace, parts) {
  let at = workspace
  for (const part of parts) {
    at = join(at, part)
    let st = null
    try { st = lstatSync(at) } catch { mkdirSync(at); continue }
    if (st.isSymbolicLink() || !st.isDirectory()) return ''
  }
  return at
}

// 拷一份，返回拷到哪（拷不了就空串，旧卡片照旧指着根上那份）
export function keepVersion(workspace, round, path) {
  try {
    const rel = relative(resolve(workspace), resolve(path))
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return ''
    const st = statSync(path)
    if (!st.isFile() || st.size > KEEP_MAX) return ''
    const parts = rel.split(/[\\/]/)
    // 伙伴的留到 files 外面那层（./process-dir.mjs），模型删不到
    const dir = realDir(processBase(workspace), [PROCESS_NAME, 'versions', String(round), ...parts.slice(0, -1)])
    if (!dir) return ''
    const to = join(dir, parts[parts.length - 1])
    if (existsSync(to) && lstatSync(to).isSymbolicLink()) return ''
    copyFileSync(path, to)
    return to
  } catch {
    return ''
  }
}

// 任务文件夹根目录上的文件和修改时间：每一轮开工前记一份，停下时比一比哪些是这一轮写出来的
export function rootFiles(workspace) {
  const out = new Map()
  let names = []
  try { names = readdirSync(workspace, { withFileTypes: true }) } catch { return out }
  for (const one of names) {
    if (!one.isFile() || one.name.startsWith('.') || isTempName(one.name) || NOT_OUTPUT.has(one.name)) continue
    const path = join(workspace, one.name)
    try { out.set(path, statSync(path).mtimeMs) } catch { /* 刚被删掉 */ }
  }
  return out
}

// 停下时已经写出来的半成品（原来没有卡，只有顶栏的「预览」）：这一轮开工后新出的、改过的根目录文件
export function partialCards(workspace, before) {
  if (!workspace || !(before instanceof Map)) return []
  const cards = []
  for (const [path, at] of rootFiles(workspace)) {
    if (before.get(path) === at || runnable(path)) continue
    cards.push({ path, name: baseName(path), kind: 'partial' })
  }
  return cards
}

// 重开一条被关掉的对话时用的：那一轮开工前的快照没了，只知道它从哪一刻开始（at）。
// 写在那一刻以后的就是那一轮写出来的；已经挂过卡的（skip 里那些）不再挂一遍。
export function partialSince(workspace, at, skip = []) {
  if (!workspace) return []
  const all = rootFiles(workspace)
  const before = new Map([...all].filter(([, m]) => m <= Number(at || 0)))
  const known = new Set((Array.isArray(skip) ? skip : []).map((one) => key(one)))
  return partialCards(workspace, before).filter((one) => !known.has(key(one.path)))
}

// 被打断的那一轮（程序被关了）写出来的文件：挂成品卡。
// 那一轮从哪一刻开始：记录里留着的「开工」记号（./history.mjs 的 openRound）。
// 已经挂过卡的那几份不挂第二遍。
export function withPartial(state, record, workspace) {
  if (!state?.interrupted || !workspace) return state
  const one = record?.open && typeof record.open === 'object' && !Array.isArray(record.open) ? record.open : null
  const at = Number(one?.at) || 0
  const known = [...(record?.cards || []), ...(record?.files || [])].map((one) => one?.path).filter(Boolean)
  const cards = partialSince(workspace, at, known)
  if (!cards.length) return state
  const extra = cards.map((one, i) => ({ id: String(state.seq + i + 1), name: one.name, to: one.path, pages: null, round: state.round, old: true, kind: 'partial' }))
  return { ...state, cards: [...extra, ...state.cards], seq: state.seq + extra.length }
}
