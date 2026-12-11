// 预览窗左栏那两组的文件清单：成品（任务文件夹根上）和材料（received 里的；对话收下以后指回用户原文件）。
// 主进程用（预览窗和任务窗都从这里数文件）；页面不引这个文件（它要 node:fs）。
// 同步的那一套（listFolder、originalsOf）留给任务窗数文件用；预览窗用异步的（listChecked、originalsOfAsync）：
// 预览开着时隔几秒刷一次左栏、每个口子都要核名单，主进程里不能做同步的文件系统调用。

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { access, readdir, readFile, stat } from 'node:fs/promises'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { MATERIAL_EXTENSIONS } from '../workspace/index.mjs'
import { BOTS_DIR, BOT_ID_RE, BOT_OWN } from '../bots/index.mjs'
import { groupFiles, kindOf } from './model.mjs'

// 材料放的那个子文件夹（跟 model.mjs 的 taskFolderOf 一套）
const RECEIVED = 'received'

// bot 自己的那几份（规矩 AGENTS.md、名片 IDENTITY.md、记忆 MEMORY.md、BOOTSTRAP.md）：锁给 bot 的，
// 预览窗左栏不列、点名要看也不给看。只认 bot 文件夹（bots\<编号>\）根上的；0.4 的任务文件夹照旧
const OWN = new Set(BOT_OWN.map((one) => one.toLowerCase()))
function isBotFolder(folder) {
  const full = resolve(String(folder ?? ''))
  return basename(dirname(full)).toLowerCase() === BOTS_DIR && BOT_ID_RE.test(basename(full))
}
export function isBotOwn(folder, path) {
  if (!folder || !path || !isBotFolder(folder)) return false
  const full = resolve(String(path))
  return dirname(full).toLowerCase() === resolve(String(folder)).toLowerCase() && OWN.has(basename(full).toLowerCase())
}
const hideOwn = (folder, list) => (isBotFolder(folder) ? list.filter((one) => !OWN.has(one.name.toLowerCase())) : list)

// 一个文件夹里的文件（不含目录，不含 . 开头的）
export function filesIn(folder) {
  let names = []
  try { names = readdirSync(folder) } catch { return [] }
  const out = []
  for (const name of names) {
    if (name.startsWith('.')) continue
    const full = join(folder, name)
    try {
      const st = statSync(full)
      if (!st.isFile()) continue
      out.push({ name, path: full, mtime: st.mtimeMs || 0, size: st.size || 0 })
    } catch {
      continue
    }
  }
  return out
}

// 异步版
async function filesInAsync(folder) {
  let names = []
  try { names = await readdir(folder) } catch { return [] }
  const found = await Promise.all(names.filter((name) => !name.startsWith('.')).map(async (name) => {
    const full = join(folder, name)
    try {
      const st = await stat(full)
      return st.isFile() ? { name, path: full, mtime: st.mtimeMs || 0, size: st.size || 0 } : null
    } catch {
      return null
    }
  }))
  return found.filter(Boolean)
}

// 对话记录里记的材料副本（.sidemate\conversation.json 的 resume.copied）：
// 文件不在、坏了、字段形状不对，一律当没有，不抛错。
// 这份记录在任务文件夹里，模型也写得到（拖进来的文件夹里也可能自带一份）：只认像真材料的条目——
// 原文件是能拖进来的那几种类型、副本直接在这个任务的 received\ 里；指向 .exe、副本在别处的一律不认
function copiedFrom(text, folder) {
  try {
    const copied = JSON.parse(text)?.resume?.copied
    if (!Array.isArray(copied)) return []
    const inbox = resolve(folder, RECEIVED).toLowerCase()
    const out = []
    for (const one of copied) {
      const from = typeof one?.from === 'string' ? one.from : ''
      const to = typeof one?.to === 'string' ? one.to : ''
      if (from === '' || to === '') continue
      if (!MATERIAL_EXTENSIONS.includes(extname(from).toLowerCase())) continue
      if (dirname(resolve(to)).toLowerCase() !== inbox) continue
      out.push({ from, to })
    }
    return out
  } catch {
    return []
  }
}

