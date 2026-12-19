// 伙伴的长期放行（12-10 定，照 OpenClaw：同一类事、同一个文件夹）。
// 权限卡上点「以后这类都允许」记一条，以后同类的申请不弹卡，直接当允许一次回：
//   改文件：{ act: 'change', folder }——文件都在这个文件夹里（正好这一层，不含子文件夹）。
// 只认写文件的工具（write / edit / apply_patch / str_replace_editor）：目标路径是工具参数里带的，不是从命令文字里猜的
//（0.5.2 复审：猜路径的那套删了）。删东西、任务文件夹里的、系统目录、不是伙伴的对话一律不给，每次都问。
// 跑命令的升权不长期放行（照 dsh 的做法）：每条命令问一次、只管那一次，卡上只有「允许一次 / 拒绝」。
// grants.json 里旧的 act: 'run' 条目还照旧能看、能收回（设置 · 能力 · 权限、侧栏「放行过的」），只是不再自动放。
// 记在伙伴自己的目录 bots\<编号>\grants.json：不在 files\ 里，模型写不到，不能自己给自己放行。坏文件当空。
// 卡上点「允许一次」、这件事本来能长期放行的，另记一笔在 grants-once.json（设置 · 能力 · 权限里能改成始终允许、能删）。
// 只给主进程用（引 node:fs），node --test 直接测。

import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, parse, relative, resolve } from 'node:path'
import { key } from './paths.mjs'
import { keepBefore } from './versions.mjs'
import { t } from '../copy/copy.mjs'
import { HOME_DIRS, HOME_FILES } from '../dsh/bot-scope-plugin.mjs'

export const GRANTS_FILE = 'grants.json'
// 允许过一次的（12-10）：同一件事合并成一条（count 次、at 最近一次），最近的在前，最多留 ONCE_MAX 条
export const ONCE_FILE = 'grants-once.json'
export const ONCE_MAX = 50

// 改文件的工具（跟 ./view.mjs 的一样）：目标就是那一个文件；别的（pwsh / bash 这些）是命令类，升权每条都问、不长期放行
export const FILE_TOOLS = new Set(['write', 'edit', 'apply_patch', 'str_replace_editor'])
// 读类工具读没给的地方（12-16 起弹卡问，app/dsh/bot-scope-plugin.mjs）：「始终允许」不记进放行清单，
// 而是把那个文件夹加进任务文件夹（noteAnswer 里的 addFolder），以后读闸自己就放行了。glob / grep 给的就是文件夹
const READ_TOOLS = new Set(['read', 'read_image', 'glob', 'grep', 'office_render', 'office_convert', 'office_recalculate'])
const READ_DIRS = new Set(['glob', 'grep'])
// 「照删除处理」的门槛：写完文件是空的，或者比原来小得太多（原来超过 2 KB 才算「大幅」）
const WIPE_MIN_OLD = 2 * 1024
const SHRINK_RATIO = 0.3
// 运行这些等于什么都能干（命令行、脚本宿主、解释器）：旧数据里运行程序的条目改成始终允许时不给
const SHELLS = new Set(['cmd', 'powershell', 'powershell_ise', 'pwsh', 'wscript', 'cscript', 'mshta', 'rundll32', 'regsvr32', 'bash', 'wsl', 'python', 'pythonw', 'py', 'node'])

