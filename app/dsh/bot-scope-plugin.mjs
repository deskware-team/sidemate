// 桌伴自己的「bot 只能写自己那一块」dsh 小插件：源码在这里生成，不进仓库。
// 起 dsh 前按 payload 的实际位置写一份到用户目录下的 patches/（跟插话、重试插件一个路子）。
//
// 为什么要有这个插件：0.5 里每个 bot 一个文件夹（<sidemate>\bots\<botId>\），
// dsh 会话的 cwd 是它里面的 files\（成品、材料；界面上叫「资料」）；bot 自己的规矩、名片、记忆在上一层（app/bots/index.mjs）；
// 所有 bot 共用一份「关于你」<sidemate>\USER.md。
// dsh 只能按目录放行写，没有「单个文件放行」的路子（沙箱的可写范围只能给目录），
// 所以这里分几步：
//   1. bot 要改共用的 USER.md、自己的记忆（上一层的 MEMORY.md、BOOTSTRAP.md、memory\、routines\）时，
//      只在这一次工具调用期间给这个会话登记那一层可写，做完就撤；
//   2. 规矩（AGENTS.md）、名片（IDENTITY.md）锁着：桌伴替用户管，模型改不了；
//   3. files 根上不许写叫 AGENTS.md、MEMORY.md 这类名字的文件：dsh 会把它们当规矩读进来；
//   4. 文件工具（write / edit / apply_patch …）的目标在 sidemate 下面、又不是上面这几处的，
//      一律在 tools/pre-execute 拒掉，并告诉模型为什么。
// 会话 cwd 不在 <sidemate>\bots\ 下的（普通任务文件夹）不管，交给 dsh 自己的沙箱。
//
// 日志只写工具名和相对路径，不写文件内容。这里不许出现钥匙。

import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { t } from '../copy/copy.mjs'
import { writeWhenChanged } from './proc.mjs'

// bot 文件夹根上它自己能改的：记忆（MEMORY.md）、第一次见面问完要删的 BOOTSTRAP.md，
// 每天的记录（memory\）和定时任务自己记的（routines\<id>\reported.md）
export const HOME_FILES = Object.freeze(['MEMORY.md', 'BOOTSTRAP.md'])
export const HOME_DIRS = Object.freeze(['memory', 'routines'])
// files 根上不许写的名字：跟 dsh 读规矩的候选名单一样（app/dsh/bots.patch.yml 的 instructionFileCandidates）
export const OWN_NAMES = Object.freeze(['MEMORY.md', 'IDENTITY.md', 'BOOTSTRAP.md', 'FOLDERS.md', 'USER.md', 'AGENTS.md'])

