import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { appRoot, appPaths, taskFolderName, taskLayout } from '../paths.mjs'
import { BOT_OWN, ROUTINE_OUT, WORK_DIR, botIdOf, botWorkDir } from '../bots/index.mjs'

// 工作区和原件。每个任务在 %LOCALAPPDATA%\sidemate\tasks 下自己一个文件夹（名字是 14 位数字），
// dsh 只在那里干活，绝不把用户的文件夹当工作区。
// 原件只拷副本进来（拷进任务文件夹里的 received\），一个字不动，也不盯着它变没变。
// 干活的程序写不出工作区，靠的是 dsh 自己的沙箱（默认只许写工作区）。
// 顺序：prepareTask → 驱动层起进程 → 收场（成品留在任务文件夹根目录）。用户收完再 clearWorkspace。
// 清目录逐个删。dsh 改过权限以后，一次删一整棵会报成功，其实还在。

// 常见的材料类型（预览窗左栏认哪些算材料）。拷进工作区不看这个（12-15 起什么类型、多大都照拷，交给模型自己的工具读）
// 老格式（.doc .wps .xls .ppt）模型自己用 office_convert 转成新格式再读
export const MATERIAL_EXTENSIONS = Object.freeze(['.docx', '.xlsx', '.pptx', '.pdf', '.csv', '.md', '.txt', '.doc', '.wps', '.xls', '.ppt', '.png', '.jpg', '.jpeg', '.webp'])

// 用户拖进来 / 贴进来的文件副本放这个文件夹里（任务文件夹的 received\）
export const RECEIVED_NAME = 'received'
// 没收下的那几份记在任务文件夹的 .sidemate 里：重启以后还认得，
// 以前轮次跳过的（太大、坏图、类型不认）不再自动重试，也不跟着下一句不相干的话走
const SKIPPED_NAME = 'skipped.json'
// Word / WPS 开着文档时的临时文件：~$ 开头、.~ 开头。收产出时也不认它们
const LOCKED_CODES = new Set(['EBUSY', 'EPERM', 'EACCES'])

export function isTempName(name) {
  const text = String(name || '')
  return text.startsWith('~') || text.startsWith('.~')
}

// 任务文件夹的名字：年月日时分 + 两位随机数（14 位数字）。
// 撞了名就重摇那两位随机数：同一个任务不会跟别的一个撞文件夹。
function makeTaskDir(parent, now, random) {
  for (let n = 0; n < 100; n += 1) {
    const name = taskFolderName(now, random)
    const dir = join(parent, name)
    if (!existsSync(dir)) return dir
  }
  throw new Error('too many tasks in one minute')
}

// 桌伴自己建的工作区：tasks\ 下一层的任务文件夹，或者 bots\ 下一层的 bot 文件夹（0.5 起）
// bot 干活的地方：bots\<编号>\资料\
function isBotWork(target, root) {
  return basename(target) === WORK_DIR && Boolean(botIdOf(root, resolve(target, '..')))
}

export function isDeskWorkspace(dir, root = appRoot()) {
  const target = resolve(dir)
  // bot 干活的地方：bots\<编号>\资料\（老记录里记的是 bot 文件夹本身，也认）
  if (botIdOf(root, target)) return true
  if (isBotWork(target, root)) return true
  const rel = relative(resolve(appPaths(root).tasks), target)
  return rel.length > 0 && rel !== '..' && !rel.includes('/') && !rel.includes('\\') && !isAbsolute(rel)
}

function isRealDir(path) {
  try {
    const st = lstatSync(path)
    return st.isDirectory() && !st.isSymbolicLink()
  } catch {
    return false
  }
}

function taskDir(root, now, random) {
  const parent = appPaths(root).tasks
  mkdirSync(parent, { recursive: true })
  return makeTaskDir(parent, now, random)
}

// 什么都没拖、拖了几个文件，都算 files；正好一个文件夹算 folder
function classify(paths) {
  if (paths.length === 1 && isRealDir(paths[0])) return 'folder'
  return 'files'
}

function sourceList(kind, paths) {
  if (kind === 'folder') {
    try {
      return readdirSync(paths[0]).sort((a, b) => a.localeCompare(b, 'zh')).map(name => join(paths[0], name))
    } catch {
      throw new Error('cannot read this folder')
    }
  }
  return paths
}

// 原件现在什么样（大小 + 修改时间）：靠它认出「这份还是原来那份」
function stampOf(path) {
  try {
    const st = lstatSync(path)
    return `${st.size}:${st.mtimeMs}`
  } catch {
    return ''
  }
}