// target 在不在 dir 里（含 dir 本身）
function inside(dir, target) {
  if (!dir) return false
  const rel = relative(key(dir), key(target))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

// where：{ workspace, root（桌伴的数据根）, home, env }
function places(where) {
  const env = where.env || process.env
  const home = where.home || homedir()
  const windows = env.SystemRoot || env.windir || 'C:\\Windows'
  return { home, root: where.root || '', windows, deep: [windows, env.ProgramFiles || 'C:\\Program Files', env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', env.ProgramData || 'C:\\ProgramData', join(home, 'AppData'), where.root] }
}

// 改文件的文件夹：盘符根、用户目录本身不给；系统目录、程序目录、AppData、桌伴自己的数据（连子文件夹）不给
function folderOk(folder, at) {
  const k = key(folder)
  if (k === key(parse(k).root) || k === key(at.home)) return false
  return !at.deep.some((dir) => inside(dir, folder))
}

// 运行的程序：命令行、解释器不给；Windows 里的、桌伴自己数据里的（伙伴写得到）不给——旧数据里运行程序的
// 条目改成始终允许时还用这条核（新的升权不长期放行了）
function runOk(program, at) {
  return isAbsolute(program) && !SHELLS.has(parse(program).name.toLowerCase()) && !inside(at.windows, program) && !inside(at.root, program)
}

function changeOf(list, at) {
  const folders = [...new Map(list.map((one) => [key(one), one])).values()]
  return folders.length && folders.every((one) => folderOk(one, at)) ? { act: 'change', folders } : null
}

// 这一回要的是什么（能长期放行的才有）：{ act: 'change', folders } / null。只认写文件的工具——
// 目标路径是工具参数里带的，不是从命令文字里猜的；跑命令的升权照 dsh 的做法每条都问，不长期放行
function wants(perm, where = {}) {
  const p = perm && typeof perm === 'object' ? perm : {}
  const target = typeof p.target === 'string' ? p.target.trim() : ''
  const at = places(where)
  if (READ_TOOLS.has(p.tool) && target) {
    const full = resolve(where.workspace || '.', target)
    const folder = READ_DIRS.has(p.tool) ? full : dirname(full)
    return folderOk(folder, at) ? { act: 'read', folders: [folder] } : null
  }
  if (!FILE_TOOLS.has(p.tool)) return null
  return p.outside === true && target ? changeOf([dirname(resolve(where.workspace || '.', target))], at) : null
}

// 要写的是哪个文件（相对路径按任务文件夹算）
function writePath(perm, where = {}) {
  const p = perm && typeof perm === 'object' ? perm : {}
  const target = typeof p.target === 'string' ? p.target.trim() : ''
  return target ? resolve(where.workspace || '.', target) : ''
}

// 这次写入是不是「照删除处理」：写完文件是空的，或者比原来小得太多。写坏一个大文件跟删掉一样，
// 所以不自动放行：放行过的也照样弹卡问用户。只看 write 工具（别的工具给不了新内容多大）。
function killsFile(perm, where = {}) {
  const p = perm && typeof perm === 'object' ? perm : {}
  if (p.tool !== 'write') return false
  const path = writePath(p, where)
  if (!path) return false
  let old = -1
  try {
    const st = statSync(path)
    if (!st.isFile()) return false
    old = st.size
  } catch { return false } // 没有这个文件：不是清空
  const size = Number(p.size)
  // 知道新内容多大：写完是空的，或者不到原来的三成（原来超过 2 KB 才算「大幅」）
  if (Number.isFinite(size) && size >= 0) return size === 0 || (old > WIPE_MIN_OLD && size < old * SHRINK_RATIO)
  // 拿不到新内容多大：收窄成「已有的大文件整份重写不自动放行」
  return old > WIPE_MIN_OLD
}

// 卡上要写的那个文件的完整路径（相对路径按任务文件夹算）；写之前留一份早先的版本（用户点不点都留）
export function writeTarget(perm, where = {}, { log = () => {} } = {}) {
  const p = perm && typeof perm === 'object' ? perm : {}
  if (!FILE_TOOLS.has(p.tool)) return ''
  const path = writePath(p, where)
  if (path) keepBefore(where.workspace, path, { log })
  return path
}

// 卡上能不能给「以后这类都允许」：改文件要都在同一个文件夹；返回要记的那一条（{ act, folder }），不能就 null。
// 跑命令的升权不长期放行（照 dsh 的做法：每条问一次、只管那一次），卡上没有这个钮
export function grantScope(perm, where = {}) {
  if (killsFile(perm, where)) return null
  const want = wants(perm, where)
  if (!want) return null
  return want.folders.length === 1 ? { act: want.act, folder: want.folders[0] } : null
}

// 那一条做的是什么事（卡上小字、对话里那行淡字、侧栏那一行）：写完整的文件夹 / 程序路径，
// 用户要能看清放行的是哪一份（短名看不出是哪个文件夹）
export function grantWhat(grant) {
  const run = grant?.act === 'run'
  return t(run ? 'perm.grantRun' : 'perm.grantChange', { name: run ? grant.program : grant?.folder || '' })
}

// 桌伴自己的工具在数据根里落的两处（随包 Python 的联接 runtime\dependencies\python——app/dsh/proc.mjs 的
// runtimeCarrier 建的；office-kit 的临时输出 dsh\office-kit\outputs——app/dsh/skill.patch.yml 的 outputDirectory）
// 加 Windows 的字体目录（从 SystemRoot / windir 算，不写死 C:）：这几处不算动记录
const toolRoots = (root, env = process.env) => [join(root, 'runtime', 'dependencies', 'python'), join(root, 'dsh', 'office-kit', 'outputs'), join(env.SystemRoot || env.windir || 'C:\\Windows', 'Fonts')]

// 这一回要动的东西在不在桌伴替伙伴记着的地方（对话记录、留的版本、放行清单、规矩、名片，还有桌伴的设置和密钥）：
// 在就直接拒，不弹卡给用户点（12-10 小周：在卡上点了允许，对话记录就被删了，下一句就出错；OpenClaw 也是这个教训）。
// 桌伴数据根里伙伴该动的只有：自己的 files\（工作区）、根上的记忆（MEMORY.md、BOOTSTRAP.md、memory\、routines\，跟 bot-scope 插件一样）、共用的 USER.md。
// 只看写文件的工具（目标路径是工具参数里带的，不用猜）；跑命令的不再解析命令文字猜路径（0.5.2 复审）——
// 这些记录都在工作区（files\）外面，dsh 的沙箱写不进去；真要动得整条命令申请完全权限，卡上能看到整段命令，用户点了才动。
// 回：'' 没动；'perm.guardedBot' 动的都是别的伙伴的文件夹；'perm.guarded' 别的（对话里那行淡字用这个键）。
// where：{ workspace, root（桌伴数据根）, botHome（bots\<编号>）, env, home }
export function touchesRecords(perm, where = {}) {
  const p = perm && typeof perm === 'object' ? perm : {}
  if (!where.root || !where.botHome) return ''
  if (!FILE_TOOLS.has(p.tool)) return ''
  const target = typeof p.target === 'string' ? p.target : ''
  const workdir = typeof p.workdir === 'string' ? p.workdir : ''
  const base = resolve(where.workspace || where.botHome, workdir)
  const listed = Array.isArray(p.files) ? p.files.filter((one) => typeof one === 'string') : []
  const paths = [...(workdir ? [base] : []), ...listed, ...(target ? [target] : [])].filter(Boolean).map((one) => resolve(base, one))
  const free = [where.workspace, ...[...HOME_FILES, ...HOME_DIRS].map((one) => join(where.botHome, one)), join(where.root, 'USER.md'), ...toolRoots(where.root)].filter(Boolean)
  const hits = paths.filter((one) => inside(where.root, one) && !free.some((dir) => inside(dir, one)))
  if (!hits.length) return ''
  const bots = dirname(where.botHome)
  const other = (one) => inside(bots, one) && !inside(where.botHome, one) && key(one) !== key(join(bots, 'AGENTS.md'))
  return hits.every(other) ? 'perm.guardedBot' : 'perm.guarded'
}

// 后台跑的那一期（定时任务）放不放这一步：没有人能点「允许」，只放这几种——
//   写它自己资料里的（本来不申请就能写，模型多带了一句升权，12-16 x10b）；
//   写它这条定时任务自己的记录（routines\<id>\ 下，比如新闻的「已报清单」reported.md：它本来就能改，
//     12-17 用户：两条新闻每天都被拒、来信叫用户「回对话说一声」——这一步根本不该问人）；
//   用户点过「始终允许」的同一类事（12-15 x7d）。动桌伴替伙伴记着的（对话记录、放行清单……）一律不放。
// 只认写文件的工具：跑命令的（pwsh / bash……）target 是整段命令文字、不是路径，一律不放（：
// 原来把命令文字当相对路径拼进资料里，算成「写在资料里」放行了，命令写到了外面）。
// 回 { ok, outside }：outside 是放行了、而且写在资料外面的那个完整路径（盯文件夹那头要认出伙伴自己写回去的）
export function backgroundAllows(perm, { workspace, root, botHome, routineId = '', log } = {}) {
  if (!FILE_TOOLS.has(perm?.tool) || !workspace) return { ok: false, outside: '' }
  const where = { workspace, root, botHome }
  const target = typeof perm.target === 'string' && perm.target.trim() ? resolve(workspace, perm.target.trim()) : ''
  const under = (dir) => Boolean(target) && inside(dir, target)
  const inWork = under(workspace)
  const ownRecord = Boolean(routineId) && Boolean(botHome) && under(join(botHome, 'routines', routineId))
  const ok = !touchesRecords(perm, where) && (inWork || ownRecord || Boolean(useGrant(botHome, perm, where, { log })))
  return { ok, outside: ok && target && !inWork ? target : '' }
}

// 拦下以后插给模型的那句（harness 的 bots.guardRecords / guardBot）：kind 是 touchesRecords 回的键
export const guardTell = (kind) => t(kind === 'perm.guardedBot' ? 'bots.guardBot' : 'bots.guardRecords')

// 一条像样的：有编号，改文件带文件夹；旧的运行程序条目（不再自动放）也还认，能看、能收回
const scoped = (one) => Boolean(one) && (one.act === 'run' ? typeof one.program === 'string' && one.program !== '' : one.act === 'change' && typeof one.folder === 'string' && one.folder !== '')
const target = (one) => (one.act === 'run' ? { program: one.program } : { folder: one.folder })
const same = (one, scope) => one.act === scope.act && (one.act === 'run' ? key(one.program) === key(scope.program) : key(one.folder) === key(scope.folder))
const newId = (head, now) => `${head}-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`

// 读一份清单：读不了、不是数组、条目不像样的都当没有
function readList(dir, file) {
  let list = []
  if (!dir) return []
  try { list = JSON.parse(readFileSync(join(dir, file), 'utf8')) } catch { return [] }
  return Array.isArray(list) ? list.filter((one) => scoped(one) && typeof one.id === 'string' && one.id) : []
}

function writeList(dir, file, list) {
  mkdirSync(dir, { recursive: true })
  const path = join(dir, file)
  writeFileSync(`${path}.tmp`, `${JSON.stringify(list, null, 2)}\n`)
  renameSync(`${path}.tmp`, path)
}

// 放行清单
export function readGrants(dir) {
  return readList(dir, GRANTS_FILE).map((one) => ({ id: one.id, act: one.act, ...target(one), at: Number(one.at) || 0, uses: Number(one.uses) || 0 }))
}

const writeGrants = (dir, list) => writeList(dir, GRANTS_FILE, list)

// 记一条（已经有一样的就不重记）：返回那一条，记不上返回 null
export function addGrant(dir, scope, { now = Date.now(), log = () => {} } = {}) {
  if (!dir || !scoped(scope)) return null
  try {
    const list = readGrants(dir)
    const have = list.find((one) => same(one, scope))
    if (have) return have
    const one = { id: newId('g', now), act: scope.act, ...target(scope), at: now, uses: 0 }
    writeGrants(dir, [...list, one])
    return one
  } catch (error) {
    log('grant-failed', { error: error?.message || '' })
    return null
  }
}

// 允许过一次的：{ id, act, folder / program, at（最近一次）, count（点过几次） }，最近的在前
export function readOnce(dir) {
  return readList(dir, ONCE_FILE).map((one) => ({ id: one.id, act: one.act, ...target(one), at: Number(one.at) || 0, count: Math.max(1, Number(one.count) || 1) }))
}

// 记一笔「允许一次」：同一件事合并（count + 1、挪到最前），超过 ONCE_MAX 条丢最老的；返回那一条，记不上返回 null
export function noteOnce(dir, scope, { now = Date.now(), log = () => {} } = {}) {
  if (!dir || !scoped(scope)) return null
  try {
    const list = readOnce(dir)
    const have = list.find((one) => same(one, scope))
    const one = { id: have?.id || newId('o', now), act: scope.act, ...target(scope), at: now, count: (have?.count || 0) + 1 }
    writeList(dir, ONCE_FILE, [one, ...list.filter((other) => other !== have)].slice(0, ONCE_MAX))
    return one
  } catch (error) {
    log('grant-failed', { error: error?.message || '' })
    return null
  }
}

// 删掉允许过一次的那几条（pick 挑中的）：删到了返回 true
function dropOnce(dir, pick, log) {
  const list = readOnce(dir)
  const next = list.filter((one) => !pick(one))
  if (next.length === list.length) return false
  try { writeList(dir, ONCE_FILE, next) } catch (error) { log('grant-failed', { error: error?.message || '' }); return false }
  return true
}

// 设置里「删除记录」
export function forgetOnce(dir, id, { log = () => {} } = {}) {
  return Boolean(dir && id) && dropOnce(dir, (one) => one.id === id, log)
}

// 设置里「改成始终允许」：文件是用户能手改的，照卡上的规矩再核一遍（系统目录、命令行不给）；
// 记进放行清单、这一笔收掉，返回放行清单里那一条，不给或记不上返回 null。where：{ root（桌伴数据根）, home, env }
export function keepOnce(dir, id, where = {}, { now = Date.now(), log = () => {} } = {}) {
  const one = dir && id ? readOnce(dir).find((each) => each.id === id) : null
  const at = places(where)
  if (!one || !(one.act === 'run' ? runOk(one.program, at) : isAbsolute(one.folder) && folderOk(one.folder, at))) return null
  const kept = addGrant(dir, one, { now, log })
  if (kept) dropOnce(dir, (each) => same(each, one), log)
  return kept
}

// 卡上点了（会话那头只调这一个；scope 是卡上带的那一条 grantScope，没有就不记）：
// 以后这类都允许 → 放行清单记一条、允许过一次的同一件事收掉；允许一次 → 记一笔；拒绝不记
export function noteAnswer(dir, scope, decision, options = {}) {
  if (!scope) return null
  // 读的那种：「始终允许」把文件夹加进任务文件夹（options.addFolder，会话那头给）；允许一次、拒绝都不记
  if (scope.act === 'read') return decision === 'always' && typeof options.addFolder === 'function' ? options.addFolder(scope.folder) : null
  if (decision === 'once') return noteOnce(dir, scope, options)
  if (decision !== 'always') return null
  const kept = addGrant(dir, scope, options)
  if (kept) dropOnce(dir, (one) => same(one, scope), options.log || (() => {}))
  return kept
}

// 设置窗里收回、改成始终允许以后叫一声：任务窗侧栏开着就重画（侧栏每次画都现读 grants.json，./run.mjs）
const watchers = new Set()
export function watchGrants(fn) {
  watchers.add(fn)
  return () => watchers.delete(fn)
}
export function grantsChanged() {
  for (const fn of [...watchers]) {
    try { fn() } catch { /* 一个窗画不出来，不挡别的 */ }
  }
}

// 来了一个权限申请：对一下放行清单。改文件要每个文件的文件夹都正好是某一条的 folder（写文件的工具，
// 目标路径是工具参数里带的）。对得上：用到的那几条 uses + 1，返回第一条；对不上返回 null（照常弹卡）。
// 跑命令的升权不吃放行清单：每条都问（照 dsh 的审批，每次只管这一次）
export function useGrant(dir, perm, where = {}, { log = () => {} } = {}) {
  if (killsFile(perm, where)) return null
  const want = dir ? wants(perm, where) : null
  if (!want || want.act === 'read') return null // 读的那种不吃放行清单：加进任务文件夹以后读闸自己就放行了
  const list = readGrants(dir)
  const scopes = want.folders.map((folder) => ({ act: 'change', folder }))
  const hits = scopes.map((scope) => list.find((one) => same(one, scope)))
  if (!hits.every(Boolean)) return null
  const used = new Set(hits.map((one) => one.id))
  const next = list.map((one) => (used.has(one.id) ? { ...one, uses: one.uses + 1 } : one))
  try { writeGrants(dir, next) } catch (error) { log('grant-failed', { error: error?.message || '' }) }
  return next.find((one) => one.id === hits[0].id)
}

// 侧栏、设置里点了「收回」：删掉那一条；删到了返回 true
export function revokeGrant(dir, id, { log = () => {} } = {}) {
  const list = readGrants(dir)
  if (!dir || !id) return false
  const next = list.filter((one) => one.id !== id)
  if (next.length === list.length) return false
  try { writeGrants(dir, next) } catch (error) { log('grant-failed', { error: error?.message || '' }); return false }
  return true
}