// 插件源码：只用到 node:path 和 node:fs，别的都不用带进来（dsh 在它自己的进程里 import 这份文件）。
export function botScopePluginSource() {
  return `// 桌伴的 bot 范围插件（起 dsh 时生成）。
// bot 能改：自己的 files（工作目录，<sidemate>\\bots\\<botId>\\files\\）、自己文件夹根上的记忆
// （MEMORY.md、BOOTSTRAP.md、memory\\、routines\\）、共用的 USER.md。规矩 AGENTS.md、名片 IDENTITY.md 锁着；
// sidemate 下的别的东西（别的 bot 的文件夹、任务文件夹）一律拒。
// dsh 只能按目录放行写，所以记忆和 USER.md 是「写的那一次工具调用期间给这个会话登记那个目录、跑完就撤」实现的。
// 会话 cwd 不在 bots\\ 下的（普通任务文件夹）不管。
import { realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'

export const name = 'sidemate-bot-scope'
export const inject = ['tools', 'sandboxPolicy', 'workingDirectory']

// 会改文件的工具：别的（read、glob 那些）不管
const MUTATING = new Set(['write', 'edit', 'apply_patch', 'str_replace_based_edit_tool', 'str_replace_editor'])

// apply_patch 的输入是补丁文本：这几行头里的路径是要改的文件
const PATCH_MARKERS = ['*** Add File: ', '*** Update File: ', '*** Delete File: ', '*** Move to: ']

// 拒掉时给模型的那几句话：生成时把字嵌进来（dsh 进程里没有 t()）；{path} 是运行时的相对路径
const DENY_EDIT = ${JSON.stringify(t('botScope.denyEdit'))}
const DENY_LOCKED = ${JSON.stringify(t('botScope.denyLocked'))}
const DENY_OWN_HERE = ${JSON.stringify(t('botScope.denyOwnHere'))}

// bot 文件夹根上它自己能改的：记忆那几份文件、每天的记录和定时任务自己记的那两个文件夹（比较时不分大小写）
const HOME_FILES = new Set(${JSON.stringify(HOME_FILES.map((one) => one.toLowerCase()))})
const HOME_DIRS = new Set(${JSON.stringify(HOME_DIRS.map((one) => one.toLowerCase()))})
// files 根上不许写的名字：dsh 从根一路读到工作目录，会把它们当规矩读
const OWN_NAMES = new Set(${JSON.stringify(OWN_NAMES.map((one) => one.toLowerCase()))})

// 真实路径：目标实际指向哪儿（防目录联接/符号链接绕过）。
// 从目标往上找第一个已经存在的祖先目录，对它 realpath，再把剩下那段拼回去。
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

export function apply(ctx, config = {}) {
  const rawRoot = String(config.sidemateRoot || '')
  // 没有 sidemate 根：什么都不做，不挂钩子
  if (rawRoot === '') return
  const root = realPath(rawRoot)
  const bots = join(root, 'bots')
  // 共用文件：<sidemate>\\USER.md 这类（比路径不比大小写）
  const shared = new Set((Array.isArray(config.sharedFiles) && config.sharedFiles.length > 0 ? config.sharedFiles : ['USER.md']).map((one) => realPath(resolve(root, one)).toLowerCase()))
  // p 在 dir 下面（含 dir 自己）
  const under = (p, dir) => { const r = relative(dir.toLowerCase(), p.toLowerCase()); return r === '' || (!r.startsWith('..') && !isAbsolute(r)) }
  // 日志只写工具名和相对路径
  const log = (tool, target) => console.error('[bot-scope] ' + tool + ' ' + target)

  // 这个工具要动哪些文件
  const targetsOf = (exec, cwd) => {
    const a = exec.arguments && typeof exec.arguments === 'object' ? exec.arguments : {}
    const raw = []
    if (typeof a.file_path === 'string') raw.push(a.file_path)
    if (typeof a.path === 'string' && a.command !== 'view') raw.push(a.path)
    if (typeof a.input === 'string') {
      for (const line of a.input.split('\\n')) {
        const one = line.trim()
        for (const marker of PATCH_MARKERS) {
          if (one.startsWith(marker)) { raw.push(one.slice(marker.length).trim()); break }
        }
      }
    }
    return raw.map((p) => (isAbsolute(p) ? resolve(p) : resolve(cwd, p)))
  }

  // 工作目录属于哪个 bot 的文件夹（bots\\<编号>）；工作目录就是 bot 文件夹本身（老样子）时两个一样
  const homeOf = (cwd) => {
    const first = relative(bots, cwd).split(/[\\\\/]/)[0]
    return first ? join(bots, first) : ''
  }
  const lower = (p) => p.toLowerCase()

  // 看一次工具调用：null 是不归这里管（不是改文件的、不是 bot 会话）；
  // 否则 { denied: 拒掉的那个相对路径或空串, reason: 拒掉时那句话, grant: 这一次要临时放行的目录或空串 }
  const inspect = (exec) => {
    if (!exec || !MUTATING.has(exec.name) || !exec.agent) return null
    let cwd
    try { cwd = realPath(resolve(ctx.workingDirectory.get(exec.agent.session))) } catch { return null }
    // 不是 bot 会话（普通任务文件夹）：不管
    if (!under(cwd, bots)) return null
    const home = homeOf(cwd)
    // 工作目录是 files（不是 bot 文件夹本身）
    const split = lower(home) !== lower(cwd)
    let grant = ''
    for (const raw of targetsOf(exec, cwd)) {
      const target = realPath(raw)
      // 自己的工作区：照常（沙箱本来就放行）；只是根上不许冒出 AGENTS.md、MEMORY.md 这几个名字
      if (under(target, cwd)) {
        if (split && lower(dirname(target)) === lower(cwd) && OWN_NAMES.has(lower(basename(target)))) return { denied: relative(root, target), reason: DENY_OWN_HERE, grant: '' }
        continue
      }
      if (shared.has(lower(target))) { grant = root; continue }
      // 自己文件夹根上的：记忆那几样能改，规矩和名片锁着
      if (split && under(target, home)) {
        const parts = relative(home, target).split(/[\\\\/]/).filter(Boolean)
        const mine = parts.length === 1 ? HOME_FILES.has(lower(parts[0])) : parts.length > 1 && HOME_DIRS.has(lower(parts[0]))
        if (!mine) return { denied: relative(root, target), reason: DENY_LOCKED, grant: '' }
        if (grant !== root) grant = home
        continue
      }
      if (under(target, root)) return { denied: relative(root, target), reason: DENY_EDIT, grant: '' }
      // sidemate 以外的地方：交给沙箱照常处理
    }
    return { denied: '', reason: '', grant }
  }

  // 放不放行在这儿定：sidemate 下面、又不在放行的那几处的，拒
  ctx.on('tools/pre-execute', async (exec, next) => {
    const seen = inspect(exec)
    if (!seen || !seen.denied) return next()
    log(exec.name, seen.denied)
    return { kind: 'deny', reason: seen.reason.replace('{path}', () => seen.denied) }
  })

  // 改共用的 USER.md、自己的记忆：沙箱的写检查在工具真跑的时候，所以登记包在 tools/execute 外面——
  // 只在这一次工具调用期间给这个会话登记那个目录可写，跑完就撤
  //（一直留着的话，这个会话以后别的会写文件的工具都能不问就写进去，规矩和名片也锁不住）
  ctx.on('tools/execute', async (exec, next) => {
    const seen = inspect(exec)
    if (!seen || seen.denied || !seen.grant) return next()
    log(exec.name, relative(root, seen.grant) || '.')
    const dispose = ctx.sandboxPolicy.registerWritableRoot(exec.agent.session, seen.grant)
    try { return await next() } finally { try { dispose() } catch {} }
  })
}
`
}

