// 按内容找电脑里的文件（0.5.1）：照 PowerToys Run 的 Indexer 插件（MIT，微软），
// 不自己建索引、不扫硬盘，只查 Windows 自带的搜索索引（SystemIndex，OLE DB）；一次只拿前几十条，毫秒级、不吃 CPU。
// 跟 PowerToys 一样只用 CONTAINS（全文索引，快）；FREETEXT 实测要十几秒，不用。
// 范围是用户定的那几个文件夹（设置「找文件的范围」，默认文档、桌面、下载）加上这个伙伴的参考文件夹（app/bots/folders.mjs），
// 不在里面的找不到（卡上的验收：把「下载」删了，下载里的就找不到了）。
// 一个「找文件」工具、底下按系统换：现在只有 Windows 这一层；0.6 上 Mac（Spotlight）、Linux 再补。
// 纯 node（不引 electron）：查询交给 run（默认起一个 PowerShell，SQL 用 base64 传进去，不拼命令行）。

import { execFile } from 'node:child_process'
import { readdir, stat } from 'node:fs/promises'
import { extname, isAbsolute, join, resolve } from 'node:path'

// 一次最多拿几条候选（拿多一点，过滤隐藏目录以后再截）；回给模型最多几条
export const FETCH_TOP = 60
export const RESULT_MAX = 20
// 关键词最多几个、每个最长几个字
const TERMS_MAX = 6
const TERM_LEN = 40
// 按文件名找（内容搜不到时用）：最多看几个文件、最多回几份、最深几层、限时多久
export const NAME_SCAN_MAX = 2000
export const NAME_RESULT_MAX = 20
const NAME_DEPTH_MAX = 5
const NAME_SCAN_MS = 4000

// 文件类型 → 扩展名（模型说「只要 Word」这种）
export const KINDS = Object.freeze({
  word: ['.docx', '.doc', '.wps', '.rtf'],
  excel: ['.xlsx', '.xls', '.csv', '.et'],
  ppt: ['.pptx', '.ppt', '.dps'],
  pdf: ['.pdf'],
  text: ['.txt', '.md'],
  image: ['.png', '.jpg', '.jpeg', '.bmp', '.gif', '.webp'],
})

