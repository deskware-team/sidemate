// 桌伴自己的「bot 只能碰自己那一块」dsh 小插件：源码在这里生成，不进仓库。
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
//   5. 读也一样管（0.5.2 起）：dsh 的沙箱只管写、读不受限（docs/0.5.2/sandbox-plugin.md「文件工具走不走沙箱」），
//      所以 read / read_image / glob / grep / office 那几个 / 编辑器的 view 在这里过读范围闸
//      （app/dsh/read-scope.mjs：给了的地方才读得到），没给的就拒，并给一句可以照实转告用户的话。
//   6. 跑命令（0.5.2 复审后照 dsh / Codex 的默认做法，不再自己拦）：命令读什么不管、也不从命令文字里猜路径——
//      写的事交给 dsh 的沙箱（dsh-sandbox-windows-acl：会话工作区和私有临时目录能写，别的写被拒），
//      要越出去由模型按 dsh 的升权流程重试（带 sandbox_permissions），走现有的权限卡问用户一次；
//      后台跑的那一期（定时任务）审批策略是 dsh 的 never，直接拒。
//   7. 跑命令那三档（设置 › 能力 › 权限的「伙伴在我电脑上跑命令」）：照常＝第 6 条的 dsh 默认；
//      每次都问＝每条命令都弹卡问（照 OpenClaw 的 ask always）；从不＝一律拒，话里告诉模型去哪打开。
//      存 ability.json 的 execMode（跟 findScopes 同一份文件），每次现读（app/dsh/exec-mode.mjs 认值）；
//      后两档连普通任务文件夹的会话也管。
// 会话 cwd 不在 <sidemate>\bots\ 下的（普通任务文件夹）不管，交给 dsh 自己的沙箱。
//
// 日志只写工具名和相对路径，不写文件内容。这里不许出现钥匙。

import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { t } from '../copy/copy.mjs'
import { writeWhenChanged } from './proc.mjs'

// bot 文件夹根上它自己能改的：记忆（MEMORY.md）、第一次见面问完要删的 BOOTSTRAP.md，
// 每天的记录（memory\）和定时任务自己记的（routines\<id>\reported.md）——app/task/grants.mjs 的记录保护用同一份名单
export const HOME_FILES = Object.freeze(['MEMORY.md', 'BOOTSTRAP.md'])
export const HOME_DIRS = Object.freeze(['memory', 'routines'])
// files 根上不许写的名字：跟 dsh 读规矩的候选名单一样（app/dsh/bots.patch.yml 的 instructionFileCandidates）
export const OWN_NAMES = Object.freeze(['MEMORY.md', 'IDENTITY.md', 'BOOTSTRAP.md', 'FOLDERS.md', 'USER.md', 'AGENTS.md'])

// 读范围那套纯函数的源码：生成插件时原样嵌在插件源码前面。
// 插件写在 <数据根>\patches\ 里、由 dsh 进程加载，只能 import node: 的内置模块——
// 嵌源码不用赌插件加载器认不认相对 import，而且逻辑只此一份（app/dsh/read-scope.mjs），不会改了两处。
// 命令那三档的认值（app/dsh/exec-mode.mjs）同样嵌在它后面：pluginBody 里现读档用
const READ_SCOPE_SOURCE = new URL('./read-scope.mjs', import.meta.url)
const EXEC_MODE_SOURCE = new URL('./exec-mode.mjs', import.meta.url)

