// 按内容找电脑里的文件（0.5.1）：照 PowerToys Run 的 Indexer 插件（MIT，微软），
// 不自己建索引、不扫硬盘，只查 Windows 自带的搜索索引（SystemIndex，OLE DB）；一次只拿前几十条，毫秒级、不吃 CPU。
// 跟 PowerToys 一样只用 CONTAINS（全文索引，快）；FREETEXT 实测要十几秒，不用。
// 范围是用户定的那几个文件夹（设置「找文件的范围」，默认文档、桌面、下载）加上这个伙伴的参考文件夹（app/bots/folders.mjs），
// 不在里面的找不到（卡上的验收：把「下载」删了，下载里的就找不到了）。
// 一个「找文件」工具、底下按系统换：现在只有 Windows 这一层；0.6 上 Mac（Spotlight）、Linux 再补。
// 纯 node（不引 electron）：查询交给 run（默认起一个 PowerShell，SQL 用 base64 传进去，不拼命令行）。

import { execFile } from 'node:child_process'
import { isAbsolute, resolve } from 'node:path'

// 一次最多拿几条候选（拿多一点，过滤隐藏目录以后再截）；回给模型最多几条
export const FETCH_TOP = 60
export const RESULT_MAX = 20
// 关键词最多几个、每个最长几个字
const TERMS_MAX = 6
const TERM_LEN = 40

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
export function termsOf(query) {
  return String(query ?? '')
    .split(/[\s,，、;；。!！?？:：()（）[\]【】<>《》"'“”‘’`*%_|\\/]+/)
    .map((one) => one.trim().slice(0, TERM_LEN))
    .filter(Boolean)
    .slice(0, TERMS_MAX)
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
      if (error) return reject(new Error(String(stderr || error.message).trim().slice(0, 300)))
      const rows = []
      for (const line of String(stdout).split(/\r?\n/)) {
        if (!line.trim()) continue
        try { rows.push(JSON.parse(line)) } catch { /* 不是 JSON 的行不要 */ }
      }
      resolveRun(rows)
    })
  })
}

// 找：先要每个关键词都有（and），一条都没有再放宽到有一个就行（or）。回 { ok, files: [{ path, at, size }], loose } 或 { ok: false, error }
export async function findFiles({ query, scopes, kind = '', limit = RESULT_MAX, run = runIndexQuery, platform = process.platform } = {}) {
  if (platform !== 'win32') return { ok: false, error: 'unsupported' }
  const terms = termsOf(query)
  if (!terms.length) return { ok: false, error: 'noTerms' }
  const dirs = [...new Set((scopes || []).filter((one) => typeof one === 'string' && isAbsolute(one)).map((one) => resolve(one)))]
  if (!dirs.length) return { ok: false, error: 'noScope' }
  const pick = async (mode) => {
    const rows = await run(buildSql({ terms, scopes: dirs, kind: KINDS[kind] ? kind : '', mode }))
    const seen = new Set()
    const files = []
    for (const row of Array.isArray(rows) ? rows : []) {
      const path = pathOfUrl(row?.url)
      if (!path || seen.has(path.toLowerCase())) continue
      seen.add(path.toLowerCase())
      files.push({ path, at: typeof row.at === 'string' ? row.at : '', size: Number(row.size) || 0 })
    }
    return files.slice(0, Math.max(1, Math.min(RESULT_MAX, Number(limit) || RESULT_MAX)))
  }
  try {
    const strict = await pick('and')
    if (strict.length || terms.length === 1) return { ok: true, files: strict, loose: false }
    return { ok: true, files: await pick('or'), loose: true }
  } catch (error) {
    return { ok: false, error: 'index', detail: error?.message || '' }
  }
}
