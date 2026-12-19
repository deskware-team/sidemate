// 中途添进来的文件：接着说时新挂上的、干活中挂上跟插的那句一起发的，
// 拷进已经在用的工作区，跟开工那一遍同一套规矩（在 app/workspace/index.mjs）。
// 交给模型的是资源链接（文件在工作区里的那份拷贝），不是名字。
// 只给主进程用（要拷文件）。

import { existsSync, rmSync, statSync, unlinkSync } from 'node:fs'
import { basename, extname, relative, resolve } from 'node:path'
import { chipsOf } from './chips.mjs'
import { t } from '../copy/copy.mjs'
import { loadSkipped } from '../workspace/index.mjs'

// 原件现在什么样：大小 + 修改时间。跟拷进去那会儿一样就是同一份，改了就重新拷
function stampOf(path) {
  try {
    const st = statSync(path)
    return `${st.size}:${st.mtimeMs}`
  } catch {
    return ''
  }
}

// 拷过的：原件路径 → 那份拷贝（在哪儿、拷的时候原件什么样）
function knownOf(task) {
  const map = new Map()
  for (const one of task?.prepared?.copied || []) {
    if (!one || typeof one.from !== 'string' || !one.from) continue
    map.set(resolve(one.from), { to: one.to, stamp: one.stamp || '' })
  }
  // 收不下的（太大、类型不认、原件没了）：再拖也没用，不记就不再试；
  // 被别的程序占着的除外：那次不算，下次再拖照样试
  for (const one of task?.prepared?.skipped || []) {
    if (!one || typeof one.path !== 'string' || !one.path || one.reason === 'unreadable') continue
    const at = resolve(one.path)
    if (!map.has(at)) map.set(at, { to: '', stamp: '' })
  }
  // 重启以后「跳过过的」也认得（记在任务文件夹里）：以前轮次没收下的不再自动重试，
  // 也不跟着下一句不相干的话走（以前重启一次就重试一遍，旧的超大图被夹进新的一句）
  for (const one of loadSkipped(task?.workspace)) {
    const at = resolve(one.path)
    if (!map.has(at)) map.set(at, { to: '', stamp: one.stamp || '' })
  }
  return map
}

// 拷进去：返回这次真拷进去的那几份 { from, to }；没这个能力（测试的假壳）就不动。
// 已经拷过的：原件没改（大小、修改时间都一样）就不再拷；改了就重新拷，名字不变（覆盖工作区里那份旧的）。
// 上回没收下的（太大、读不了、被别的程序占着）不记在这儿：下次再拖照样试。
// 这次跳过的接在 task.prepared.skipped 后面（调用方按前后长度取这次的）
function addFiles(deps, task, paths, log = () => {}) {
  const copy = deps.copyMaterials
  if (typeof copy !== 'function') return []
  const known = knownOf(task)
  const fresh = []
  const targets = new Map()
  for (const path of (Array.isArray(paths) ? paths : []).filter(Boolean)) {
    const at = resolve(path)
    const prev = known.get(at)
    if (prev && (!prev.stamp || prev.stamp === stampOf(path))) continue
    fresh.push(path)
    // 改过的那份：放回原来那个位置，名字不变
    if (prev && prev.to) targets.set(at, prev.to)
  }
  if (!fresh.length) return []
  let more = null
  try {
    more = copy({ workspace: task.workspace, paths: fresh, targets })
  } catch (error) {
    log('copy-more-failed', { error: error?.message || '' })
    return []
  }
  const copied = (more?.copied || []).map((one) => ({ ...one, stamp: one.stamp || stampOf(one.from) }))
  // 重新拷的那几份：原来那条换掉（同一份原件只留一条，模型那边也只看见一次）
  const again = new Set(copied.map((one) => resolve(one.from)))
  task.prepared = {
    ...task.prepared,
    copied: [...(task.prepared.copied || []).filter((one) => !again.has(resolve(one.from))), ...copied],
    skipped: [...(task.prepared.skipped || []), ...(more?.skipped || [])],
  }
  return copied
}

// 老格式（.doc .wps .xls .ppt）：收下了，模型自己转成新格式再读
const OLD_FORMAT = new Set(['.doc', '.wps', '.xls', '.ppt'])

// 这一句带的文件：只有这一句挂上的那几份。整段对话攒下的旧材料不跟着这一句走
// （模型自己还记着，或者工作区里还留着那份拷贝；用户要再用，再拖一次）
function carriedPaths(start, task) {
  return (start?.shown || []).filter((path) => typeof path === 'string' && path && !isFailed(task, path))
}

