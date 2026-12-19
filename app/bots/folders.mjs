// 给伙伴一个文件夹（0.5.1）：照 CopilotKit/OpenBot（MIT）的「Folders on this computer」——
//   用户在系统的选文件夹框里自己点（伙伴不能给自己加）；只读，改之前问；能看哪些在右边「资料」顶上，随时收回。
//   跟 OpenBot 不一样的一处：重启以后还记得（桌伴是一个人的电脑，卡上 12-02 定的）。
// 记在哪：伙伴文件夹的 .sidemate\folders.json（模型改不了，app/task/grants.mjs 的 touchesRecords 拦着）。
// 伙伴怎么知道：桌伴在伙伴文件夹根上写一份 FOLDERS.md，dsh 每次发请求前都重读（app/dsh/bots.patch.yml 的候选名单），
//   选了、收回了下一句就对得上；一个都没有就删掉这份。FOLDERS.md 也在模型改不了的那一块（不在 touchesRecords 放行的几样里）。
// 读这件事 dsh 本来就不拦（它的沙箱只管写，deepseek-ai/deepseek-harness#11696），所以这里做的是「用户选、伙伴知道、改之前问」：
//   写进这几个文件夹照旧被沙箱拦下、弹权限卡问用户。
// 纯 node（不引 electron）：弹选文件夹框由壳给 pick。

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { t } from '../copy/copy.mjs'
import { tooBroad } from '../files/too-broad.mjs'

export const FOLDERS_FILE = 'FOLDERS.md'
const STORE = join('.sidemate', 'folders.json')
// 撤销过的名单（12-14 测试报告 P1-4）：检索范围（默认的文档、桌面、下载）盖着撤销的那个文件夹，
// 不记下来的话下一轮照样读得到。跟 folders.json 放一起（.sidemate\，模型写不到）；重新加回时去掉。
// 读、找文件两道闸都拿它扣（app/dsh/read-scope.mjs、app/files/find.mjs；命令那道闸删了，0.5.2 复审）
const OUT = join('.sidemate', 'folders-out.json')
// 一个伙伴最多挂几个（OpenBot 没写上限；多了 FOLDERS.md 太长、用户自己也记不住）
export const FOLDERS_MAX = 8

// 末尾的反斜杠去掉再比：'C:\' 跟 'C:' 一回事，不然拼上下一个反斜杠就对不上（盘根就匹配不上数据根了）
const key = (path) => resolve(path).toLowerCase().replace(/[\\/]+$/, '')

function writeAtomic(path, text) {
  mkdirSync(join(path, '..'), { recursive: true })
  const tmp = `${path}.tmp`
  writeFileSync(tmp, text, 'utf8')
  renameSync(tmp, path)
}

// 这个伙伴能看的文件夹：[{ path, at }]。读不了、不像样的条目都当没有；同一个文件夹只留一条
export function readFolders(botDir) {
  let list = []
  try { list = JSON.parse(readFileSync(join(botDir, STORE), 'utf8')) } catch { return [] }
  if (!Array.isArray(list)) return []
  const seen = new Set()
  return list.filter((one) => {
    if (!one || typeof one.path !== 'string' || !isAbsolute(one.path) || seen.has(key(one.path))) return false
    seen.add(key(one.path))
    return true
  }).map((one) => ({ path: resolve(one.path), at: Number(one.at) || 0 }))
}

// FOLDERS.md 的全文：一个都没有回空串（文件删掉）
export function foldersNote(list) {
  if (!list.length) return ''
  const rules = t('folders.noteRules').split('\n').filter(Boolean)
  return [`# ${t('folders.noteTitle')}`, '', t('folders.noteIntro'), '', ...list.map((one) => `- ${one.path}`), '', t('folders.noteRulesHead'), ...rules.map((line) => `- ${line}`), ''].join('\n')
}

function save(botDir, list) {
  writeAtomic(join(botDir, STORE), `${JSON.stringify(list, null, 2)}\n`)
  const note = join(botDir, FOLDERS_FILE)
  const text = foldersNote(list)
  if (text) writeAtomic(note, text)
  else rmSync(note, { force: true })
}

// 收回过的（撤销名单）：[{path, at}]。读不了、不像样的条目都当没有；同一条只留一个
export function readFolderOuts(botDir) {
  let list = []
  try { list = JSON.parse(readFileSync(join(botDir, OUT), 'utf8')) } catch { return [] }
  if (!Array.isArray(list)) return []
  const seen = new Set()
  return list.filter((one) => {
    if (!one || typeof one.path !== 'string' || !isAbsolute(one.path) || seen.has(key(one.path))) return false
    seen.add(key(one.path))
    return true
  }).map((one) => ({ path: resolve(one.path), at: Number(one.at) || 0 }))
}

function saveOuts(botDir, list) {
  const file = join(botDir, OUT)
  if (list.length) writeAtomic(file, `${JSON.stringify(list, null, 2)}\n`)
  else rmSync(file, { force: true })
}

