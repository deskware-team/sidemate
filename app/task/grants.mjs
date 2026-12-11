// 伙伴的长期放行（12-10 定，照 OpenClaw：同一类事、同一个文件夹）。
// 权限卡上点「以后这类都允许」记一条，以后同类的申请不弹卡，直接当允许一次回：
//   改文件：{ act: 'change', folder }——文件都在这个文件夹里（正好这一层，不含子文件夹）；
//   运行程序：{ act: 'run', program }——程序的完整路径一样（不分大小写）。
// 删东西、认不出在干什么的命令、系统目录、不是伙伴的对话一律不给，每次都问。
// 记在伙伴自己的目录 bots\<编号>\grants.json：不在 files\ 里，模型写不到，不能自己给自己放行。坏文件当空。
// 卡上点「允许一次」、这件事本来能长期放行的，另记一笔在 grants-once.json（设置 · 能力 · 权限里能改成始终允许、能删）。
// 只给主进程用（引 node:fs），node --test 直接测。

import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, parse, relative, resolve } from 'node:path'
import { baseName, key } from './paths.mjs'
import { t } from '../copy/copy.mjs'
import { LOOK_HEAD, commandParts } from '../dsh/permission.mjs'
import { HOME_DIRS, HOME_FILES } from '../dsh/bot-scope-plugin.mjs'

export const GRANTS_FILE = 'grants.json'
// 允许过一次的（12-10）：同一件事合并成一条（count 次、at 最近一次），最近的在前，最多留 ONCE_MAX 条
export const ONCE_FILE = 'grants-once.json'
export const ONCE_MAX = 50

// 改文件的工具（跟 ./view.mjs 的一样）：目标就是那一个文件
const FILE_TOOLS = new Set(['write', 'edit', 'apply_patch', 'str_replace_editor'])
// 命令只认简单的：按 ; | 换行拆开，每段要么是改文件、起程序的那几个词开头，要么是只看不改的（LOOK_HEAD，
// 模型拷完爱接一句 Get-ChildItem 核对，12-10 r5）；起程序的只许一段，不跟改文件的混。
// 放行过的命令在沙箱外跑，混进一句别的就等于放开了整台电脑，所以别的都算认不清：
// 引号外不许有变量、子表达式、脚本块、通配、重定向、续行、环境变量、上级目录、HKCU: 这种驱动器、C:foo 这种半截路径、
// 网络路径、正斜杠路径、从盘根起的 \Windows 这种路径；单引号里（和不带 $ ` 的双引号里）是原样的文字，
// 改文件那几段里的引号内容另看（QUOTED_BAD），中文文件名常带的 ( ) [ ] 只许在最后一级。
// 模型另给了起始目录（workdir）而且不是任务文件夹的，相对路径落到哪说不清，也不给
const SIMPLE_HEAD = /^(Set-Content|Add-Content|Out-File|Copy-Item|Move-Item|New-Item|Rename-Item|Expand-Archive|copy|move|xcopy|robocopy|mkdir|Start-Process|msiexec)\s/i
const RUN_HEAD = /^(Start-Process|msiexec)\s/i
const TANGLED = /[`$(){}[\]<>%~#&*?]|\.\.|::|\\\\|[A-Za-z]:\/|\b[A-Za-z]\w+:|(?<![\w])[A-Za-z]:(?!\\)|(?<![\p{L}\p{N}_:.\\-])\\/u
const QUOTED_BAD = /[*?`\r\n]|\.\.|^\\|[A-Za-z]:\/|\b[A-Za-z]\w+:|^[A-Za-z]:(?!\\)|[[\]()][^\\]*\\/
const QUOTED = /'[^']*'|"[^"$`]*"/g
// robocopy 带这几个开关会删目标里多出来的、或者把源头删掉：不算「改文件」
const ROBO_DELETE = /\s\/(MIR|PURGE|MOVE?)\b/i
// 运行这些等于什么都能干（命令行、脚本宿主、解释器）：不给长期放行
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

// 命令里的路径是个已有的文件夹（拷进 D:\outbox）就是它自己，不然是它所在的文件夹
function folderOf(path) {
  try { if (statSync(path).isDirectory()) return resolve(path) } catch { /* 还没有的：新建的文件 */ }
  return dirname(resolve(path))
}