// 记着的那些没收下的（重启以后也认得）
export function loadSkipped(workspace) {
  const target = String(workspace ?? '')
  if (!target) return []
  try {
    const list = JSON.parse(readFileSync(join(taskLayout(resolve(target)).process, SKIPPED_NAME), 'utf8'))
    return (Array.isArray(list) ? list : []).filter((one) => one && typeof one.path === 'string' && one.path)
  } catch {
    return []
  }
}

// 记下这一批没收下的（跟以前记的合在一起：同一份只留一条）。
// 被别的程序占着的不记：那次不算，用户再拖照样试。
export function rememberSkipped(workspace, list) {
  const target = resolve(workspace ?? '')
  if (!target) return
  const items = (Array.isArray(list) ? list : []).filter((one) => one && typeof one.path === 'string' && one.path && one.reason !== 'unreadable' && one.reason !== 'subfolder')
  if (!items.length) return
  try {
    const dir = taskLayout(target).process
    mkdirSync(dir, { recursive: true })
    const map = new Map(loadSkipped(target).map((one) => [resolve(one.path), one]))
    for (const one of items) map.set(resolve(one.path), { path: one.path, reason: one.reason, stamp: stampOf(one.path) })
    writeFileSync(join(dir, SKIPPED_NAME), `${JSON.stringify([...map.values()])}\n`, 'utf8')
  } catch { /* 记不上就算了，不挡干活 */ }
}

function judge(path) {
  let st
  try {
    st = lstatSync(path)
  } catch {
    return { take: 'skip', reason: 'not-found' }
  }
  // 符号链接和目录联接不拷。硬链接看起来像普通文件，拷走的是内容，链接关系不进工作区。
  if (st.isSymbolicLink()) return { take: 'skip', reason: 'link' }
  if (!st.isFile()) return { take: 'skip', reason: 'not-a-file', dir: st.isDirectory() }
  const name = basename(path)
  if (name.toLowerCase() === '.env') return { take: 'skip', reason: 'env-file' }
  // Word / WPS 开着文档时的临时文件（~$开头、.~开头）：不拷
  if (name.startsWith('~') || name.startsWith('.~')) return { take: 'skip', reason: 'temp-file' }
  // 12-15 审：不做输入限制（照 dsh / OpenClaw），什么类型、多大、坏图大图都照拷，读不读得了交给模型自己的工具
  // stamp：拷进去那会儿原件的样子（大小 + 修改时间），以后靠它认出「这份改过了」
  return { take: 'copy', size: st.size, stamp: `${st.size}:${st.mtimeMs}` }
}

// 拖进来的文件夹里的子文件夹：整棵照拷（12-15 起不再只收第一层）。链接、临时文件、.env 不拷；拷不了的（被占着）记成 unreadable
function copyTree(dir, dest, copied, skipped) {
  mkdirSync(dest, { recursive: true })
  let names = []
  try { names = readdirSync(dir).sort((a, b) => a.localeCompare(b, 'zh')) } catch { skipped.push({ path: dir, reason: 'unreadable' }); return }
  for (const name of names) {
    const from = join(dir, name)
    const decision = judge(from)
    if (decision.take === 'skip') {
      if (decision.reason === 'not-a-file' && decision.dir) copyTree(from, join(dest, name), copied, skipped)
      else if (decision.reason !== 'temp-file') skipped.push({ path: from, reason: decision.reason })
      continue
    }
    const to = join(dest, name)
    try {
      copyFileSync(from, to)
    } catch (error) {
      if (!LOCKED_CODES.has(String(error?.code || ''))) throw error
      skipped.push({ path: from, reason: 'unreadable' })
      continue
    }
    copied.push({ from, to, stamp: decision.stamp })
  }
}

function uniqueName(dir, name) {
  if (!existsSync(join(dir, name))) return name
  const ext = extname(name)
  const stem = basename(name, ext)
  for (let n = 2; n < 10000; n += 1) {
    const candidate = `${stem}-${n}${ext}`
    if (!existsSync(join(dir, candidate))) return candidate
  }
  throw new Error('too many files with the same name')
}

