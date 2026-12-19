// 权限申请这一段：dsh 原生的 ask，桌伴把申请转到任务窗，用户点了才回。
//
// 卡上给用户看的：写文件的工具给路径；跑命令的给整段命令（卡上收在能展开的一块里），
// 认得出来的再给一句人话（删除 / 改动任务文件夹外的哪个文件、运行哪个程序，见 commandGist）；
// 模型自己给的理由（justification）另带一句，太长截掉。
//
// 回给 dsh 的只有「允许一次」「拒绝」两种。卡上的「以后这类都允许」（12-10 起）是任务窗那头记一条放行
// （app/task/grants.mjs），这一次照样当允许一次回；不再把会话切成完全访问（原来那样等于永久放开整台电脑）。
//
// 后台跑的会话（定时任务那一期，runTask 的 background）：没有人能点「允许」，
// 申请来了当场回拒绝，不进待办、不弹卡；被拒的是哪一步记下来，交给上层记在这一期的结果里。

import { randomBytes } from 'node:crypto'
import { basename, isAbsolute, relative, resolve, sep } from 'node:path'

// 权限申请里要给人看的那个文件：工具参数里的路径（没有就空着）
function permissionPath(input) {
  if (!input || typeof input !== 'object') return ''
  for (const key of ['file_path', 'filePath', 'path']) {
    const value = input[key]
    if (typeof value === 'string' && value !== '') return value
  }
  return ''
}

// 权限卡上要给人看的那一样：写文件的工具给路径，别的（跑命令那些）给整段命令。
// 原来只留第一行：装 Python 那次卡上只有「$ws = (Get-Location).Path」，真要放行的静默安装藏在后面 8 行里
export function permissionTarget(input) {
  const path = permissionPath(input)
  if (path !== '') return path
  if (!input || typeof input !== 'object') return ''
  const command = typeof input.command === 'string' ? input.command : ''
  return command.trim()
}

// 写文件的新内容有多大（字节）：write 工具的 content 就是整份新内容；别的工具给不了，给 -1
export function contentSize(input) {
  if (!input || typeof input !== 'object') return -1
  if (typeof input.content !== 'string') return -1
  return Buffer.byteLength(input.content, 'utf8')
}