// 运行的程序：命令行、解释器不给；Windows 里的、桌伴自己数据里的（伙伴写得到）不给
function runOk(program, at) {
  return isAbsolute(program) && !SHELLS.has(parse(program).name.toLowerCase()) && !inside(at.windows, program) && !inside(at.root, program)
}

function changeOf(list, at) {
  const folders = [...new Map(list.map((one) => [key(one), one])).values()]
  return folders.length && folders.every((one) => folderOk(one, at)) ? { act: 'change', folders } : null
}

// 命令认得清吗（见上面 SIMPLE_HEAD 那段）
function plain(command, workdir, workspace) {
  if (workdir && (!workspace || key(resolve(workspace, workdir)) !== key(workspace))) return false
  const parts = commandParts(command)
  const acting = parts.filter((part) => SIMPLE_HEAD.test(part))
  if (!acting.length || acting.length + parts.filter((part) => LOOK_HEAD.test(part)).length !== parts.length) return false
  if (acting.some((part) => RUN_HEAD.test(part)) && acting.length > 1) return false
  // 引号配好的换成 Q 再看引号外；还剩引号（没配上）、; | 的（藏在没配上的引号里）也算认不清
  if (parts.some((part) => /['";|]/.test(part.replace(QUOTED, 'Q')) || TANGLED.test(part.replace(QUOTED, 'Q')))) return false
  return acting.every((part) => !ROBO_DELETE.test(part) && (part.match(QUOTED) || []).every((one) => !QUOTED_BAD.test(one.slice(1, -1))))
}

// 这一回要的是什么（能长期放行的才有）：{ act: 'change', folders } / { act: 'run', program } / null
function wants(perm, where = {}) {
  const p = perm && typeof perm === 'object' ? perm : {}
  const target = typeof p.target === 'string' ? p.target.trim() : ''
  const at = places(where)
  if (FILE_TOOLS.has(p.tool)) return p.outside === true && target ? changeOf([dirname(resolve(where.workspace || '.', target))], at) : null
  if (!plain(target, typeof p.workdir === 'string' ? p.workdir : '', where.workspace)) return null
  const files = Array.isArray(p.files) ? p.files.filter((one) => typeof one === 'string' && isAbsolute(one)) : []
  if (p.act === 'change' && files.length) return changeOf(files.map(folderOf), at)
  const program = typeof p.program === 'string' && isAbsolute(p.program) ? resolve(p.program) : ''
  return p.act === 'run' && program && runOk(program, at) ? { act: 'run', program } : null
}

// 卡上能不能给「以后这类都允许」：改文件要都在同一个文件夹；返回要记的那一条（{ act, folder } / { act, program }），不能就 null
export function grantScope(perm, where = {}) {
  const want = wants(perm, where)
  if (!want) return null
  if (want.act === 'run') return want
  return want.folders.length === 1 ? { act: 'change', folder: want.folders[0] } : null
}

// 那一条做的是什么事（卡上小字、对话里那行淡字、侧栏那一行）：文件夹、程序只写短名
export function grantWhat(grant) {
  const run = grant?.act === 'run'
  return t(run ? 'perm.grantRun' : 'perm.grantChange', { name: baseName(run ? grant.program : grant?.folder || '') })
}

// 这一回要动的东西在不在桌伴替伙伴记着的地方（对话记录、留的版本、放行清单、规矩、名片，还有桌伴的设置和密钥）：
// 在就直接拒，不弹卡给用户点（12-10 小周：在卡上点了允许，对话记录就被删了，下一句就出错；OpenClaw 也是这个教训）。
// 桌伴数据根里伙伴该动的只有：自己的 files\（工作区）、根上的记忆（MEMORY.md、BOOTSTRAP.md、memory\、routines\，跟 bot-scope 插件一样）、共用的 USER.md。
// 命令里的路径不光认 C:\ 开头的（12-10 r5：规矩教的就是 ..\.sidemate）：命令拆成词（引号里的一整段算一个），
// $env:X、${env:X}、%X%、开头的 ~ $HOME $PWD 换成真的，正斜杠当反斜杠，相对的按模型给的起始目录（没给就是工作区）解析；
// 起始目录本身落在记录里也算。命令里换了目录、拼了路径（cd、Join-Path、Split-Path……）的，还有拼出来的词（带 $ ( [ + %，12-10 r6：
// "$($env:LOCALAPPDATA)\…"、[Environment]::GetEnvironmentVariable(…) + '\…'）、从盘根起的词：路径里哪一级叫 .sidemate、grants.json、
// grants-once.json、AGENTS.md、IDENTITY.md，算不清落在哪，也当动记录。写全了的绝对路径照实算（用户自己项目里的 AGENTS.md 不拦）。
// 回：'' 没动；'perm.guardedBot' 动的都是别的伙伴的文件夹；'perm.guarded' 别的（对话里那行淡字用这个键）。
// where：{ workspace, root（桌伴数据根）, botHome（bots\<编号>）, env, home }
const RECORD_NAMES = new Set(['.sidemate', GRANTS_FILE, ONCE_FILE, 'agents.md', 'identity.md'])
const DYNAMIC = /[$([+%`]|^\\(?!\\)/
const MOVES = /(?<![\w-])(Set-Location|Push-Location|cd|chdir|sl|pushd|Split-Path|Join-Path|Get-Location|Convert-Path|Resolve-Path)(?![\w-])|\$PWD\b/i

function words(command, { env, home, base }) {
  const value = (name) => env[Object.keys(env).find((one) => one.toLowerCase() === name.toLowerCase())] ?? ''
  return [...command.matchAll(/'([^']*)'|"([^"]*)"|[^\s;|,(){}[\]=]+/g)].map((hit) => (hit[1] ?? hit[2] ?? hit[0])
    .replace(/\$\{?env:(\w+)\}?/gi, (_, name) => value(name)).replace(/%(\w+)%/g, (_, name) => value(name))
    .replace(/^(~|\$HOME\b)/i, home).replace(/^\$PWD(\.Path)?\b/i, base).replace(/\//g, '\\')).filter(Boolean)
}

export function touchesRecords(perm, where = {}) {
  const p = perm && typeof perm === 'object' ? perm : {}
  if (!where.root || !where.botHome) return ''
  const target = typeof p.target === 'string' ? p.target : ''
  const workdir = typeof p.workdir === 'string' ? p.workdir : ''
  const base = resolve(where.workspace || where.botHome, workdir)
  const file = FILE_TOOLS.has(p.tool)
  const tokens = file ? [target] : words(target, { env: where.env || process.env, home: where.home || homedir(), base })
  const listed = Array.isArray(p.files) ? p.files.filter((one) => typeof one === 'string') : []
  const paths = [...(workdir ? [base] : []), ...listed, ...tokens].filter(Boolean).map((one) => resolve(base, one))
  const free = [where.workspace, ...[...HOME_FILES, ...HOME_DIRS].map((one) => join(where.botHome, one)), join(where.root, 'USER.md')].filter(Boolean)
  const moved = MOVES.test(target)
  const named = !file && tokens.some((one) => (moved || DYNAMIC.test(one)) && one.toLowerCase().split('\\').some((part) => RECORD_NAMES.has(part)))
  const hits = named ? [join(where.botHome, '.sidemate')] : paths.filter((one) => inside(where.root, one) && !free.some((dir) => inside(dir, one)))
  if (!hits.length) return ''
  const bots = dirname(where.botHome)
  const other = (one) => inside(bots, one) && !inside(where.botHome, one) && key(one) !== key(join(bots, 'AGENTS.md'))
  return hits.every(other) ? 'perm.guardedBot' : 'perm.guarded'
}

// 拦下以后插给模型的那句（harness 的 bots.guardRecords / guardBot）：kind 是 touchesRecords 回的键
export const guardTell = (kind) => t(kind === 'perm.guardedBot' ? 'bots.guardBot' : 'bots.guardRecords')

// 一条像样的：有编号，改文件带文件夹、运行带程序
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

// 来了一个权限申请：对一下放行清单。改文件要每个文件的文件夹都正好是某一条的 folder，运行程序要路径一样。
// 对得上：用到的那几条 uses + 1，返回第一条；对不上返回 null（照常弹卡）
export function useGrant(dir, perm, where = {}, { log = () => {} } = {}) {
  const want = dir ? wants(perm, where) : null
  if (!want) return null
  const list = readGrants(dir)
  const scopes = want.act === 'run' ? [want] : want.folders.map((folder) => ({ act: 'change', folder }))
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