// 插件源码：上半截是 read-scope.mjs、exec-mode.mjs 原样（纯函数都在里面），下半截是范围插件自己
export function botScopePluginSource() {
  return `${readFileSync(READ_SCOPE_SOURCE, 'utf8').trimEnd()}\n${readFileSync(EXEC_MODE_SOURCE, 'utf8').trimEnd()}\n${pluginBody()}`
}
function pluginBody() {
  return `
// 桌伴的 bot 范围插件（起 dsh 时生成）。
// 改：bot 能改自己的 files（工作目录）、自己文件夹根上的记忆、共用的 USER.md；规矩、名片锁着。
// 读（0.5.2 起）：文件类工具只读给了的地方（上面嵌进来的 read-scope 那套）——自己的工作区、
// 自己那层的记忆、用户在「资料」里给的文件夹（FOLDERS.md）、检索范围、技能目录、临时目录。
// 跑命令（0.5.2 复审后照 dsh 的默认做法）：不拦也不猜——写由 dsh 的沙箱管，要越出去由模型升权走审批
//（用户点「允许一次」那一次才跑）；只有「每次都问 / 从不」那两档在这里拦（嵌进来的 exec-mode 认档）。
// 会话 cwd 不在 bots\\ 下的（普通任务文件夹）：读、写不归这里管，交给 dsh 自己的沙箱
//（跑命令那两档例外：只看档位、不分会话，上面的头注释说了）
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'

export const name = 'sidemate-bot-scope'
export const inject = ['tools', 'sandboxPolicy', 'workingDirectory']

// 会改文件的工具：读类的那几个（read、glob……）走下面那道读闸；跑命令的两个（pwsh / bash）走三档那道
const MUTATING = new Set(['write', 'edit', 'apply_patch', 'str_replace_based_edit_tool', 'str_replace_editor'])

// apply_patch 的输入是补丁文本：这几行头里的路径是要改的文件
const PATCH_MARKERS = ['*** Add File: ', '*** Update File: ', '*** Delete File: ', '*** Move to: ']

// 拒掉时给模型的那几句话：生成时把字嵌进来（dsh 进程里没有 t()）；{path} 是运行时的相对路径
const DENY_EDIT = ${JSON.stringify(t('botScope.denyEdit'))}
const DENY_LOCKED = ${JSON.stringify(t('botScope.denyLocked'))}
const DENY_OWN_HERE = ${JSON.stringify(t('botScope.denyOwnHere'))}
// 读被拒时那句：{name} 是 sidemate 里的相对路径或外面那层文件夹名（里面有句可以照实转告用户的话）
const DENY_READ = ${JSON.stringify(t('botScope.denyRead'))}
// 读伙伴文件夹整个（或根上没开放的）被拒时那句：说能读的是哪几处，不叫模型转告用户「不能看」
const DENY_READ_BOT = ${JSON.stringify(t('botScope.denyReadBot'))}
// 读没给的地方、要问用户时交给审批服务的那句（用户拒了模型看到的也是它）
const ASK_READ = ${JSON.stringify(t('botScope.askRead'))}
// 跑命令那三档里两句话：「每次都问」档问的那句、「从不」档拒的那句（app/copy 的 execScope 那组；
// 照常档一句都不用——命令直捷交给 dsh 的沙箱）
const EXEC_ASK_EVERY = ${JSON.stringify(t('execScope.askEvery'))}
const EXEC_DENY = ${JSON.stringify(t('execScope.denyExec'))}

// bot 文件夹根上它自己能改的：记忆那几份文件、每天的记录和定时任务自己记的那两个文件夹（比较时不分大小写）
const WRITE_HOME_FILES = new Set(${JSON.stringify(HOME_FILES.map((one) => one.toLowerCase()))})
const WRITE_HOME_DIRS = new Set(${JSON.stringify(HOME_DIRS.map((one) => one.toLowerCase()))})
// files 根上不许写的名字：dsh 从根一路读到工作目录，会把它们当规矩读
const OWN_NAMES = new Set(${JSON.stringify(OWN_NAMES.map((one) => one.toLowerCase()))})

// 会读文件的工具：read / read_image 的 file_path、glob / grep 的 path（搜索根）、office 那三个的 input、
// str_replace_editor 只在 view（看）的时候、working_directory 的 cd 挪的是相对路径的根——也当一次读看。
// 都是从 payload 里那几个包的源码查来的（dsh-tool-fs、dsh-tool-fs-search、dsh-tool-office、dsh-tool-working-directory）
const READ_FILE_PATH = new Set(['read', 'read_image'])
const READ_INPUT = new Set(['office_render', 'office_convert', 'office_recalculate'])
const READ_VIEW = new Set(['str_replace_editor', 'str_replace_based_edit_tool'])

export function apply(ctx, config = {}) {
  const rawRoot = String(config.sidemateRoot || '')
  // 没有 sidemate 根：什么都不做，不挂钩子
  if (rawRoot === '') return
  const root = realPath(rawRoot)
  const bots = join(root, 'bots')
  // 桌伴自己的工具在数据根里落的两处：随包 Python 的联接（runtime\\dependencies\\python，readRoots 会把它
  // 折到安装目录里的真位置；app/dsh/proc.mjs 的 runtimeCarrier 建的就是它）和 office-kit 的临时输出
  // （dsh\\office-kit\\outputs，app/dsh/skill.patch.yml 的 outputDirectory）。桌伴自己造、模型只是用：
  // 读闸把它当「给了的」（做表做 PPT 的主路：跑随包 Python、把重算完的输出拷走、核对那份输出）。
  // 再加 Windows 的字体目录（12-14 测试报告 P1-1：写 Word 的技能常先 Get-ChildItem 它看装了哪些中文字体）：
  // 系统只读目录，从 SystemRoot / windir 算（不写死 C:），只放这一个，不放整个 Windows
  const toolRoots = [join(root, 'runtime', 'dependencies', 'python'), join(root, 'dsh', 'office-kit', 'outputs'), join(process.env.SystemRoot || process.env.windir || 'C:\\Windows', 'Fonts')]
  // 共用文件：<sidemate>\\USER.md 这类（比路径不比大小写）
  const shared = new Set((Array.isArray(config.sharedFiles) && config.sharedFiles.length > 0 ? config.sharedFiles : ['USER.md']).map((one) => realPath(resolve(root, one)).toLowerCase()))
  // —— 读闸要的三样（主进程起 dsh 时传进来）——
  // 安装目录里伙伴要读的：随包的技能目录；没传就只有数据根里那两个（skills\\、agents\\，下面自己拼）
  const appRoots = (Array.isArray(config.appRoots) ? config.appRoots : []).filter((one) => typeof one === 'string' && one !== '')
  // 检索范围存在哪（ability.json 的 findScopes 字段）；没传就当没存过（用默认三个的常见位置）
  const findScopesFile = typeof config.findScopesFile === 'string' ? config.findScopesFile : ''
  // dsh 的临时目录；没传用数据根下的 temp
  const tempRoot = typeof config.tempRoot === 'string' && config.tempRoot !== '' ? config.tempRoot : join(root, 'temp')
  // 共用给读的：写的那份名单（USER.md 这些）加上大家共用的规矩、桌伴说明（规矩里让伙伴直接读它）
  const sharedRead = (Array.isArray(config.sharedFiles) && config.sharedFiles.length > 0 ? config.sharedFiles : ['USER.md'])
    .map((one) => resolve(root, String(one)))
    .concat([join(bots, 'AGENTS.md'), join(bots, 'sidemate-guide.md')])
  // p 在 dir 下面（含 dir 自己）
  const under = underPath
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
        const mine = parts.length === 1 ? WRITE_HOME_FILES.has(lower(parts[0])) : parts.length > 1 && WRITE_HOME_DIRS.has(lower(parts[0]))
        if (!mine) return { denied: relative(root, target), reason: DENY_LOCKED, grant: '' }
        if (grant !== root) grant = home
        continue
      }
      if (under(target, root)) return { denied: relative(root, target), reason: DENY_EDIT, grant: '' }
      // sidemate 以外的地方：交给沙箱照常处理
    }
    return { denied: '', reason: '', grant }
  }

  // —— 读闸（0.5.2）——
  // 用户在「资料」里给这个伙伴加的文件夹：FOLDERS.md 每次判断时现读（加了、收回了下一轮就生效）
  const foldersNow = (home) => {
    let text = ''
    try { text = readFileSync(join(home, 'FOLDERS.md'), 'utf8') } catch { return [] }
    const out = []
    for (const line of text.split(/\\r?\\n/)) {
      if (!line.startsWith('- ')) continue
      const one = line.slice(2).trim()
      if (isAbsolute(one)) out.push(one)
    }
    return out
  }

  // 撤销过的（收回名单，app/bots/folders.mjs 的 removeFolder 写的）：.sidemate\\folders-out.json 每次现读
  //（跟 FOLDERS.md、grants.json 一个路子，收回了下一轮就生效）。读闸先扣它——
  // 检索范围（默认的文档、桌面、下载）盖着的也不算给了
  const foldersOut = (home) => {
    let list = null
    try { list = JSON.parse(readFileSync(join(home, '.sidemate', 'folders-out.json'), 'utf8')) } catch { return [] }
    const out = []
    for (const one of Array.isArray(list) ? list : []) {
      if (one && typeof one === 'object' && typeof one.path === 'string' && isAbsolute(one.path)) out.push(one.path)
    }
    return out
  }

  // 检索范围：存的那份（ability.json 的 findScopes）每次现读（用户改了下一轮就生效）；
  // 没存过（用户没动过设置）用默认三个的常见位置（文档、桌面、下载，文档常被 OneDrive 挪过去）
  const scopesNow = () => {
    if (findScopesFile === '') return defaultScopeDirs(homedir())
    let saved = null
    try { saved = JSON.parse(readFileSync(findScopesFile, 'utf8'))?.findScopes } catch { saved = null }
    if (Array.isArray(saved)) return saved.filter((one) => typeof one === 'string' && isAbsolute(one))
    return defaultScopeDirs(homedir())
  }

  // 「伙伴在我电脑上跑命令」那三档：同一份 ability.json 的 execMode 字段，每次现读
  //（用户在设置里换了档，下一条命令就生效，不用重起 dsh）；认值用上面嵌进来的 exec-mode 那套 execModeOf
  const execModeNow = () => {
    if (findScopesFile === '') return 'normal'
    try { return execModeOf(JSON.parse(readFileSync(findScopesFile, 'utf8'))) } catch { return 'normal' }
  }

  // 这一次读类调用要看哪几条路径（相对的按会话现在的目录算；glob / grep 没给 path 就是整个工作目录）
  const readTargets = (exec, cwd) => {
    const a = exec.arguments && typeof exec.arguments === 'object' ? exec.arguments : {}
    const raw = []
    if (READ_FILE_PATH.has(exec.name)) {
      if (typeof a.file_path === 'string' && a.file_path.trim() !== '') raw.push(a.file_path)
    } else if (exec.name === 'glob' || exec.name === 'grep') {
      raw.push(typeof a.path === 'string' && a.path.trim() !== '' ? a.path : '.')
    } else if (READ_INPUT.has(exec.name)) {
      if (typeof a.input === 'string' && a.input.trim() !== '') raw.push(a.input)
    } else if (READ_VIEW.has(exec.name) && a.command === 'view') {
      if (typeof a.path === 'string' && a.path.trim() !== '') raw.push(a.path)
    } else if (exec.name === 'working_directory' && typeof a.cd === 'string' && a.cd.trim() !== '') {
      raw.push(a.cd)
    } else return null
    return raw.map((p) => (isAbsolute(p) ? resolve(p) : resolve(cwd, p)))
  }

  // 拒的时候给模型看哪个名字：sidemate 里面的给相对路径，外面的给最上面那层文件夹名
  const nameOf = (target) => {
    if (under(target, root)) return relative(root, target)
    const name = basename(dirname(target))
    return name === '' ? target : name
  }

  // 看一次读类调用：null 是不归这里管（不是读类工具、不是 bot 会话、要读的都在给了的地方）；
  // 否则 { name: 拒掉时给模型看的那个名字 }
  const readInspect = (exec) => {
    if (!exec || !exec.agent) return null
    let live = ''
    try { live = resolve(ctx.workingDirectory.get(exec.agent.session)) } catch { return null }
    const raw = readTargets(exec, live)
    if (raw === null) return null
    // 会话开在哪（开的时候给的那个目录）：工作区这个根认开头那个，cd 挪不走读的范围
    const opened = typeof exec.agent.session?.header?.cwd === 'string' && exec.agent.session.header.cwd.trim() !== '' ? resolve(exec.agent.session.header.cwd) : live
    const start = realPath(opened)
    // 不是 bot 会话（普通任务文件夹）：不管，读照旧只有 dsh 自己那套
    if (!under(start, bots)) return null
    const home = homeOf(start)
    // 撤销过的先扣（canRead 里排除优先于给了的）
    const out = foldersOut(home)
    const roots = readRoots({
      workspace: start,
      botHome: home,
      sharedFiles: sharedRead,
      folders: foldersNow(home),
      findScopes: scopesNow(),
      appRoots: appRoots.concat([join(root, 'skills'), join(root, 'agents')]),
      toolRoots,
      tempRoot,
      // 别的伙伴的资料、记忆、规矩、对话记录（12-16 用户：照 OpenClaw，伙伴之间能互相看；放行清单照名字扣）
      peers: peerHomes(bots, home),
    })
    // 没给的地方（12-16 用户：照 OpenClaw / Claude Code，别一口拒、让用户自己去「资料」里加）：
    // 桌伴自己的数据（放行清单、设置、日志这些）照旧直接拒；别处发起审批，对话里弹卡「读取 …」，
    // 用户点「始终允许」那个文件夹就加进任务文件夹（app/task/grants.mjs 的 noteAnswer）。后台没人点，审批服务自己拒
    let ask = null
    // 伙伴文件夹本身（自己的、别的伙伴的，删掉的不算）：glob 只列文件名，放行（12-16 x18 P3-2：模型对着别的伙伴文件夹根列
    // memory/*.md 被拒，就跟用户说「不能整个列出来」）；grep 会读内容，照旧拦；列出来的文件读的时候照样过读闸
    const homes = exec.name === 'glob' ? new Set(peerHomes(bots, '').map((one) => realPath(one).toLowerCase())) : null
    for (const one of raw) {
      const target = realPath(one)
      if (homes && homes.has(target.toLowerCase())) continue
      if (canRead(target, roots, { deny: READ_DENY, exclude: out })) continue
      const listed = READ_DENY.some((name) => name.toLowerCase() === basename(target).toLowerCase())
      const locked = listed || under(target, root)
      // 伙伴文件夹（自己的、别的伙伴的）整个、或者根上没开放的那几样：不说「桌伴自己管的、伙伴不能看」（12-16 x15 P2：
      // 对着别的伙伴文件夹根 glob 被拒，那句话正好跟「伙伴之间能互相看」相反），说能读的是哪几处、指到里面去
      if (locked && !listed && under(target, bots)) return { name: nameOf(target), botDir: true }
      if (locked) return { name: nameOf(target) }
      if (!ask) ask = { name: nameOf(target), ask: true }
    }
    return ask
  }

  // —— 跑命令那三档（0.5.2 复审后照 dsh / Codex 的默认做法：照常档不拦）——
  // pwsh / bash 跑的命令（这条 payload 上两个工具都由 pwsh -Command 执行）只看档位，不看命令内容——
  // 从命令文字和脚本内容里猜路径的做法删了（dsh 和 OpenClaw 都不这么干：审批不是文件系统只读策略，也没有脚本预检）。
  // 「每次都问」档每条命令都发起审批：tools/pre-execute 回 { kind: 'ask' }，dsh 的管线把它交给审批服务
  //（ctx.approval），走 ACP 的权限申请到桌伴的权限卡（app/dsh/index.mjs 的 onPermission → 任务窗弹卡）；
  // 用户点「允许一次」这条才跑，点拒绝就拒；没人能点（后台、审批策略 never）时审批服务自己拒。
  // 「从不」档一律拒。照常档什么都不拦：命令读什么不归我们管，写的事交给 dsh 的沙箱
  //（dsh-sandbox-windows-acl：只能写会话工作区和私有临时目录；要越出去由模型按 dsh 的升权流程重试，
  // 同一条审批问一次，审批也只管那一次）。「后两档普通任务文件夹的会话也管，照常档不管它们」照旧。
  const COMMAND_TOOLS = new Set(['pwsh', 'bash'])

  // 看一次命令类调用：null 是不归这里管（不是命令工具、命令是空的、照常档）；
  // 否则「每次都问」档一律 { ask: true }（跑命令不长期放行：升权跟 dsh 的审批一样每次只管这一次，每次都问），
  // 「从不」档一律 { deny: 那句话 }
  const execInspect = (exec) => {
    if (!exec || !COMMAND_TOOLS.has(exec.name) || !exec.agent) return null
    const a = exec.arguments && typeof exec.arguments === 'object' ? exec.arguments : {}
    const command = typeof a.command === 'string' ? a.command : ''
    if (command.trim() === '') return null
    const mode = execModeNow()
    if (mode === 'never') return { deny: EXEC_DENY }
    if (mode === 'always') return { ask: true, reason: EXEC_ASK_EVERY, target: '' }
    return null
  }

  // 放不放行在这儿定：改文件那道照旧；读类工具过了读闸才放行；跑命令的（pwsh / bash）「从不」档一律拒
  //（那句话里带着怎么绕），「每次都问」档每条都回 { kind: 'ask' } 发起审批，照常档不拦
  //（写的事交给 dsh 的沙箱，升权走它的审批 → 桌伴弹卡）
  ctx.on('tools/pre-execute', async (exec, next) => {
    const seen = inspect(exec)
    if (seen && seen.denied) {
      log(exec.name, seen.denied)
      return { kind: 'deny', reason: seen.reason.replace('{path}', () => seen.denied) }
    }
    const denied = readInspect(exec)
    if (denied && denied.ask) {
      log(exec.name, 'ask-read ' + denied.name)
      return { kind: 'ask', reason: ASK_READ.replaceAll('{name}', denied.name) }
    }
    if (denied) {
      log(exec.name, denied.name)
      return { kind: 'deny', reason: (denied.botDir ? DENY_READ_BOT : DENY_READ).replaceAll('{name}', denied.name) }
    }
    const verdict = execInspect(exec)
    if (verdict && verdict.deny) {
      log(exec.name, 'exec-never')
      return { kind: 'deny', reason: verdict.deny }
    }
    if (verdict && verdict.ask) {
      log(exec.name, 'ask-every')
      return { kind: 'ask', reason: verdict.reason }
    }
    return next()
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
  const appRoots = (Array.isArray(options.appRoots) ? options.appRoots : []).map((one) => String(one))
  const findScopesFile = String(options.findScopesFile || '')
  const tempRoot = String(options.tempRoot || '')
  return [
    '# 桌伴自己的 dsh 补丁：插一行 bot 范围插件（bot 只能改自己的 files、自己的记忆和共用的 USER.md；',
    '# 读也只读给了的地方——app/dsh/read-scope.mjs 那套根）。',
    '- insert:',
    '    - id: sidemate-bot-scope',
    `      name: ${JSON.stringify(String(pluginPath))}`,
    '      config:',
    `        sidemateRoot: ${JSON.stringify(root)}`,
    `        sharedFiles: [${shared.map((one) => JSON.stringify(String(one))).join(', ')}]`,
    `        appRoots: [${appRoots.map((one) => JSON.stringify(one)).join(', ')}]`,
    `        findScopesFile: ${JSON.stringify(findScopesFile)}`,
    `        tempRoot: ${JSON.stringify(tempRoot)}`,
    '',
  ].join('\n')
}

// 把插件写进 <home>/patches/，返回 { pluginPath, patchText }；写不动就返回 null（这一轮没有这个范围限制）。
// appRoots / findScopesFile / tempRoot 是读闸要的：安装目录里伙伴要读的、检索范围存在哪、dsh 的临时目录
export function writeBotScopePlugin({ home, sidemateRoot, appRoots = [], findScopesFile = '', tempRoot = '' } = {}) {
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
  return { pluginPath, patchText: botScopePatchYaml(pluginPath, { sidemateRoot, appRoots, findScopesFile, tempRoot }) }
}
