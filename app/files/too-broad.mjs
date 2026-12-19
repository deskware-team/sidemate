// 范围太大就不让加（0.5.2）：盘根、系统目录、整个用户目录——范围一宽，找起文件来没完没了，
// 伙伴也会把用户整台电脑翻一遍。检索范围（./scopes.mjs）和伙伴「资料」（app/bots/folders.mjs）两处共用这一份。
// 纯函数：给一个路径，回 true 就是太宽、不给加。纯 node（不引 electron）。

import { homedir } from 'node:os'
import { isAbsolute, relative } from 'node:path'

// 盘根底下那几样系统目录（连它底下的都一样拦）
const SYSTEM_DIRS = new Set(['windows', 'program files', 'program files (x86)', 'programdata'])

// 收拾成一样的样子：斜杠都换成反斜杠、末尾的反斜杠去掉（'C:\' 跟 'C:' 一回事）
function plain(path) {
  return String(path ?? '').trim().replace(/\//g, '\\').replace(/\\+$/, '')
}

// 这个路径太宽了吗：true = 太宽，不给加
export function tooBroad(path, { home = homedir() } = {}) {
  const text = plain(path)
  if (!text) return true
  const parts = text.split('\\')
  // 不是盘符开头（网络共享那些）：不管
  if (!/^[A-Za-z]:$/.test(parts[0])) return false
  // 盘根：'C:'、'C:\'
  if (parts.length === 1) return true
  const rest = parts.slice(1)
  // 系统目录：C:\Windows、C:\Program Files、C:\ProgramData（连它底下的）
  if (SYSTEM_DIRS.has(rest[0].toLowerCase())) return true
  // 整个用户目录：C:\Users，还有底下那一个人的家目录（C:\Users\<用户>）
  if (rest[0].toLowerCase() === 'users' && rest.length <= 2) return true
  // 用户自己的家目录（还有它的上头）
  const mine = plain(home)
  if (mine) {
    if (text.toLowerCase() === mine.toLowerCase()) return true
    const rel = relative(text, mine)
    if (rel && !rel.startsWith('..') && !isAbsolute(rel)) return true
  }
  return false
}