// 用户那句拆成关键词：空白和标点隔开，去掉引号、通配符这些会弄坏查询的字；太长的截断，最多 TERMS_MAX 个
// 纯符号的词（--、= 这种不含字母数字汉字的）丢掉：留着 Windows 搜索会当查询语法报错的
export function termsOf(query) {
  const out = []
  const seen = new Set()
  for (const one of String(query ?? '').split(/[\s,，、;；。!！?？:：()（）[\]【】<>《》"'“”‘’`*%_|\\/=]+/)) {
    const word = one.trim().slice(0, TERM_LEN)
    if (!word || !/[\p{L}\p{N}]/u.test(word)) continue
    const id = word.toLowerCase()
    if (seen.has(id)) continue
    seen.add(id)
    out.push(word)
    if (out.length >= TERMS_MAX) break
  }
  return out
}

// 一个文件夹 → SCOPE 那一段的 URL（file:C:/Users/…）；单引号双写
const scopeUrl = (dir) => `file:${resolve(dir).replace(/\\/g, '/')}`.replace(/'/g, "''")

// 拼一条查询：范围（OR）、关键词（每个都带前缀通配，mode 是 'and' 全都要有 / 'or' 有一个就行）、类型、跳过隐藏文件和文件夹，按相关度排
export function buildSql({ terms, scopes, kind = '', mode = 'and', top = FETCH_TOP }) {
  const words = (Array.isArray(terms) ? terms : []).map((one) => `"${String(one).replace(/["']/g, '')}*"`)
  const dirs = (Array.isArray(scopes) ? scopes : []).filter((one) => typeof one === 'string' && isAbsolute(one))
  if (!words.length || !dirs.length) return ''
  const where = [
    `(${dirs.map((dir) => `SCOPE='${scopeUrl(dir)}'`).join(' OR ')})`,
    `CONTAINS(*, '${words.join(mode === 'or' ? ' OR ' : ' AND ')}')`,
    'System.FileAttributes <> SOME BITWISE 2',
    "System.Kind <> 'folder'",
  ]
  const exts = KINDS[kind] || []
  if (exts.length) where.push(`(${exts.map((one) => `System.FileExtension = '${one}'`).join(' OR ')})`)
  return `SELECT TOP ${Math.max(1, Math.min(200, Number(top) || FETCH_TOP))} System.ItemUrl, System.DateModified, System.Size FROM SystemIndex WHERE ${where.join(' AND ')} ORDER BY System.Search.Rank DESC`
}

// 索引给的 file:C:/Users/… 换成真的路径；路径里有一级是点开头的（隐藏目录、软件缓存，比如 WPS 的 .8260519）不要
export function pathOfUrl(url) {
  const text = String(url ?? '')
  if (!/^file:/i.test(text)) return ''
  const path = resolve(text.replace(/^file:\/*/i, '').replace(/\//g, '\\'))
  if (!isAbsolute(path)) return ''
  if (path.split('\\').some((part) => part.startsWith('.') && part !== '.' && part !== '..')) return ''
  return path
}

// PowerShell 那头：SQL 从环境变量拿（base64，避开引号），一行一个 JSON
const PS_SCRIPT = [
  '$ErrorActionPreference = "Stop"',
  '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
  '$sql = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:SIDEMATE_FIND_SQL))',
  '$c = New-Object -ComObject ADODB.Connection',
  '$c.Open("Provider=Search.CollatorDSO;Extended Properties=\'Application=Windows\';")',
  '$rs = $c.Execute($sql)',
  'while (-not $rs.EOF) {',
  '  $m = $rs.Fields.Item(1).Value; $s = $rs.Fields.Item(2).Value',
  '  [pscustomobject]@{ url = [string]$rs.Fields.Item(0).Value; at = $(if ($m) { ([datetime]$m).ToString("o") } else { "" }); size = $(if ($s) { [int64]$s } else { 0 }) } | ConvertTo-Json -Compress',
  '  $rs.MoveNext()',
  '}',
  '$rs.Close(); $c.Close()',
].join('\n')

// 默认的查法：起一个 PowerShell 查 SystemIndex，回 [{ url, at, size }]；查不了（Windows 搜索服务关了）抛错
export function runIndexQuery(sql, { timeoutMs = 15_000 } = {}) {
  return new Promise((resolveRun, reject) => {
    const env = { ...process.env, SIDEMATE_FIND_SQL: Buffer.from(sql, 'utf8').toString('base64') }
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PS_SCRIPT], { env, windowsHide: true, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' }, (error, stdout, stderr) => {
      if (error) {
        const err = new Error(String(stderr || error.message).trim().slice(0, 300))
        err.killed = !!error.killed
        err.code = error.code || ''
        return reject(err)
      }
      const rows = []
      for (const line of String(stdout).split(/\r?\n/)) {
        if (!line.trim()) continue
        try { rows.push(JSON.parse(line)) } catch { /* 不是 JSON 的行不要 */ }
      }
      resolveRun(rows)
    })
  })
}

// 查出错分三种，好让模型照实说：语法错（关键词里有 Windows 搜索不认的）、查太久、服务没开或 provider 没注册
export function classifyError(error) {
  const text = String(error?.message || error || '')
  if (error?.killed || /timed out|timeout|ETIMEDOUT/i.test(text)) return 'timeout'
  if (/syntax|incorrect syntax|unexpected token|invalid query|parse/i.test(text)) return 'syntax'
  return 'index'
}

// 撤销过的（排除名单，app/bots/folders.mjs 的收回名单）：先收齐、折规范、小写；一个路径在不在
// 名单里（或它下面）——范围盖着的也不算给了，不找、找到了也不给（12-14 测试报告 P1-4：不扣的话
// 撤销了桌面下的文件夹，桌面在默认范围里，照样列得出、读得到它下面的）
const bansOf = (exclude) => [...new Set((Array.isArray(exclude) ? exclude : [])
  .filter((one) => typeof one === 'string' && isAbsolute(one))
  .map((one) => resolve(one).toLowerCase().replace(/[\\/]+$/, '')))]
const underAny = (path, bans) => {
  const low = resolve(String(path ?? '')).toLowerCase().replace(/[\\/]+$/, '')
  return bans.some((one) => low === one || low.startsWith(`${one}\\`))
}