// 这一句带的文件（当资源链接给模型）：从这一轮备好的那几份里挑出这一句挂的
export function carriedRound(task, start, round) {
  const want = new Set(carriedPaths(start, task).map((one) => resolve(one)))
  return (round || []).filter((one) => one && want.has(resolve(one.from || one.path || '')))
}

// 会话没了、另开一个：模型不记得早先发过的材料。把工作区里那几份列个单子（名字 + 路径），让它自己按需去读
export function knownList(task, start, on, sent = []) {
  if (!on) return ''
  const want = new Set(carriedPaths(start, task).map((one) => resolve(one)))
  const attached = new Set((sent || []).map((one) => resolve(one.path || one.from || '')))
  const list = (task?.prepared?.copied || []).filter((one) => one && one.to && !want.has(resolve(one.from || '')) && !attached.has(resolve(one.to)))
  if (!list.length) return ''
  const names = list.slice(0, 10).map((one) => `${basename(one.to)}（${relOf(task?.workspace, one.to) || basename(one.to)}）`)
  return list.length > 10 ? `${names.join('、')}（${t('knownMore', { count: list.length })}）` : names.join('、')
}

// 给模型的话里说的那几句（桌伴提示）：文件夹里的子文件夹没带进来、老格式要先转成新格式、
// 跟上次一样（没改过）的那几份还在工作区里
export function fileHints({ files = [], known = '' } = {}) {
  const out = []
  // 拖进来的文件夹里的子文件夹 12-15 起整棵拷进来，不再说「子文件夹没带进来」
  if ((files || []).some((one) => OLD_FORMAT.has(extname(String(one?.name || '')).toLowerCase()))) out.push(`${t('deskHint')}${t('oldFormatHint')}`)
  // 跟上次一样的那几份：说清工作区里就是这份，不然它会说「你重发的我没收到」
  // 路径用 / 分开（模型照这个名字找得到）
  const same = (files || []).filter((one) => one?.same === true).map((one) => String(one.rel || one.name || '').replace(/\\/g, '/')).filter(Boolean)
  if (same.length) out.push(`${t('deskHint')}${t('sameHint', { list: same.join('、') })}`)
  // 这段对话之前给过的材料：不跟着这一句发过去了，只说清还在工作区里
  if (known) out.push(`${t('deskHint')}${t('knownHint', { list: known })}`)
  return out
}

// 拷不进来的那几份（被 Word / WPS 占着）：记在 task.prepared.failed 里，
// 别让它们跟着下一句不相干的话走；用户再拖一次才重试
export function markFailed(task, skipped = [], copied = []) {
  if (!task) return
  const failed = new Set(task.prepared?.failed || [])
  for (const one of copied) if (one?.from) failed.delete(resolve(one.from))
  for (const one of skipped) if (one?.reason === 'unreadable' && one.path) failed.add(resolve(one.path))
  task.prepared = { ...task.prepared, failed: [...failed] }
}

// 上一轮没收下的那一份（拷不动）：这一句不带它
export function isFailed(task, path) {
  return typeof path === 'string' && (task?.prepared?.failed || []).includes(resolve(path))
}

// 用户又拖了一次那份：重新试
export function clearFailed(task, paths = []) {
  const failed = task?.prepared?.failed || []
  if (!failed.length) return
  const left = failed.filter((one) => !paths.some((path) => typeof path === 'string' && resolve(path) === one))
  if (left.length === failed.length) return
  task.prepared = { ...task.prepared, failed: left }
}

// 用户在小签里去掉了哪几份：工作区里那份副本也删掉，别让模型还看得见它
export function removeDeleted(prepared, kept) {
  const hold = new Set((kept || []).map((path) => resolve(path)))
  prepared.copied = prepared.copied.filter((one) => {
    if (hold.has(resolve(one.from))) return true
    // 拷进来的是整个文件夹（dir）：连里面的一起删
    try { if (existsSync(one.to)) { if (one.dir) rmSync(one.to, { recursive: true, force: true }); else unlinkSync(one.to) } } catch { /* 删不掉就留着 */ }
    return false
  })
}

// 这一轮带的文件在工作区里的那份拷贝：气泡里的小块靠它
export function chipsOfRound(task, start) {
  const paths = (Array.isArray(start?.shown) ? start.shown : start?.files || []).filter(Boolean)
  return chipsOf({ paths, copied: task?.prepared?.copied || [], skipped: task?.prepared?.skipped || [] })
}

// 这一轮没开起来：文件的小块还是摆出来（工作区里有的照旧指过去）
export function chipsOfFiles(files, task) {
  const paths = (files || []).map((one) => one?.path).filter(Boolean)
  return chipsOf({ paths, copied: task?.prepared?.copied || [], skipped: task?.prepared?.skipped || [] })
}

