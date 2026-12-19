// 「找文件的范围」（0.5.1，11-26 定）：用户在设置「能力」里定的几个文件夹，默认文档、桌面、下载。
// 找文件的工具（./find.mjs）只在这几个文件夹（加上那个伙伴的参考文件夹）里找，不在里面的找不到。
// 存在 ability.json 的 findScopes 字段（跟「允许访问本地网络」同一份文件，别的字段原样留着）。
// 没存过（null）就用默认那三个；存过（哪怕全删光了）就照存的。默认那三个的真实位置由壳给（文档、桌面可能被挪到 OneDrive）。
// 纯 node（不引 electron）。

import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { tooBroad } from './too-broad.mjs'

// 最多几个（再多查询拼出来太长，用户自己也管不过来）
export const SCOPES_MAX = 12

// 末尾的反斜杠去掉再比：'C:\' 跟 'C:' 一回事，不然拼上下一个反斜杠就对不上
const key = (path) => resolve(path).toLowerCase().replace(/[\\/]+$/, '')

function readWhole(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function writeWhole(file, raw) {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  writeFileSync(tmp, `${JSON.stringify(raw, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  renameSync(tmp, file)
}

// 去掉不像样的、重复的
function clean(list) {
  const seen = new Set()
  const out = []
  for (const one of Array.isArray(list) ? list : []) {
    const path = typeof one === 'string' ? one : one?.path
    if (typeof path !== 'string' || !isAbsolute(path) || seen.has(key(path))) continue
    seen.add(key(path))
    out.push(resolve(path))
  }
  return out.slice(0, SCOPES_MAX)
}

// 现在的范围：[路径]。defaults 是壳给的默认三个（文档、桌面、下载的真实位置）
export function loadFindScopes(file, defaults = []) {
  const raw = readWhole(file)
  return Array.isArray(raw.findScopes) ? clean(raw.findScopes) : clean(defaults)
}

// 记下整份（加、删都走这里）；回记下以后的那份
export function saveFindScopes(file, list) {
  const raw = readWhole(file)
  raw.findScopes = clean(list)
  writeWhole(file, raw)
  return raw.findScopes
}

// 加一个：要是个真的文件夹；已经在里面（或者在里面某个文件夹底下）就不重复加。回 { ok, list } / { ok: false, why }
export function addFindScope(file, path, defaults = []) {
  const list = loadFindScopes(file, defaults)
  const target = typeof path === 'string' && isAbsolute(path) ? resolve(path) : ''
  if (!target) return { ok: false, why: 'findScope.notFolder', list }
  // 盘根、系统目录、整个用户目录：太宽了，不给加
  if (tooBroad(target)) return { ok: false, why: 'common.tooBroad', list }
  try { if (!statSync(target).isDirectory()) return { ok: false, why: 'findScope.notFolder', list } } catch { return { ok: false, why: 'findScope.notFolder', list } }
  if (list.some((one) => key(target) === key(one) || key(target).startsWith(`${key(one)}\\`))) return { ok: true, list }
  if (list.length >= SCOPES_MAX) return { ok: false, why: 'findScope.tooMany', list }
  return { ok: true, list: saveFindScopes(file, [...list, target]) }
}

// 恢复默认：范围回到默认那几个（文档、桌面、下载的真实位置）
export function resetFindScopes(file, defaults = []) {
  return saveFindScopes(file, defaults)
}

// 删一个
export function removeFindScope(file, path, defaults = []) {
  const list = loadFindScopes(file, defaults)
  return saveFindScopes(file, list.filter((one) => key(one) !== key(String(path ?? ''))))
}

// 界面上的一行：短名（默认那三个用「文档」「桌面」「下载」，别的用文件夹名）+ 全路径
export function scopeRows(list, names = {}) {
  return (Array.isArray(list) ? list : []).map((path) => ({ path, name: names[key(path)] || basename(path) || path }))
}

// 默认那三个：getPath 是 Electron 的 app.getPath（文档、桌面可能被挪到 OneDrive，以它为准）。
// 回 { paths: [路径], names: { 小写路径: 名字 } }；labels 是 { documents, desktop, downloads } 三个名字
export const DEFAULT_PLACES = Object.freeze(['documents', 'desktop', 'downloads'])
// Electron 问不到时（用户目录被挪走、环境变量改过）退回用户目录下的常规名字
const PLAIN = Object.freeze({ documents: 'Documents', desktop: 'Desktop', downloads: 'Downloads' })
export function placePath(getPath, place, home = homedir()) {
  let path = ''
  try { path = String(getPath(place) || '') } catch { path = '' }
  if (path && isAbsolute(path)) return resolve(path)
  return PLAIN[place] && home ? join(home, PLAIN[place]) : ''
}
export function defaultScopes(getPath, labels = {}, home = homedir()) {
  const paths = []
  const names = {}
  for (const place of DEFAULT_PLACES) {
    const path = placePath(getPath, place, home)
    if (!path) continue
    paths.push(resolve(path))
    if (labels[place]) names[key(path)] = labels[place]
  }
  return { paths, names }
}
