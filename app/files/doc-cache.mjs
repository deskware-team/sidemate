// 读过的文件不再读（0.5.1）：一份文件读成文字（./read_document.py，照 MarkItDown 的分格式做法，用随包 Python），
// 按文件内容的 sha256 存在桌伴数据目录 data\parsed\ 下；同一份内容（不管叫什么名字、在哪、哪个伙伴来读）下次直接给存的，
// 不再起 Python、不再解析。存的只在这台电脑上（跟伙伴的资料一样不上传）。
// 一次只回一段（CHUNK 个字），长的告诉模型还有多少、下次从哪接着读，别一下把上下文塞满。
// 纯 node（不引 electron）。

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { extname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { t } from '../copy/copy.mjs'

export const SUPPORTED = Object.freeze(['.docx', '.pptx', '.xlsx', '.xlsm', '.pdf', '.txt', '.md', '.csv'])
// 太大的不读（一份 200 MB 的 PDF 读成文字也没法给模型）
export const FILE_MAX = 100 * 1024 * 1024
// 一次回给模型多少字
export const CHUNK = 30_000
// 存多少份：多了删最早的
export const KEEP = 500
// 缓存一共占多少：一份 57 MB 的 txt 解出来就几十 MB，只按份数删不住
export const CACHE_MAX_BYTES = 200 * 1024 * 1024
const SCRIPT = fileURLToPath(new URL('./read_document.py', import.meta.url))

// 文件内容的 sha256（流式读，不整个读进内存）
export function hashFile(path) {
  return new Promise((done, fail) => {
    const hash = createHash('sha256')
    createReadStream(path).on('error', fail).on('data', (chunk) => hash.update(chunk)).on('end', () => done(hash.digest('hex')))
  })
}

// 默认的解析：起随包 Python 跑 read_document.py，回 { ok, kind, text } / { ok: false, error }
export function runReader(python, path, { timeoutMs = 120_000 } = {}) {
  // 写进文字里的小标（第几页、备注……）从 app/copy 拿，放进环境变量交给脚本
  const labels = JSON.stringify({ page: t('readDoc.labels.page'), notes: t('readDoc.labels.notes'), moreRows: t('readDoc.labels.moreRows'), emptySheet: t('readDoc.labels.emptySheet'), noText: t('readDoc.labels.noText') })
  return new Promise((done) => {
    execFile(python, ['-I', SCRIPT, path], { windowsHide: true, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf-8', SIDEMATE_READ_LABELS: labels } }, (error, stdout) => {
      if (error && !stdout) return done({ ok: false, error: 'failed', detail: String(error.message || '').slice(0, 300) })
      try { done(JSON.parse(String(stdout).trim().split(/\r?\n/).pop())) } catch { done({ ok: false, error: 'failed', detail: 'bad output' }) }
    })
  })
}

// 删缓存：份数和总大小两个上限都守着，超了就从最老的（mtime 最小）开始删。
// keep：刚写的那份，不删（就算它最大、就算超了上限也不删它）。
export function prune(dir, keep = '', { maxBytes = CACHE_MAX_BYTES } = {}) {
  let names = []
  try { names = readdirSync(dir).filter((one) => one.endsWith('.json')) } catch { return }
  if (!names.length) return
  const aged = []
  for (const name of names) {
    try {
      const st = statSync(join(dir, name))
      aged.push({ name, at: st.mtimeMs, size: st.size })
    } catch { /* 读不到大小的不算进总大小，也不删（可能正被别的进程拿着） */ }
  }
  aged.sort((a, b) => a.at - b.at)
  let total = aged.reduce((sum, one) => sum + one.size, 0)
  let left = names.length
  for (const one of aged) {
    if (left <= KEEP && total <= maxBytes) break
    if (one.name === keep) continue
    rmSync(join(dir, one.name), { force: true })
    total -= one.size
    left -= 1
  }
}

// 读：回 { ok, text（这一段）, total（全文多少字）, offset, next（还有就是下一段从哪起，没了是 null）, cached, kind } 或 { ok: false, error }
// cacheDir：data\parsed；python：随包 python.exe；read 可换成假的（测试）
export async function readDocument({ path, offset = 0, cacheDir, python, read = runReader }) {
  const target = typeof path === 'string' && isAbsolute(path) ? resolve(path) : ''
  if (!target) return { ok: false, error: 'badPath' }
  const ext = extname(target).toLowerCase()
  if (!SUPPORTED.includes(ext)) return { ok: false, error: 'unsupported', ext }
  let size = 0
  try { const st = statSync(target); if (!st.isFile()) return { ok: false, error: 'badPath' }; size = st.size } catch { return { ok: false, error: 'missing' } }
  if (size > FILE_MAX) return { ok: false, error: 'tooBig' }
  const sha = await hashFile(target)
  const file = join(cacheDir, `${sha}.json`)
  let entry = null
  let cached = false
  try { entry = JSON.parse(readFileSync(file, 'utf8')); cached = typeof entry?.text === 'string' } catch { entry = null }
  // 命中就 touch 一下 mtime：常用的那份不算「最老的」，别被删
  if (cached) { try { const now = new Date(); utimesSync(file, now, now) } catch { /* touch 不了不影响读 */ } }
  if (!cached) {
    const got = await read(python, target)
    // 脚本说的这几种（空文件、加了密码、老版改了后缀）原样传出去，别的当解析失败
    if (!got?.ok || typeof got.text !== 'string') {
      const known = ['unsupported', 'empty', 'encrypted', 'oldFormat']
      return { ok: false, error: known.includes(got?.error) ? got.error : 'failed', detail: got?.detail || '' }
    }
    entry = { sha, kind: got.kind || ext.slice(1), text: got.text, at: Date.now() }
    try {
      mkdirSync(cacheDir, { recursive: true })
      writeFileSync(`${file}.tmp`, JSON.stringify(entry), 'utf8')
      renameSync(`${file}.tmp`, file)
      prune(cacheDir, `${sha}.json`)
    } catch { /* 存不下：这次照样回，下次再解析 */ }
  }
  const total = entry.text.length
  const from = Math.max(0, Math.min(total, Math.floor(Number(offset) || 0)))
  const text = entry.text.slice(from, from + CHUNK)
  const end = from + text.length
  return { ok: true, text, total, offset: from, next: end < total ? end : null, cached, kind: entry.kind }
}