const recordOf = (folder) => join(folder, '.sidemate', 'conversation.json')

// 副本被清掉的那些材料（对话收下以后 received\ 没了）：to 还在的照 received 那份列，不重复；
// to 不在了的指回用户原文件（from）。原文件在不在这里不查：它可能在网络盘上，掉线时同步查一次要卡主进程 40 多秒
// （任务窗每次刷新都数一遍），只在预览窗里异步查（listChecked）
function movedFrom(copied, has) {
  const out = []
  const seen = new Set()
  copied.forEach((one, at) => {
    if (has[at]) return
    const key = one.from.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    out.push(one.from)
  })
  return out
}

function movedOf(folder) {
  let text = ''
  try { text = readFileSync(recordOf(folder), 'utf8') } catch { return [] }
  const copied = copiedFrom(text, folder)
  return movedFrom(copied, copied.map((one) => existsSync(one.to)))
}

async function movedOfAsync(folder) {
  let text = ''
  try { text = await readFile(recordOf(folder), 'utf8') } catch { return [] }
  const copied = copiedFrom(text, folder)
  const has = await Promise.all(copied.map((one) => access(one.to).then(() => true, () => false)))
  return movedFrom(copied, has)
}

// 材料指回的用户原文件：预览的放行名单用（不在了的也在名单里，读之前 reachable 会挡）
export function originalsOf(folder) {
  if (!folder) return []
  return movedOf(folder)
}

// 异步版（预览窗的每个口子都要核一遍名单）
export async function originalsOfAsync(folder) {
  if (!folder) return []
  return movedOfAsync(folder)
}

// 文件在不在：异步查，最多等 ms 毫秒，等不到当不在（掉线的网络盘不会把主进程卡住）
export async function reachable(path, ms = 2000) {
  let timer
  const late = new Promise((done) => { timer = setTimeout(() => done(false), ms) })
  try {
    return await Promise.race([access(path).then(() => true, () => false), late])
  } finally {
    clearTimeout(timer)
  }
}

// 两组排成左栏要的样子
function shaped(entries) {
  const groups = groupFiles(entries)
  const shape = (one) => ({
    name: one.name, path: one.path, kind: kindOf(one.name), material: one.material === true, original: one.original === true,
    missing: false, mtime: one.mtime || 0, size: one.size || 0,
  })
  return { done: groups.done.map(shape), material: groups.material.map(shape) }
}

// 预览窗左栏用：跟 listFolder 一样的规矩，全用异步的文件系统调用；
// 指回原文件的那几份再异步查一下在不在，不在的标 missing（「文件已移动或删除」）
export async function listChecked(folder) {
  if (!folder) return { done: [], material: [] }
  const [root, inbox, moved] = await Promise.all([filesInAsync(folder), filesInAsync(join(folder, RECEIVED)), movedOfAsync(folder)])
  const entries = [...hideOwn(folder, root), ...inbox.map((one) => ({ ...one, material: true }))]
  for (const path of moved) entries.push({ name: basename(path), path, mtime: 0, material: true, original: true })
  const groups = shaped(entries)
  await Promise.all(groups.material.filter((one) => one.original).map(async (one) => { one.missing = !(await reachable(one.path)) }))
  return groups
}

// 这个文件夹里的成品和材料（跟左栏同一套规矩；同步的，任务窗数文件用）
export function listFolder(folder) {
  if (!folder) return { done: [], material: [] }
  const entries = [...hideOwn(folder, filesIn(folder)), ...filesIn(join(folder, RECEIVED)).map((one) => ({ ...one, material: true }))]
  for (const path of movedOf(folder)) entries.push({ name: basename(path), path, mtime: 0, material: true, original: true })
  return shaped(entries)
}