// 加一个（用户在选文件夹框里点的）：要是个真的文件夹；不能是伙伴自己的文件夹、桌伴的数据根（那些本来就看得见或者不该给）。
// 回 { ok, list, path } 或 { ok: false, why }（why 是文案键）
export function addFolder(botDir, path, { root = '', now = Date.now() } = {}) {
  const target = typeof path === 'string' && isAbsolute(path) ? resolve(path) : ''
  if (!target) return { ok: false, why: 'folders.notFolder' }
  // 盘根、系统目录、整个用户目录：太宽了，不给加
  if (tooBroad(target)) return { ok: false, why: 'common.tooBroad' }
  try { if (!statSync(target).isDirectory()) return { ok: false, why: 'folders.notFolder' } } catch { return { ok: false, why: 'folders.notFolder' } }
  const inside = (dir) => dir && (key(target) === key(dir) || key(target).startsWith(`${key(dir)}\\`) || key(dir).startsWith(`${key(target)}\\`))
  if (inside(botDir) || inside(root)) return { ok: false, why: 'folders.ownFolder' }
  const list = readFolders(botDir)
  // 重新加回：从撤销名单里去掉（不然检索范围盖着它，三道闸照样扣它）
  const outs = readFolderOuts(botDir)
  const kept = outs.filter((one) => key(one.path) !== key(target))
  if (kept.length !== outs.length) saveOuts(botDir, kept)
  if (list.some((one) => key(one.path) === key(target))) return { ok: true, list, path: target }
  if (list.length >= FOLDERS_MAX) return { ok: false, why: 'folders.tooMany' }
  const next = [...list, { path: target, at: now }]
  save(botDir, next)
  return { ok: true, list: next, path: target }
}

// 收回一个：没有这一条就原样。收回了的记进撤销名单（范围盖着的也读不到、找不着）；
// 重新加回（上面的 addFolder）时从名单里去掉
export function removeFolder(botDir, path) {
  const list = readFolders(botDir)
  const gone = list.find((one) => key(one.path) === key(String(path ?? '')))
  const next = list.filter((one) => key(one.path) !== key(String(path ?? '')))
  if (next.length === list.length) return next
  save(botDir, next)
  const outs = readFolderOuts(botDir)
  if (!outs.some((one) => key(one.path) === key(gone.path))) saveOuts(botDir, [...outs, { path: gone.path, at: Date.now() }])
  return next
}

// 起来时对一遍：folders.json 跟 FOLDERS.md 不一样（手动删过、老版本）就照 folders.json 重写
export function syncFoldersNote(botDir) {
  const text = foldersNote(readFolders(botDir))
  const note = join(botDir, FOLDERS_FILE)
  let now = null
  try { now = readFileSync(note, 'utf8') } catch { now = null }
  if (text && now !== text) writeAtomic(note, text)
  else if (!text && existsSync(note)) rmSync(note, { force: true })
}

// 侧栏那一行要的：短名（文件夹名）+ 全路径（悬停看）
export function folderRows(botDir) {
  return readFolders(botDir).map((one) => ({ path: one.path, name: basename(one.path) || one.path }))
}

// 上一次是哪些文件夹不在了：状态没变不重复记（连着读几遍也只记一行）
const missingFolders = new Map()

// 伙伴能看的文件夹被删了（用户删了、改名了、盘拔了）：只在状态变的时候记一行。
// FOLDERS.md 里那些路径就是 folders.json 里那几条（同一份清单），这里对一遍还在不在。
export function checkFolders(botDir, { log = () => {}, bot = '', exists = existsSync } = {}) {
  const now = new Map()
  for (const one of readFolders(botDir)) {
    if (!exists(one.path)) now.set(key(one.path), one.path)
  }
  const before = missingFolders.get(botDir) || new Map()
  for (const [id, path] of now) {
    if (before.has(id)) continue
    log('folder-failed', { bot: bot || basename(botDir), path })
  }
  missingFolders.set(botDir, now)
  return [...now.values()]
}

// ask_folder 工具：伙伴要看用户电脑上某个文件夹时调，桌伴弹系统的选文件夹框给用户自己点
export function folderTools() {
  return [{
    name: 'ask_folder',
    description: t('folders.toolDesc'),
    inputSchema: {
      type: 'object',
      properties: {
        why: { type: 'string', description: t('folders.whyDesc') },
        hint: { type: 'string', description: t('folders.hintDesc') },
      },
      required: ['why'],
    },
  }]
}

// 叫 ask_folder：弹框是异步的（用户可能要挑一会儿，工具不能一直挂着等），这里马上回话，选好了由 onPicked 另说。
// pick(botId, { why, hint }) 由壳给：弹框、存下、告诉伙伴；一个伙伴同时只开一个框
export function createFolderAsks({ pick }) {
  const open = new Set()
  return {
    tools: folderTools,
    call(botId, name, args) {
      if (name !== 'ask_folder') return { text: t('login.noTool', { name: String(name ?? '') }), isError: true }
      const why = typeof args?.why === 'string' ? [...args.why.trim()].slice(0, 60).join('') : ''
      if (!why) return { text: t('folders.needWhy'), isError: true }
      if (open.has(botId)) return { text: t('folders.already'), isError: true }
      const hint = typeof args?.hint === 'string' && isAbsolute(args.hint.trim()) ? args.hint.trim() : ''
      open.add(botId)
      Promise.resolve().then(() => pick(botId, { why, hint })).catch(() => {}).finally(() => open.delete(botId))
      return { text: t('folders.toolDone') }
    },
  }
}
