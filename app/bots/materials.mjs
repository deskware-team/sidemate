// 右边面板「资料」那一页列什么（0.5 起）：一个 bot 文件夹里的 files\（它干活的地方）
//   它做的：files\ 根上的成品，加上定时任务做出来的每一期（scheduled\<id>\<日期>\<时分秒>\ 里的）；
//   你给它的：拖进来的副本（received\）。bot 文件夹根上它自己的规矩、记忆一样都不列。
// 0.4 升上来的还有「以前的新闻」：news\<主题id>\<日期>\ 里的那页（oldNewsList，只有新闻 bot 用，接线在 app/task/bots-wire.mjs）。
// 都按改动时间新的在前，各最多 MAX 份（以前的新闻单独最多 OLD_MAX 份）。只读目录，不打开文件内容。
// 不搬不拷：以前的新闻留在原地，点开预览。只给主进程用。

import { readMadeOutside } from './made-outside.mjs'
import { lstatSync, readdirSync } from 'node:fs'
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { BOT_OWN, ROUTINE_OUT, WORK_DIR } from './index.mjs'
import { RECEIVED_NAME, isTempName } from '../workspace/index.mjs'
import { PAPER_FILE, issueDates, topicDir } from '../news/topics.mjs'
import { isExecutable } from '../preview/model.mjs'
import { t } from '../copy/copy.mjs'

export const MAX = 200
// 「以前的新闻」最多列几份
export const OLD_MAX = 30

// 一个目录下的普通文件（不进子目录；点开头的、Word 锁文件、链接都不算）
function filesIn(dir, skip = () => false) {
  let names = []
  try { names = readdirSync(dir, { withFileTypes: true }) } catch { return [] }
  const out = []
  for (const one of names) {
    if (!one.isFile() || one.name.startsWith('.') || isTempName(one.name) || skip(one.name)) continue
    const path = join(dir, one.name)
    let st = null
    try { st = lstatSync(path) } catch { continue }
    if (st.isSymbolicLink()) continue
    out.push({ name: one.name, path, at: st.mtimeMs, size: st.size })
  }
  return out
}

// 一个目录下的子目录名
function dirsIn(dir) {
  try { return readdirSync(dir, { withFileTypes: true }).filter((one) => one.isDirectory() && !one.name.startsWith('.')).map((one) => one.name) } catch { return [] }
}

// 定时任务做出来的：资料\定时任务\<定时任务 id>\<日期>\ 里的文件（它自己记的 reported.md 在 bot 文件夹根上，不在这里）
// 新出的每一期在自己的文件夹里（\<日期>\<时分秒>\），老的那几期直接放在 \<日期>\ 下面：两种都列
function routineOutputs(work) {
  const base = join(work, ROUTINE_OUT)
  const out = []
  for (const routine of dirsIn(base)) {
    for (const day of dirsIn(join(base, routine))) {
      const dir = join(base, routine, day)
      out.push(...filesIn(dir).map((one) => ({ ...one, day })))
      for (const one of dirsIn(dir)) out.push(...filesIn(join(dir, one)).map((each) => ({ ...each, day, tag: one })))
    }
  }
  return out
}

const newest = (list) => list.sort((a, b) => b.at - a.at).slice(0, MAX)

// 同一天跑的几期，目录名是时分秒（225800）：写成 22:58 好认；同秒撞了带 -2 的也照写
const clockOf = (tag) => String(tag ?? '').replace(/^(\d{2})(\d{2})\d{2}/, '$1:$2')

// 同名的两行（做到一半的文件跟定时任务做出来的撞了）：定时任务那份后面加个区分，两行别长得一模一样
function distinct(list) {
  const count = new Map()
  for (const one of list) count.set(one.name, (count.get(one.name) || 0) + 1)
  return list.map((one) => {
    if ((count.get(one.name) || 0) < 2 || !one.day) return one
    return { ...one, name: `${one.name} · ${t('side.routines')} ${one.day}${one.tag ? ` ${clockOf(one.tag)}` : ''}` }
  })
}