// 范围里按文件名找一遍（内容搜不到的时候用）：刚存的文件还没进 Windows 索引，可名字里有词。
// 只读：最多看 NAME_SCAN_MAX 个文件、最多回 NAME_RESULT_MAX 份、最深 NAME_DEPTH_MAX 层、限时 NAME_SCAN_MS
export async function findByName({ terms, scopes, kind = '', limit = NAME_RESULT_MAX, maxScan = NAME_SCAN_MAX, ms = NAME_SCAN_MS, exclude = [] } = {}) {
  const words = (Array.isArray(terms) ? terms : []).map((one) => String(one).toLowerCase()).filter(Boolean)
  const exts = KINDS[kind] || []
  const bans = bansOf(exclude)
  const dirs = [...new Set((scopes || []).filter((one) => typeof one === 'string' && isAbsolute(one)).map((one) => resolve(one)))].filter((one) => !underAny(one, bans))
  if (!words.length || !dirs.length) return []
  const deadline = Date.now() + Math.max(100, Number(ms) || NAME_SCAN_MS)
  const hits = []
  let scanned = 0
  const queue = dirs.map((dir) => ({ dir, depth: 0 }))
  while (queue.length && scanned < maxScan) {
    if (Date.now() > deadline) break
    const { dir, depth } = queue.shift()
    let entries = []
    try { entries = await readdir(dir, { withFileTypes: true }) } catch { continue }
    for (const entry of entries) {
      if (scanned >= maxScan) break
      if (entry.name.startsWith('.')) continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (depth < NAME_DEPTH_MAX && !underAny(full, bans)) queue.push({ dir: full, depth: depth + 1 })
        continue
      }
      if (!entry.isFile()) continue
      scanned += 1
      if (exts.length && !exts.includes(extname(entry.name).toLowerCase())) continue
      const low = entry.name.toLowerCase()
      if (!words.some((word) => low.includes(word))) continue
      try {
        const info = await stat(full)
        hits.push({ path: full, at: info.mtime.toISOString(), size: info.size })
      } catch { /* 读不到就当没有 */ }
    }
  }
  hits.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
  return hits.slice(0, Math.max(1, Math.min(NAME_RESULT_MAX, Number(limit) || NAME_RESULT_MAX)))
}

// 找：先要每个关键词都有（and），一条都没有再放宽到有一个就行（or），还没有就按文件名在范围里找一遍。
// 回 { ok, files: [{ path, at, size }], loose, byName } 或 { ok: false, error }
export async function findFiles({ query, scopes, kind = '', limit = RESULT_MAX, run = runIndexQuery, platform = process.platform, exclude = [] } = {}) {
  if (platform !== 'win32') return { ok: false, error: 'unsupported' }
  const terms = termsOf(query)
  // 一个能搜的字都不剩：不是没找，是关键词没法搜
  if (!terms.length) return { ok: false, error: String(query ?? '').trim() ? 'noWords' : 'noTerms' }
  const bans = bansOf(exclude)
  const dirs = [...new Set((scopes || []).filter((one) => typeof one === 'string' && isAbsolute(one)).map((one) => resolve(one)))].filter((one) => !underAny(one, bans))
  if (!dirs.length) return { ok: false, error: 'noScope' }
  const pick = async (mode) => {
    const rows = await run(buildSql({ terms, scopes: dirs, kind: KINDS[kind] ? kind : '', mode }))
    const seen = new Set()
    const files = []
    for (const row of Array.isArray(rows) ? rows : []) {
      const path = pathOfUrl(row?.url)
      if (!path || underAny(path, bans) || seen.has(path.toLowerCase())) continue
      seen.add(path.toLowerCase())
      files.push({ path, at: typeof row.at === 'string' ? row.at : '', size: Number(row.size) || 0 })
    }
    return files.slice(0, Math.max(1, Math.min(RESULT_MAX, Number(limit) || RESULT_MAX)))
  }
  try {
    const strict = await pick('and')
    if (strict.length) return { ok: true, files: strict, loose: false }
    let loose = []
    if (terms.length > 1) loose = await pick('or')
    if (loose.length) return { ok: true, files: loose, loose: true }
    // 按内容没搜到：范围里按文件名再找一遍（有的文件还没进 Windows 索引）
    const byName = await findByName({ terms, scopes: dirs, kind: KINDS[kind] ? kind : '', exclude: bans })
    if (byName.length) return { ok: true, files: byName, loose: false, byName: true }
    return { ok: true, files: [], loose: false }
  } catch (error) {
    return { ok: false, error: classifyError(error), detail: error?.message || '' }
  }
}
