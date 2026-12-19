// 伙伴写到自己「资料」外面的文件（12-16 用户：定时任务把摘要写回「收件」，资料列表里看不到）。
// 资料列表原来只列 files\ 里的；写到外面的（用户点过「本次允许 / 始终允许」，或者后台照「始终允许」放行的）记一笔，
// 列表里照样列出来，点了打开原处那份。
// 记在伙伴自己的 .sidemate\made-outside.json（跟对话记录放一起，模型写不到）；最多留 MAX 条，新的在前；
// 读的时候只给还在的普通文件。坏文件当空。只给主进程用。

import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'

export const MADE_OUTSIDE_FILE = 'made-outside.json'
const MAX = 50

const fileOf = (home) => join(String(home ?? ''), '.sidemate', MADE_OUTSIDE_FILE)

function readList(home) {
  try {
    const list = JSON.parse(readFileSync(fileOf(home), 'utf8'))
    return Array.isArray(list) ? list.filter((one) => one && typeof one.path === 'string' && one.path) : []
  } catch {
    return []
  }
}

// 这一步写了 path（模型给的，可能是相对路径：按 workspace 算）。在 workspace 里面的不记（资料列表本来就列）
export function noteWrote(home, workspace, path, { now = Date.now() } = {}) {
  const given = typeof path === 'string' ? path.trim() : ''
  if (!home || !given) return false
  const full = resolve(String(workspace || '.'), given)
  const rel = workspace ? relative(resolve(workspace), full) : '..'
  if (rel && !rel.startsWith('..') && !isAbsolute(rel)) return false
  const key = full.toLowerCase()
  const list = [{ path: full, at: now }, ...readList(home).filter((one) => one.path.toLowerCase() !== key)].slice(0, MAX)
  try {
    mkdirSync(dirname(fileOf(home)), { recursive: true })
    writeFileSync(fileOf(home), `${JSON.stringify(list, null, 2)}\n`, 'utf8')
    return true
  } catch {
    return false
  }
}

// 资料列表要的样子（跟 app/bots/materials.mjs 的 filesIn 一样）：还在的普通文件，at 用文件的修改时间
export function readMadeOutside(home) {
  const out = []
  for (const one of readList(home)) {
    if (!existsSync(one.path)) continue
    let st = null
    try { st = lstatSync(one.path) } catch { continue }
    if (!st.isFile() || st.isSymbolicLink()) continue
    out.push({ name: basename(one.path), path: one.path, at: st.mtimeMs, size: st.size, outside: true })
  }
  return out
}