// 工作区里的相对路径：用户给的文件的副本在 received\ 里，给相对路径模型才找得到
function relOf(workspace, path) {
  if (!workspace || !path) return ''
  const rel = relative(workspace, path)
  return rel && !rel.startsWith('..') ? rel : ''
}

// 提示里点的文件名换成工作区里的相对路径（cite 那边的提示只给文件名，副本在 received\ 里）
export function markReceivedFiles(prompt, copied, workspace) {
  let text = String(prompt ?? '')
  for (const one of Array.isArray(copied) ? copied : []) {
    if (!one || typeof one.to !== 'string') continue
    const name = basename(one.to)
    const rel = relOf(workspace, one.to)
    if (!name || !rel || rel === name) continue
    text = text.split(`《${name}》`).join(`《${rel}》`)
  }
  return text
}

// 这几份拷贝交给模型的样子：路径（绝对）、名字、任务文件夹里的相对路径
// 原件路径 → 工作区里那份副本的相对路径（找不到副本就给文件名）：给模型的话里点名用
export function copiesOfPaths(task, paths) {
  const copied = Array.isArray(task?.prepared?.copied) ? task.prepared.copied : []
  return (Array.isArray(paths) ? paths : []).filter((one) => typeof one === 'string' && one).map((one) => {
    const hit = copied.find((c) => c && c.to && resolve(c.from || '') === resolve(one))
    return (hit && relOf(task?.workspace, hit.to)) || basename(one)
  })
}

export function copiesOf(task, copied) {
  return (Array.isArray(copied) ? copied : [])
    .filter((one) => one && typeof one.to === 'string' && one.to)
    .map((one) => ({ path: one.to, name: basename(one.to), rel: relOf(task?.workspace, one.to) }))
}

// 干活中挂上的文件跟插进去的那句一起发：先拷进工作区，插进去的那句带上这几份的链接。
// 返回气泡里的小块、这几份文件、这次没收下的那几份（skipped）；没有要带的返回 null。
export function steerFiles(deps, task, files, log) {
  const paths = (Array.isArray(files) ? files : []).map((one) => one?.path).filter(Boolean)
  if (!paths.length || !task?.workspace) return null
  const before = task.prepared.skipped?.length || 0
  const copied = addFiles(deps, task, paths, log)
  const chips = chipsOf({ paths, copied: task.prepared.copied || [], skipped: task.prepared.skipped || [] })
  return { chips, files: copiesOf(task, copied), skipped: (task.prepared.skipped || []).slice(before) }
}

// 接着说时新挂上的文件（贴的、干活中拖进来的）：拷进这个工作区，这几份交给模型。
// 以前拷过、这次没改过的：不重拷，可也得指给模型（不然它说「你重发的我没收到」）。
// same 记的是「跟上次一样」（这一句里挂着的、但内容没改）
export function freshFiles(deps, task, paths, log) {
  const list = (Array.isArray(paths) ? paths : []).filter(Boolean)
  const before = new Map((task?.prepared?.copied || []).map((one) => [resolve(one.from || ''), one.stamp || '']))
  const copied = addFiles(deps, task, list, log)
  const out = []
  const seen = new Set()
  for (const one of copied) {
    const at = resolve(one.from)
    out.push({ from: at, path: one.to, name: basename(one.to), rel: relOf(task?.workspace, one.to), same: before.has(at) && before.get(at) === (one.stamp || '') })
    seen.add(at)
  }
  for (const path of list) {
    const at = resolve(path)
    if (seen.has(at)) continue
    const old = (task?.prepared?.copied || []).find((one) => one?.from && resolve(one.from) === at && one.to)
    if (!old) continue
    out.push({ from: at, path: old.to, name: basename(old.to), rel: relOf(task?.workspace, old.to), same: true })
    seen.add(at)
  }
  task.roundFiles = out
  return out
}

// 重试这一轮带的文件：就是这一句自己带的那几份（以前各轮的材料不重发，模型那边还记得）。
// 工作区里已经拷过的按原件对回去，缺的那几份（比如上一轮没来得及拷）补拷进来。
export function retryFiles(deps, task, paths, log) {
  const want = new Set((paths || []).filter(Boolean).map((one) => resolve(one)))
  if (!want.size) return []
  const fresh = freshFiles(deps, task, [...want], log)
  const had = copiesOf(task, (task.prepared.copied || []).filter((one) => want.has(resolve(one.from))))
  const seen = new Set(fresh.map((one) => one.path))
  return [...fresh, ...had.filter((one) => !seen.has(one.path))]
}