// targets：重新拷的那几份（原件改过了）指定放哪儿 —— 覆盖原来那份，名字不变（不变成「周报-2」）
function copyIn(entries, workspace, targets = null) {
  const copied = []
  const skipped = []
  for (const path of entries) {
    const decision = judge(path)
    if (decision.take === 'skip') {
      // 文件夹（拖进来的文件夹里的子文件夹、跟文件一起拖进来的文件夹）：整棵照拷，名字照旧（重名加 -2）。
      // 记成一条（原件那个文件夹 → 拷进来的那个文件夹，dir: true）：小签、「拷过了没有」、去掉小签删副本都照这一条认，
      // 交给模型的也是这个文件夹（它用自己的工具往里看）
      if (decision.reason === 'not-a-file' && decision.dir) {
        const to = (targets && targets.get(path)) || join(workspace, uniqueName(workspace, basename(path)))
        const inner = []
        copyTree(path, to, inner, skipped)
        copied.push({ from: path, to, stamp: stampOf(path), dir: true, count: inner.length })
        continue
      }
      if (decision.reason !== 'temp-file') skipped.push({ path, reason: decision.reason })
      continue
    }
    const to = (targets && targets.get(path)) || join(workspace, uniqueName(workspace, basename(path)))
    try {
      copyFileSync(path, to)
    } catch (error) {
      // 读不了（被 Word / WPS 锁着、没权限）：跳过这一份，记成 unreadable，别的照常拷
      if (!LOCKED_CODES.has(String(error?.code || ''))) throw error
      skipped.push({ path, reason: 'unreadable' })
      continue
    }
    copied.push({ from: path, to, stamp: decision.stamp })
  }
  return { copied, skipped }
}

// 中途加材料（接着说时贴的图、贴的长文字）：拷进已经在用的工作区，
// 跟开工那一遍同一套规矩（什么都照拷，链接、临时文件、.env 不拷）。
export function copyMaterials({ workspace, paths, targets } = {}) {
  const target = resolve(workspace ?? '')
  if (!target) throw new Error('no workspace yet')
  const list = (Array.isArray(paths) ? paths : []).filter((path) => typeof path === 'string' && path).map((path) => resolve(path))
  // 用户给的文件副本都放 received\：跟成品（根目录）分开，算产出时也不把它们当产出
  const received = taskLayout(target).received
  mkdirSync(received, { recursive: true })
  const brought = copyIn(list, received, targets instanceof Map ? targets : null)
  rememberSkipped(target, brought.skipped)
  return brought
}

// 桌伴自己查出来的：不能在原件所在的文件夹里干活。正常走不到这里，真走到了算没归上类的（Si901）
function originalsFolderError() {
  return new Error('cannot work in the folder of the originals')
}

export function prepareTask(input = {}) {
  const paths = (input.paths ?? []).map(path => resolve(path))
  const root = resolve(input.root ?? appRoot())
  const now = input.now ?? new Date()
  const kind = classify(paths)
  const sourceDir = kind === 'folder' ? paths[0] : undefined
  // 什么都没拖、只说了一句话也是一个任务：一样在 tasks\ 下建自己的文件夹（14 位数字）
  const workspace = taskDir(root, now, input.random)
  if (!isDeskWorkspace(workspace, root)) throw originalsFolderError()
  if (sourceDir && resolve(sourceDir) === resolve(workspace)) throw originalsFolderError()
  mkdirSync(workspace, { recursive: true })
  // 用户拖进来的文件：副本拷进任务文件夹里的 received\
  const received = taskLayout(workspace).received
  mkdirSync(received, { recursive: true })
  const brought = copyIn(sourceList(kind, paths), received)
  rememberSkipped(workspace, brought.skipped)
  return {
    kind,
    workspace,
    sourceDir,
    ...brought,
    snapshot: snapshotWorkspace(workspace),
  }
}

// 一个 bot 的一轮（0.5 起）：工作区就是这个 bot 的文件夹，不另建；拖进来的照旧拷进它的 received\，留在资料里。
// 跟 prepareTask 同一套规矩（什么都照拷、子文件夹整棵拷；链接、临时文件、.env 不拷）
export function prepareBot(input = {}) {
  const root = resolve(input.root ?? appRoot())
  // 在 bot 的 files\ 里干（界面上叫「资料」）：成品、拖进来的材料都在这里；bot 自己的规矩、记忆在上一层，不跟成品混
  const workspace = botWorkDir(root, input.botId)
  const paths = (input.paths ?? []).map((path) => resolve(path))
  // 拖进来的文件夹一律整棵拷成 received\<文件夹名>\，只拖一个也不拆开（12-15 x7b）：
  // bot 的 received 是这段对话一直共用的，拆开了伙伴不知道是哪个文件夹的，份数也数错
  // 拖的正是这个 bot 的资料或它上面几层：拷进自己里面没完没了，照旧当「在原件的文件夹里干活」
  const own = resolve(workspace)
  if (paths.some((path) => isRealDir(path) && !relative(path, own).startsWith('..') && !isAbsolute(relative(path, own)))) throw originalsFolderError()
  mkdirSync(workspace, { recursive: true })
  const received = taskLayout(workspace).received
  mkdirSync(received, { recursive: true })
  const brought = copyIn(paths, received)
  rememberSkipped(workspace, brought.skipped)
  return { kind: 'files', workspace, sourceDir: undefined, ...brought, snapshot: snapshotWorkspace(workspace) }
}

