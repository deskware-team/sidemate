// 拖进来的东西：正好一个文件夹就装文件夹，否则收下文件、文件夹拆成它第一层的文件。
// 纯算：给什么路径，得出「文件夹」还是「哪些文件」。文件后缀、是不是文件夹也在这儿。
// 顺手看出哪几份收不下（类型不认、单份太大）：挂小签时就灰着写原因，不等发出去才悄悄丢掉。
// 文件夹里收不下的（类型不认、子文件夹）不挂小签，记在 skip 里（路径不在 files 里），挂小签时输入框上方说一句。

import { lstatSync, readdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import { MAX_FILE_BYTES } from '../workspace/index.mjs'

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
// 子文件夹里有几份（数到上限就停：掉线的网络盘、很深的目录别数太久）
const COUNT_MAX = 1000
function countFiles(dir) {
  let count = 0
  const stack = [dir]
  while (stack.length && count < COUNT_MAX) {
    const here = stack.pop()
    let names = []
    try { names = readdirSync(here, { withFileTypes: true }) } catch { continue }
    for (const one of names) {
      if (one.isDirectory()) stack.push(join(here, one.name))
      else if (one.isFile()) count += 1
    }
  }
  return Math.min(count, COUNT_MAX)
}

// 一个文件夹第一层：认得的文件（按认得的扩展名筛，按名字排）收下；
// 收不下的记在 left 里：类型不认的记 'type'，子文件夹记 'subfolder:<里面几份>'（空的子文件夹不说）。
// 没给认得的类型（老的调用方）：一份也不收、也不说
export function folderOf(dir, extensions = []) {
  const ok = new Set(Array.isArray(extensions) ? extensions : [])
  const files = []
  const left = {}
  let names = []
  try { names = readdirSync(dir).sort((a, b) => a.localeCompare(b, 'zh')) } catch { return { files, left } }
  for (const name of names) {
    if (name.startsWith('.') || name.startsWith('~') || NOISE.test(name) || !ok.size) continue
    const path = join(dir, name)
    const kind = kindOf(path)
    if (kind === 'file' && ok.has(extOf(name))) files.push(path)
    else if (kind === 'file') left[path] = 'type'
    else if (kind === 'dir') {
      const count = countFiles(path)
      if (count) left[path] = `subfolder:${count}`
    }
  }
  return { files, left }
}

// 收不下的那几份：path → 'type'（类型不认，没扩展名也算）/ 'big'（单份超过上限）。
// 没给认得的类型（老的调用方）就只看大小
function skipsOf(files, extensions, maxBytes) {
  const ok = new Set(Array.isArray(extensions) ? extensions : [])
  const out = {}
  for (const path of files) {
    if (ok.size && !ok.has(extOf(path))) out[path] = 'type'
    else if ((statOf(path)?.size ?? 0) > maxBytes) out[path] = 'big'
  }
  return out
}

// 拖放的总口：正好一个文件夹就装文件夹；否则收下文件，跟文件一起拖进来的文件夹跟单拖一个文件夹一样
// 收它第一层认得的文件（原来整个悄悄丢掉，12-09 测试）。
// 返回 { folder, files, skip }（是文件夹）或 { files, skip }（是文件）；什么都收不下、也没什么要说的返回 null。
export function dropFiles(paths, extensions = [], maxBytes = MAX_FILE_BYTES) {
  const list = (Array.isArray(paths) ? paths : []).filter((path) => typeof path === 'string' && path)
  const files = []
  let left = {}
  for (const path of list) {
    const kind = kindOf(path)
    if (kind === 'file') files.push(path)
    if (kind !== 'dir') continue
    const inner = folderOf(path, extensions)
    files.push(...inner.files)
    left = { ...left, ...inner.left }
  }
  const skip = { ...left, ...skipsOf(files, extensions, maxBytes) }
  if (list.length === 1 && kindOf(list[0]) === 'dir') return { folder: list[0], files, skip }
  return files.length || Object.keys(left).length ? { files, skip } : null
}
