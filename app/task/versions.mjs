// 每一轮开工前把根目录上的成品留一份版本：改过的才留，一个文件最多留 10 份，拷不动就跳过。
// 版本放在 .sidemate\versions\before\<文件名>\<时间>.<扩展名>；
// 每轮做出来的那一份在 .sidemate\versions\<第几轮>\ 里（./outputs.mjs 的 keepVersion），两处不混。
// 只给主进程用（要读写文件）。

import { closeSync, copyFileSync, lstatSync, mkdirSync, openSync, readdirSync, statSync, unlinkSync, utimesSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { isTempName } from '../workspace/index.mjs'
import { KEEP_MAX } from './outputs.mjs'
import { processBase } from './process-dir.mjs'
import { t } from '../copy/copy.mjs'

const PROCESS_NAME = '.sidemate'
const VERSIONS_NAME = 'versions'
// 开工前留的那一份放在这个子文件夹里（跟按轮次分的 <第几轮> 隔开）
const BEFORE_NAME = 'before'

// 一个文件最多留几份版本，多的把最老的删掉
export const MAX_VERSIONS = 10

// 只留这些成品（Word / 表格 / 幻灯片 / 文字稿）
const EXTENSIONS = new Set(['.docx', '.doc', '.xlsx', '.xls', '.pptx', '.ppt', '.md', '.csv', '.txt'])

function stamp(at = new Date()) {
  const p = (n, w = 2) => String(n).padStart(w, '0')
  return `${at.getFullYear()}${p(at.getMonth() + 1)}${p(at.getDate())}-${p(at.getHours())}${p(at.getMinutes())}${p(at.getSeconds())}-${p(at.getMilliseconds(), 3)}`
}

// 那个文件夹里已有的版本，按时间从老到新
function listVersions(dir) {
  let names = []
  try { names = readdirSync(dir, { withFileTypes: true }) } catch { return [] }
  const out = []
  for (const one of names) {
    if (!one.isFile()) continue
    const path = join(dir, one.name)
    let st = null
    try { st = statSync(path) } catch { continue }
    out.push({ name: one.name, path, at: st.mtimeMs, size: st.size })
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

// 一层一层往下建目录，碰到链接（目录联接）或者不是目录的就停，免得被引到工作文件夹外面去写
function realDir(workspace, parts) {
  let at = workspace
  for (const part of parts) {
    at = join(at, part)
    let st = null
    try { st = lstatSync(at) } catch {
      try { mkdirSync(at) } catch { return '' }
      continue
    }
    if (st.isSymbolicLink() || !st.isDirectory()) return ''
  }
  return at
}

// 留太多了：把最老的删掉
function prune(dir, log) {
  const all = listVersions(dir)
  for (const one of all.slice(0, Math.max(0, all.length - MAX_VERSIONS))) {
    try { unlinkSync(one.path) } catch { /* 删不掉就留着 */ }
  }
  if (all.length > MAX_VERSIONS) log('version-prune', { dir, kept: MAX_VERSIONS })
}

// 这一轮开工前：根目录上的成品，改过的各留一份
export function snapshotVersions(workspace, { log = () => {} } = {}) {
  const saved = []
  if (!workspace) return saved
  let names = []
  try { names = readdirSync(workspace, { withFileTypes: true }) } catch { return saved }
  for (const one of names) {
    if (!one.isFile() || one.name.startsWith('.')) continue
    if (isTempName(one.name)) continue
    const ext = extname(one.name).toLowerCase()
    if (!EXTENSIONS.has(ext)) continue
    const path = join(workspace, one.name)
    let st = null
    try {
      if (lstatSync(path).isSymbolicLink()) continue // 链接出去的别拷
      st = statSync(path)
    } catch { continue }
    // 太大的不拷（旧卡片就还指着根上那份）
    if (st.size > KEEP_MAX) {
      log('version-skip', { file: one.name, reason: 'too-large', size: st.size })
      continue
    }
    // 文件夹用带扩展名的全名：报告.docx 和 报告.md 各留各的；伙伴的留到 files 外面那层（./process-dir.mjs）
    const dir = realDir(processBase(workspace), [PROCESS_NAME, VERSIONS_NAME, BEFORE_NAME, one.name])
    if (!dir) {
      log('version-skip', { file: one.name, reason: 'no-dir' })
      continue
    }
    const old = listVersions(dir)
    const newest = old[old.length - 1]
    // 上一份版本留的时候它就是现在这样：没动过，不留（只比修改时间和大小，不读内容）
    if (newest && newest.size === st.size && Math.abs(newest.at - st.mtimeMs) < 2) continue
    let to = ''
    try {
      to = join(dir, `${stamp()}${ext}`)
      copyFileSync(path, to)
      // 把修改时间改成原来那份的：下一轮拿它比有没有动过
      try { utimesSync(to, new Date(st.atimeMs), new Date(st.mtimeMs)) } catch { /* 改不了就留着 */ }
    } catch (error) {
      // 拷不动（文件在 Word 里开着、权限不对）：跳过，别挡这一轮
      log('version-skip', { file: one.name, error: String(error?.code || error?.message || error) })
      continue
    }
    saved.push(to)
    prune(dir, log)
  }
  return saved
}

// 写入前留一份早先的版本：权限卡弹出来的时候调（app/task/grants.mjs），用户点不点都留，写坏了能找回来。
// 跟每轮开工前留的那一份放在一起（versions\before\<文件名>\ 里），一个文件最多留 MAX_VERSIONS 份
export function keepBefore(workspace, path, { log = () => {} } = {}) {
  if (!workspace || !path) return ''
  let st = null
  try {
    st = lstatSync(path)
    if (st.isSymbolicLink() || !st.isFile()) return ''
  } catch { return '' }
  if (st.size > KEEP_MAX) {
    log('version-skip', { file: basename(path), reason: 'too-large', size: st.size })
    return ''
  }
  const name = basename(path)
  const dir = realDir(processBase(workspace), [PROCESS_NAME, VERSIONS_NAME, BEFORE_NAME, name])
  if (!dir) return ''
  const to = join(dir, `${stamp()}${extname(name)}`)
  try {
    copyFileSync(path, to)
  } catch (error) {
    log('version-skip', { file: name, error: String(error?.code || error?.message || error) })
    return ''
  }
  prune(dir, log)
  return to
}

// 那个文件留过几份版本（给界面 / 测试看）
export function versionCount(workspace, name) {
  const dir = join(processBase(workspace), PROCESS_NAME, VERSIONS_NAME, BEFORE_NAME, basename(name))
  return listVersions(dir).length
}

// 这一轮开工前：资料根上被别的程序占着、写不进去的那几份（Word / WPS / Excel 开着时就这样）。
// 12-16 x12：文件被 Word 开着，伙伴用 Python 存会报 Permission denied，dsh 的沙箱把这句当成「被沙箱挡了」、
// 提示它申请更高权限，它就去查权限、列整台电脑的进程。照社区的做法不加规矩，只把我们知道的事实告诉它（session 那头带一句）。
// 只试着以读写方式打开一下就关，不读不写内容；打开不了的码是 EBUSY / EPERM / EACCES
const OFFICE = new Set(['.docx', '.doc', '.xlsx', '.xls', '.pptx', '.ppt'])
const LOCKED_CODES = new Set(['EBUSY', 'EPERM', 'EACCES'])
export function lockedFiles(workspace) {
  const out = []
  if (!workspace) return out
  let names = []
  try { names = readdirSync(workspace, { withFileTypes: true }) } catch { return out }
  for (const one of names) {
    if (!one.isFile() || one.name.startsWith('.') || isTempName(one.name) || !OFFICE.has(extname(one.name).toLowerCase())) continue
    let fd = null
    try { fd = openSync(join(workspace, one.name), 'r+') } catch (error) { if (LOCKED_CODES.has(String(error?.code || ''))) out.push(one.name) } finally { if (fd !== null) try { closeSync(fd) } catch { /* 关不掉不管 */ } }
  }
  return out
}

// 给伙伴的话前面带的那一句（没有被占着的就空串）
export function lockedNote(workspace) {
  const list = lockedFiles(workspace)
  return list.length ? `${t('deskHint')}${t('lockedHint', { list: list.join('、') })}` : ''
}