// 走一遍目录里的文件：点开头的、锁文件、快捷方式都不算。
// onFile 拿到绝对路径和相对 root 的路径。
function eachFile(dir, root, onFile) {
  let names
  try {
    names = readdirSync(dir)
  } catch {
    return
  }
  for (const name of names) {
    // 点开头的是干活时留下的内部文件，不算出产。用户给的副本（received\）也不算：那是原件的拷贝，不是产出。
    // ~$ 开头、.~ 开头的锁文件是 Word 开着文档时留下的，不算出产。
    if (name.startsWith('.')) continue
    if (name === RECEIVED_NAME) continue
    if (isTempName(name)) continue
    // bot 文件夹根上它自己的那几样（规矩、记忆、每天的记录…）、「资料」里定时任务每期的产出，不算这一轮的产出
    if (dir === root && (BOT_OWN.includes(name) || name === ROUTINE_OUT)) continue
    const path = join(dir, name)
    let st
    try {
      st = lstatSync(path)
    } catch {
      continue
    }
    if (st.isSymbolicLink()) continue
    if (st.isDirectory()) eachFile(path, root, onFile)
    else if (st.isFile()) onFile(path, relative(root, path))
  }
}

function walkFiles(dir, root, out) {
  eachFile(dir, root, (_path, rel) => out.push(rel))
}

// 目录里的文件（绝对路径）：干活时看哪些是新出的，就用这一份。
export function listFiles(root) {
  const out = []
  eachFile(root, root, (path) => out.push(path))
  return out
}

export function snapshotWorkspace(workspace) {
  const out = []
  walkFiles(workspace, workspace, out)
  return out.sort((a, b) => a.localeCompare(b, 'zh'))
}

function removeTree(path) {
  const st = lstatSync(path)
  if (st.isSymbolicLink()) {
    try {
      unlinkSync(path)
    } catch {
      rmdirSync(path)
    }
    return
  }
  if (st.isDirectory()) {
    for (const name of readdirSync(path)) removeTree(join(path, name))
    rmdirSync(path)
    return
  }
  unlinkSync(path)
}

// 只清里面的东西，任务文件夹本身留着（空了也留）：历史里那条对话还指着它，从历史打开还能接着聊；
// 名字也不会空出来给同一天开头一样的另一个任务用。
// 成品留在任务文件夹根目录（那是交给用户的东西，不清）；用户给的副本（received\）和别的子目录清掉。
export function clearWorkspace(dir, root = appRoot()) {
  const target = resolve(dir)
  const base = resolve(root)
  // bot 的文件夹、它的「资料」一律不清：记忆（memory\）、拖进来的材料（received\）都要留着
  if (botIdOf(base, target) || isBotWork(target, base)) return
  if (!isDeskWorkspace(target, base)) throw new Error('can only clear desk workspaces')
  if (!existsSync(target)) return
  const layout = taskLayout(target)
  for (const name of readdirSync(target)) {
    // 过程目录留着：对话记录（.sidemate\conversation.json）在里头，用户删掉任务文件夹那条历史才没。
    // 里头别的过程文件清掉。
    if (name === '.sidemate') {
      clearProcessDir(layout.process, layout.conversation)
      continue
    }
    const path = join(target, name)
    // 根目录下的文件是成品：留着
    let st = null
    try {
      st = lstatSync(path)
    } catch {
      continue
    }
    if (st.isFile() && !st.isSymbolicLink()) continue
    removeTree(path)
  }
}

// 过程目录：对话记录和每轮成品早先的版本（versions\，旧卡片打开的是它，见 app/task/outputs.mjs）留着，别的过程文件删掉
function clearProcessDir(dir, keep) {
  let names = []
  try {
    names = readdirSync(dir)
  } catch {
    return
  }
  for (const name of names) {
    const path = join(dir, name)
    if (resolve(path) === resolve(keep) || name === 'versions') continue
    removeTree(path)
  }
}
