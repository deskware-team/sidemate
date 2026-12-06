// 拖进来的东西：正好一个文件夹就装文件夹，否则只留普通文件。
// 纯算：给什么路径，得出「文件夹」还是「哪些文件」。文件后缀、是不是文件夹也在这儿。
// 顺手看出哪几份收不下（类型不认、单份太大）：挂小签时就灰着写原因，不等发出去才悄悄丢掉。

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

// 一个文件夹里有哪些认得的文件（按认得的扩展名筛，按名字排）
export function folderFiles(dir, extensions = []) {
  const ok = new Set(Array.isArray(extensions) ? extensions : [])
  try {
    return readdirSync(dir)
      .filter((name) => !name.startsWith('.') && !name.startsWith('~') && ok.has(extOf(name)))
      .sort((a, b) => a.localeCompare(b, 'zh'))
      .map((name) => join(dir, name))
      .filter((path) => kindOf(path) === 'file')
  } catch {
    return []
  }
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

// 拖放的总口：正好一个文件夹就装文件夹，否则只留普通文件。
// 返回 { folder, files, skip }（是文件夹）或 { files, skip }（是文件）；一个也不是就返回 null。
export function dropFiles(paths, extensions = [], maxBytes = MAX_FILE_BYTES) {
  const list = (Array.isArray(paths) ? paths : []).filter((path) => typeof path === 'string' && path)
  if (list.length === 1 && kindOf(list[0]) === 'dir') {
    const folder = list[0]
    const files = folderFiles(folder, extensions)
    return { folder, files, skip: skipsOf(files, extensions, maxBytes) }
  }
  const files = list.filter((path) => kindOf(path) === 'file')
  return files.length ? { files, skip: skipsOf(files, extensions, maxBytes) } : null
}
