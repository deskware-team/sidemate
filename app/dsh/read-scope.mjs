// 读范围（0.5.2）：伙伴的文件类工具（dsh 的 read / read_image / glob / grep / office 那几个、
// 桌伴自己的 read_document）只能读「给了它的地方」，别处一律拒。
// 这里是纯函数：readRoots 把允许的根收齐（去重、规范化），canRead 判一条路径在不在里面。
// 文件系统只碰「真实路径」和「列用户目录」两处，默认实现在这儿、都从参数传进来（测试换成假的）。
// 这份源码会被原样嵌进 bot-scope 插件（app/dsh/bot-scope-plugin.mjs 生成插件时读它），
// 所以只能 import node: 的内置模块，别往这儿引 app 里别的东西。

import { existsSync, readdirSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'

// 伙伴自己文件夹根上允许读的单个文件：记忆、带路、规矩、名片、给的文件夹名单
//（规矩、名片写是锁着的，读照给——模型要照自己的规矩做事）
const HOME_FILES = Object.freeze(['MEMORY.md', 'BOOTSTRAP.md', 'AGENTS.md', 'IDENTITY.md', 'FOLDERS.md'])
// 伙伴自己文件夹里整棵能读的目录：每天的记录、定时任务自己记的、桌伴替它记的（对话记录、留的版本——
// 规矩里明摆着让它去 ../.sidemate/archive/、../.sidemate/versions/ 里找旧东西）
const HOME_DIRS = Object.freeze(['memory', 'routines', '.sidemate'])

// 一律不许读的文件名：放行清单在伙伴目录里，模型不能读自己的放行记录（名字照 app/task/grants.mjs 的两个清单）
// 别的伙伴的也一样（下面 peers 那几处里有它们的 grants.json，照名字扣）
export const READ_DENY = Object.freeze(['grants.json', 'grants-once.json'])

// 别的伙伴（12-16 用户：照 OpenClaw，伙伴之间能互相看）：它的资料（files）、记忆、规矩名片、对话记录——
// 跟自己文件夹里能读的是同一套（HOME_FILES、HOME_DIRS）。只给读：写别的伙伴的文件夹照旧拦（bot-scope 插件的改闸）。
// 名字照 app/bots/index.mjs（BOT_ID_RE、REMOVED_MARK、WORK_DIR）：这份源码要嵌进插件，不能 import 它
const PEER_ID = /^[a-z0-9][a-z0-9-]{0,31}$/
const PEER_REMOVED = '.removed'
const PEER_WORK = 'files'

// bots 文件夹里除了自己的别的伙伴（删掉的不算：用户删了的伙伴不该再被翻出来）
export function peerHomes(botsDir, ownHome = '', { list = readdirSync, exists = existsSync } = {}) {
  const base = String(botsDir ?? '')
  if (!base || !isAbsolute(base)) return []
  const own = String(ownHome ?? '') ? resolve(String(ownHome)).toLowerCase() : ''
  let names = []
  try { names = list(base, { withFileTypes: true }) } catch { return [] }
  const out = []
  for (const one of names) {
    const name = typeof one === 'string' ? one : one?.name
    if (typeof one !== 'string' && typeof one?.isDirectory === 'function' && !one.isDirectory()) continue
    if (!PEER_ID.test(String(name ?? ''))) continue
    const home = join(base, name)
    if (home.toLowerCase() === own || exists(join(home, PEER_REMOVED))) continue
    out.push(home)
  }
  return out
}

// 真实路径：目标实际指向哪儿（防目录联接/符号链接绕过）。目标还不存在时，从它往上找第一个
// 已经存在的祖先、对它 realpath，把剩下那段拼回去——新建的文件也判得了
export function realPath(p) {
  const abs = resolve(p)
  let cur = abs
  const rest = []
  for (;;) {
    try {
      const r = realpathSync.native(cur)
      return rest.length ? join(r, ...rest) : r
    } catch {
      const parent = dirname(cur)
      if (parent === cur) return abs
      rest.unshift(basename(cur))
      cur = parent
    }
  }
}

// 一个路径在不在 dir 下面（含 dir 自己；不分大小写）。dir 是单个文件时只有正好是它才算
export function underPath(p, dir) {
  const rel = relative(resolve(String(dir ?? '')).toLowerCase(), resolve(String(p ?? '')).toLowerCase())
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

// 允许读的根清单：目录是整棵子树，单个文件（共用的 USER.md、随包的说明）也算一个根。
// 去重（不分大小写、不分斜杠方向）、规范化（resolve + 真实路径）；不是绝对路径的不要（调用方给的都是绝对的）。
// toolRoots：桌伴自己的工具在数据根里落的两处（随包 Python 的联接、office-kit 的临时输出）——
// 命令闸和记录保护也把这两处当「给了的」，根从这儿走一份
// peers：别的伙伴的文件夹（peerHomes 列的），各给 files 和跟自己一样那几处
export function readRoots({ workspace, botHome, sharedFiles, folders, findScopes, appRoots, tempRoot, toolRoots, peers } = {}, { real = realPath } = {}) {
  const out = []
  const seen = new Set()
  const add = (raw) => {
    if (typeof raw !== 'string' || raw.trim() === '' || !isAbsolute(raw)) return
    const one = real(raw)
    const key = one.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    out.push(one)
  }
  add(workspace)
  if (typeof botHome === 'string' && botHome !== '') {
    for (const name of HOME_FILES) add(join(botHome, name))
    for (const name of HOME_DIRS) add(join(botHome, name))
  }
  for (const home of Array.isArray(peers) ? peers : []) {
    if (typeof home !== 'string' || home === '' || !isAbsolute(home)) continue
    add(join(home, PEER_WORK))
    for (const name of HOME_FILES) add(join(home, name))
    for (const name of HOME_DIRS) add(join(home, name))
  }
  for (const list of [sharedFiles, folders, findScopes, appRoots, toolRoots]) {
    for (const one of Array.isArray(list) ? list : []) add(one)
  }
  add(tempRoot)
  return out
}

// 这条路径能不能读：先 resolve + 真实路径规范化（防 ..\ 穿越、目录联接绕过），大小写不分、
// 反斜杠正斜杠都认（resolve 本来就认）；deny 是精确不许读的文件名（grants.json 这类放行清单，也不分大小写）；
// exclude 是撤销过的文件夹（撤销名单，app/bots/folders.mjs）：优先于所有给了的地方——检索范围盖着它也读不到
//（撤销了桌面下的文件夹，默认范围里的桌面还盖着，不先判它下一轮照样读得到）
export function canRead(path, roots, { deny = [], exclude = [] } = {}) {
  const target = realPath(String(path ?? ''))
  const low = target.toLowerCase()
  const names = new Set((Array.isArray(deny) ? deny : []).map((one) => String(one).toLowerCase()))
  if (names.has(basename(low))) return false
  for (const one of Array.isArray(exclude) ? exclude : []) {
    if (typeof one !== 'string' || one.trim() === '' || !isAbsolute(one)) continue
    if (underPath(target, realPath(one))) return false
  }
  for (const root of Array.isArray(roots) ? roots : []) {
    if (typeof root !== 'string' || root === '') continue
    if (underPath(target, root)) return true
  }
  return false
}

// 检索范围的默认三个（文档、桌面、下载）大概在哪儿：主进程能问 Electron 拿真实位置，
// 这里（dsh 进程、纯 node）问不到，照常见位置认：用户目录下的常规名，加上 OneDrive 目录里的那三个
//（「文档」常被 OneDrive 挪过去）。用户在设置里动过一次范围就存了盘、每次现读，不再靠这份猜
export function defaultScopeDirs(home, { list = readdirSync } = {}) {
  const base = String(home ?? '')
  const places = ['Documents', 'Desktop', 'Downloads']
  const out = places.map((one) => join(base, one))
  try {
    for (const name of list(base)) {
      if (!/^onedrive/i.test(String(name))) continue
      for (const one of places) out.push(join(base, String(name), one))
    }
  } catch { /* 用户目录列不了：就只用常规那三个 */ }
  return out
}