// dir：bot 的文件夹。成品、材料都在它的「资料」里；根上是它自己的规矩、记忆，一样都不列
export function listMaterials(dir) {
  const work = join(String(dir ?? ''), WORK_DIR)
  const own = new Set(BOT_OWN)
  return {
    // 写到资料外面的（比如定时任务写回「收件」）也列（./made-outside.mjs，12-16 ）
    made: newest(distinct([...filesIn(work, (name) => own.has(name)), ...routineOutputs(work), ...readMadeOutside(dir)])),
    given: newest(filesIn(join(work, RECEIVED_NAME))),
  }
}

// 定时任务这一期做出来的（12-09 u4 P1-7，送进对话时挂成品卡）：模型交了稿的（present，相对 files\）在前，
// 再加这一期那个文件夹（outputDir，相对 files\）里的。只认 files\ 里面、还在的普通文件；双击就能跑的不算；最多 ROUTINE_FILES_MAX 份
export const ROUTINE_FILES_MAX = 10
export function routineFiles(work, outputDir, presented = []) {
  const root = resolve(String(work ?? ''))
  const out = []
  const add = (path) => {
    if (!path || out.length >= ROUTINE_FILES_MAX) return
    const full = resolve(root, path)
    const rel = relative(root, full)
    if (!rel || rel.startsWith('..') || isAbsolute(rel) || out.includes(full)) return
    if (isTempName(basename(full)) || basename(full).startsWith('.') || isExecutable(full)) return
    let st = null
    try { st = lstatSync(full) } catch { return }
    if (st.isFile() && !st.isSymbolicLink()) out.push(full)
  }
  for (const one of Array.isArray(presented) ? presented : []) add(typeof one === 'string' ? one : String(one?.path ?? ''))
  if (outputDir) for (const one of filesIn(resolve(root, String(outputDir)))) add(one.path)
  return out
}

// 以前的新闻（0.4 生成的）：news\<主题id>\<日期>\ 里的那页，新的在前，最多 OLD_MAX 份。
// 只列有那页的（空的、没生成成的不列，点了没东西看）；名字写「主题名 日期」。
// nameOf(topicId) 给主题叫什么（news.json 里读的），不知道的用主题 id。
export function oldNewsList(low, nameOf = (id) => id) {
  let topicIds = []
  try {
    topicIds = readdirSync(String(low ?? ''), { withFileTypes: true }).filter((one) => one.isDirectory() && !one.name.startsWith('.')).map((one) => one.name)
  } catch {
    return []
  }
  const out = []
  for (const topicId of topicIds) {
    for (const date of issueDates(low, topicId)) {
      const file = join(topicDir(low, topicId), date, PAPER_FILE)
      let st = null
      try { st = lstatSync(file) } catch { continue }
      if (!st.isFile() || st.isSymbolicLink()) continue
      out.push({ name: `${nameOf(topicId) || topicId} ${date}`, path: file, at: st.mtimeMs, size: st.size, letter: letterOf(PAPER_FILE) })
    }
  }
  return out.sort((a, b) => b.at - a.at).slice(0, OLD_MAX)
}

// 左边那个类型小方块上写什么（W、X、P、PDF…）：照扩展名，认不出来的写扩展名本身（最多 3 个字母）
const LETTER = { '.docx': 'W', '.doc': 'W', '.xlsx': 'X', '.xls': 'X', '.csv': 'X', '.pptx': 'P', '.ppt': 'P', '.pdf': 'PDF', '.md': 'MD', '.txt': 'TXT' }
const IMAGE = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif'])
export function letterOf(name) {
  const ext = extname(String(name ?? '')).toLowerCase()
  if (LETTER[ext]) return LETTER[ext]
  if (IMAGE.has(ext)) return 'IMG'
  return ext.slice(1, 4).toUpperCase()
}