// 命令里写着的 Windows 绝对路径：引号里的可以带空格；没引号的到空白、分号这些为止
const QUOTED_PATH = /(['"])([A-Za-z]:\\[^'"\r\n]*)\1/g
const BARE_PATH = /(?<![\w'"\\])[A-Za-z]:\\[^\s'"`;|<>,()]*/g
// PowerShell 和 cmd 里删、写、起程序的那几个词（重定向 2>&1 太常见，不算写）。
// 删文件进回收站（规矩里教的 VB 那句 DeleteFile / DeleteDirectory 带 SendToRecycleBin）也是删，卡上写「删到回收站」（12-10 r5）
const DELETE_WORD = /(?<![\w-])(Remove-Item|rm|rmdir|del|erase|DeleteFile|DeleteDirectory)(?![\w-])/i
const RECYCLE = /SendToRecycleBin/i
// 只看不改的那几段（列目录、看在不在、算哈希、挑几列、吞掉输出）：模型拷完文件爱顺手接一句核对，
// 说「改动哪些文件」时不把这几段读的路径算进去（卡上那句人话用）
export const LOOK_HEAD = /^(Get-ChildItem|Get-Item|Get-ItemProperty|Test-Path|Get-FileHash|Resolve-Path|Select-Object|Sort-Object|Measure-Object|Format-Table|Format-List|Out-Null|Out-String|Write-Output|Write-Host|dir|ls|gci|gi|echo)(?![\w-])/i
const CHANGE_WORD = /(?<![\w-])(Set-Content|Add-Content|Out-File|Clear-Content|Copy-Item|Move-Item|New-Item|Rename-Item|Expand-Archive|copy|move|xcopy|robocopy|mkdir)(?![\w-])/i
const RUN_WORD = /(?<![\w-])(Start-Process|msiexec)(?![\w-])/i
// 要运行的安装程序：命令里（网址、路径、变量里）出现的第一个 .exe / .msi 文件名
const PROGRAM = /[^\s\\/'"`;|<>:*?=]+\.(exe|msi)\b/i

// 命令里写着的路径（带引号的和不带的）：卡上那句人话列「哪几个文件」用它
export function commandPaths(text) {
  const out = []
  for (const hit of text.matchAll(QUOTED_PATH)) out.push(hit[2])
  for (const hit of text.matchAll(BARE_PATH)) out.push(hit[0])
  return [...new Set(out.map((one) => one.replace(/[.\\]+$/, '')).filter(Boolean))]
}

// 一条命令按 ; | 换行拆成几段（引号里的不拆），去掉首尾空白和空段；引号没配上的，最后一段一直到末尾
export function commandParts(text) {
  const parts = []
  let one = ''
  let quote = ''
  for (const ch of String(text ?? '')) {
    if (quote) { one += ch; if (ch === quote) quote = ''; continue }
    if (ch === "'" || ch === '"') quote = ch
    if (ch === ';' || ch === '|' || ch === '\n' || ch === '\r') { parts.push(one); one = '' } else one += ch
  }
  parts.push(one)
  return parts.map((part) => part.trim()).filter(Boolean)
}

// 这条命令要做什么，用人话说得出来的几种：删除（进回收站的写「删到回收站」）/ 改动任务文件夹外的文件、运行安装程序。
// 删除不管在不在任务文件夹里都写出来：进回收站要出沙箱，在任务文件夹里删也会来问。
// 认不出来就空着（卡上只说「要执行命令」，整段命令照样能展开看）。
// 运行的程序命令里写全了路径的，另带 program（完整路径）：留着兼容旧数据，卡上不再用它给长期放行
export function commandGist(command, workspace) {
  const text = typeof command === 'string' ? command : ''
  const all = commandPaths(text)
  const acting = commandParts(text).filter((part) => !LOOK_HEAD.test(part)).join('\n')
  // 删的那几个：核对那段列的文件夹不算（12-10 r6：卡上多了「等 2 个文件」）；只在核对那段里写了路径的，照全部的算
  const gone = commandPaths(acting)
  if (all.length && DELETE_WORD.test(text)) return { act: RECYCLE.test(text) ? 'trash' : 'delete', files: gone.length ? gone : all }
  const files = commandPaths(acting).filter((one) => outsideWorkspace(one, workspace))
  const program = RUN_WORD.test(text) ? PROGRAM.exec(text) : null
  const full = program ? all.find((one) => basename(one).toLowerCase() === program[0].toLowerCase()) : ''
  if (program) return { act: 'run', files: [program[0]], ...(full ? { program: full } : {}) }
  if (files.length && CHANGE_WORD.test(acting)) return { act: 'change', files }
  return { act: '', files: [] }
}

// 理由最长留这么多字
const REASON_MAX = 120
// 那句理由里有没有汉字（description 是英文的就不上卡：用户看不上英文句子，
// 卡上命令闸那行中文的「要碰哪」已经把事说清了）
const CJK = /[\u3400-\u9fff\uf900-\ufaff]/

// 模型给用户看的那句理由（dsh-tool-pwsh 的 justification）：没有就退到它写的 description——只认带汉字的；
// 都没有就空着，太长截掉
export function permissionReason(input) {
  if (!input || typeof input !== 'object') return ''
  const given = typeof input.justification === 'string' ? input.justification.trim() : ''
  const told = typeof input.description === 'string' && CJK.test(input.description) ? input.description.trim() : ''
  const text = given !== '' ? given : told
  if (text === '') return ''
  return text.length > REASON_MAX ? `${text.slice(0, REASON_MAX)}…` : text
}

// 这个文件在任务文件夹外吗（任务文件夹外面写、要问用户）
// 相对路径按任务文件夹算（resolve(workspace, target)），不按桌伴当前目录
export function outsideWorkspace(target, workspace) {
  if (typeof target !== 'string' || target === '') return false
  if (typeof workspace !== 'string' || workspace === '') return false
  const rel = relative(resolve(workspace), resolve(workspace, target))
  if (rel === '') return false
  return rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)
}

// 被拒的那一步：目标路径给路径，命令给头一行（太长截掉）
export function deniedTarget(target) {
  const one = String(target ?? '').trim().split('\n')[0].trim()
  return one.length > 120 ? `${one.slice(0, 120)}…` : one
}

// 被拒的那一步：一句话摘要（工具名 + 目标），写进日志、来信和记录；最长 40 字
export function deniedSummary(tool = '', target = '') {
  const one = [String(tool ?? '').trim(), deniedTarget(target)].filter(Boolean).join(' ')
  return one.length > 40 ? `${one.slice(0, 39)}…` : one
}

// 一张权限桌：记着等用户点的申请，回话时按用户的选择回给 dsh。
// news 为 true 的会话（新闻那一轮）：桌伴直接回拒绝，不弹权限卡。
// deny 为 true 的会话（后台跑的：定时任务那一期）：没有人能点「允许」，当场回拒绝，
// 不进待办、不弹卡；被拒的是哪一步交给 onDeny，上层记在这一期的结果里。
// allow：后台跑的会话先对一下放行清单（用户点过「始终允许」的同一类事），对得上就当允许一次回、不算被拒（12-15 x7d）
export function createPermissionDesk({ send, writeLog, workspace, onAsk, news = false, deny = false, allow = null, onDeny = () => {} } = {}) {
  // 键是桌伴自己给的编号，值是 dsh 那边的请求号和会话号
  const pending = new Map()
  // 后台跑的会话：被拒的是哪几步，按发生的顺序记着（上层拿它记这一期的结果）
  const denied = []
  let seq = 0
  // 这张桌每一轮重建、号从 1 数起：号里再带一段这张桌自己的记号，不然下一轮第一张卡跟上一轮的同号（12-15 x7c）
  const tag = randomBytes(3).toString('hex')

  // 这一轮收手了：还没回的申请按取消回掉（别让 dsh 在那儿干等着）
  const cancel = () => {
    for (const [id, one] of pending) {
      pending.delete(id)
      if (one.requestId === undefined) continue
      send({ jsonrpc: '2.0', id: one.requestId, result: { outcome: { outcome: 'cancelled' } } })
    }
  }

  // 回权限申请：拒绝就拒绝，别的（允许一次、以后这类都允许）都当允许这一次
  const answer = async (id, decision) => {
    const one = pending.get(id)
    if (!one) return { ok: false }
    pending.delete(id)
    const choice = decision === 'reject' ? 'reject' : 'once'
    if (one.requestId !== undefined) {
      const optionId = choice === 'reject' ? 'reject-once' : 'allow-once'
      send({ jsonrpc: '2.0', id: one.requestId, result: { outcome: { outcome: 'selected', optionId } } })
    }
    writeLog?.(`permission ${choice}`)
    return { ok: true, decision: choice }
  }

  // dsh 问一声要权限：记下来，交给任务窗（onAsk）
  const ask = ({ requestId, sessionId, toolCallId = '', tool = '', target = '', justification = '', workdir = '', size = -1 } = {}) => {
    // 编号带上会话号：几个会话同时问的时候，任务窗也知道是哪一条对话的
    const id = `perm-${sessionId || 'local'}-${tag}-${(seq += 1)}`
    // 后台跑的会话：没有人能点「允许」。放行过的同一类事照放（跟前台一样），别的这一步直接拒（不进待办、不弹卡）
    if (deny) {
      let ok = false
      try { ok = allow?.({ tool, target, outside: outsideWorkspace(target, workspace), size }) === true } catch { ok = false }
      if (ok) {
        if (requestId !== undefined) send({ jsonrpc: '2.0', id: requestId, result: { outcome: { outcome: 'selected', optionId: 'allow-once' } } })
        writeLog?.('permission granted')
        return id
      }
      if (requestId !== undefined) send({ jsonrpc: '2.0', id: requestId, result: { outcome: { outcome: 'selected', optionId: 'reject-once' } } })
      const one = { tool: String(tool ?? ''), target: deniedTarget(target), what: deniedSummary(tool, target) }
      denied.push(one)
      onDeny(one)
      writeLog?.(`permission denied ${one.what}`)
      return id
    }
    if (requestId !== undefined) pending.set(id, { requestId, sessionId })
    // 新闻那一轮：桌伴直接回拒绝，不问用户
    if (news) {
      send({ jsonrpc: '2.0', id: requestId, result: { outcome: { outcome: 'selected', optionId: 'reject-once' } } })
      pending.delete(id)
      writeLog?.('permission rejected')
      return id
    }
    onAsk?.({
      id,
      sessionId: sessionId || '',
      toolCallId,
      tool,
      target,
      justification,
      workdir, // 模型给这次命令指定的起始目录（pwsh 的 workdir）：任务窗那头按它解析相对路径
      outside: outsideWorkspace(target, workspace),
      size, // 写文件的新内容有多大（字节，-1 是不知道）
      ...commandGist(target, workspace),
    })
    return id
  }

  return { ask, answer, cancel, pending, denied }
}

// 补丁文字：新闻那一轮仍旧一律拒绝（越权直接拒，不问用户，不弹权限卡）。
// 会话的审批策略是权限预设给的，所以预设也一起换成拒绝。
export function neverApprovalPatchYaml() {
  return [
    '# 新闻那一轮：审批策略照旧一律拒绝，不弹权限卡。',
    '- id: approval',
    '  config:',
    '    policy: never',
    '- id: permission',
    '  config:',
    '    presets:',
    '      sidemate-news:',
    '        sandbox: workspace-write',
    '        approval: never',
    '    defaultPreset: sidemate-news',
    '',
  ].join('\n')
}
