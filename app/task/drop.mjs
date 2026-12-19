// 拖进来的东西：正好一个文件夹就装文件夹，否则收下文件、文件夹拆成它第一层的东西（文件和子文件夹）。
// 纯算：给什么路径，得出「文件夹」还是「哪些文件」。文件后缀、是不是文件夹也在这儿。
// 12-15 审：不做输入限制（照 dsh / OpenClaw）——什么类型、多大都收，子文件夹也收（拷的时候整棵拷，app/workspace），
// 读不读得了交给模型自己的工具；原来「类型不认、单份太大、子文件夹只数不收」那几样都不再拦、也不再说。

import { lstatSync, readdirSync } from 'node:fs'
import { basename, join } from 'node:path'

// 文件后缀（小写，带点）：.docx / .pdf
export const extOf = (path) => {
  const name = basename(String(path))
  const i = name.lastIndexOf('.')
  return i > 0 ? name.slice(i).toLowerCase() : ''
}

const statOf = (path) => {
  try {
    return lstatSync(path)
  } catch {
    return null
  }
}

// 是文件还是文件夹；链接和不存在的一律不算
export const kindOf = (path) => {
  const st = statOf(path)
  return !st ? '' : st.isDirectory() ? 'dir' : st.isFile() ? 'file' : ''
}

// 系统自己放的那几份：不收也不说
const NOISE = /^(desktop\.ini|thumbs\.db)$/i

// 一个文件夹第一层：文件和子文件夹都收（按名字排）；点开头的、~ 开头的（Word 开着时的临时文件）、系统文件不收
export function folderOf(dir) {
  const files = []
  let names = []
  try { names = readdirSync(dir).sort((a, b) => a.localeCompare(b, 'zh')) } catch { return { files } }
  for (const name of names) {
    if (name.startsWith('.') || name.startsWith('~') || NOISE.test(name)) continue
    const path = join(dir, name)
    if (kindOf(path)) files.push(path)
  }
  return { files }
}

// 拖放的总口：正好一个文件夹就装文件夹；否则收下文件，跟文件一起拖进来的文件夹整个收下（拷的时候整棵拷）。
// 返回 { folder, files, skip }（是文件夹）或 { files, skip }（是文件）；什么都收不下返回 null。skip 留着给调用方（12-15 起总是空的）
export function dropFiles(paths) {
  const list = (Array.isArray(paths) ? paths : []).filter((path) => typeof path === 'string' && path)
  if (list.length === 1 && kindOf(list[0]) === 'dir') return { folder: list[0], files: folderOf(list[0]).files, skip: {} }
  const files = list.filter((path) => kindOf(path))
  return files.length ? { files, skip: {} } : null
}