// 补丁文字：插一行我们自己的插件（不动别的行）。
// 路径一律用 JSON.stringify 写：反斜杠、中文用户名都不会把 YAML 结构弄坏。
export function botScopePatchYaml(pluginPath, options = {}) {
  const root = String(options.sidemateRoot || '')
  const shared = Array.isArray(options.sharedFiles) && options.sharedFiles.length > 0 ? options.sharedFiles : ['USER.md']
  return [
    '# 桌伴自己的 dsh 补丁：插一行 bot 范围插件（bot 只能改自己的 files、自己的记忆和共用的 USER.md）。',
    '- insert:',
    '    - id: sidemate-bot-scope',
    `      name: ${JSON.stringify(String(pluginPath))}`,
    '      config:',
    `        sidemateRoot: ${JSON.stringify(root)}`,
    `        sharedFiles: [${shared.map((one) => JSON.stringify(String(one))).join(', ')}]`,
    '',
  ].join('\n')
}

// 把插件写进 <home>/patches/，返回 { pluginPath, patchText }；写不动就返回 null（这一轮没有这个范围限制）。
export function writeBotScopePlugin({ home, sidemateRoot } = {}) {
  if (typeof home !== 'string' || home === '') return null
  if (typeof sidemateRoot !== 'string' || sidemateRoot === '') return null
  const dir = join(home, 'patches')
  const pluginPath = join(dir, 'bot-scope-plugin.mjs')
  try {
    mkdirSync(dir, { recursive: true })
    writeWhenChanged(pluginPath, botScopePluginSource())
  } catch {
    return null
  }
  return { pluginPath, patchText: botScopePatchYaml(pluginPath, { sidemateRoot }) }
}
