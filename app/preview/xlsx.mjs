// Excel（.xlsx）里有哪几张表、每张表的数据区多大：自己读 zip 里的 xl/workbook.xml、
// xl/_rels/workbook.xml.rels 和每张表开头那句 <dimension ref="A1:F5000"/>。
// 用处：Office 套件渲表格不认页号，只认 sheet + range；知道了表名和数据区，大表就能按行一段一段渲
// （原来整本一次渲：3000 行要等 15 秒，5000 行超过套件一次 20 张图的上限直接失败）。
// 只给主进程用（引 node:）；全是异步读，不卡主进程。读不出来（不是 zip、坏了、加密的、.xls）给 null，
// 调用方照整本渲的老办法。

import { open } from 'node:fs/promises'
import { constants, inflateRaw } from 'node:zlib'
import { promisify } from 'node:util'

const inflate = promisify(inflateRaw)

// 「中央目录结束」那条记录最短 22 字节，后面最多跟 64K 的注释
const END_MIN = 22
const END_MAX = END_MIN + 0xffff
// 只读这么大的中央目录、这么大的 workbook.xml（再大就当坏的）
const DIR_LIMIT = 16 * 1024 * 1024
const PART_LIMIT = 8 * 1024 * 1024
// 表的开头读这么多（压缩后的字节）就够找到 <dimension>：它在 <sheetData> 前面
const SHEET_HEAD = 256 * 1024
// 解压出来最多这么大（workbook.xml、表开头那一截都远小于它）
const OUT_LIMIT = 32 * 1024 * 1024

// zip 的中央目录：条目名 → { method, compressed, local }
async function zipEntries(handle, size) {
  const tail = Math.min(size, END_MAX)
  const end = Buffer.alloc(tail)
  await handle.read(end, 0, tail, size - tail)
  let at = tail - END_MIN
  while (at >= 0 && end.readUInt32LE(at) !== 0x06054b50) at -= 1
  if (at < 0) return null
  const count = end.readUInt16LE(at + 10)
  const length = end.readUInt32LE(at + 12)
  const offset = end.readUInt32LE(at + 16)
  if (length > DIR_LIMIT || offset + length > size) return null
  const dir = Buffer.alloc(length)
  await handle.read(dir, 0, length, offset)
  const out = new Map()
  let pos = 0
  for (let i = 0; i < count; i += 1) {
    if (pos + 46 > dir.length || dir.readUInt32LE(pos) !== 0x02014b50) return null
    const nameLength = dir.readUInt16LE(pos + 28)
    const skip = nameLength + dir.readUInt16LE(pos + 30) + dir.readUInt16LE(pos + 32)
    out.set(dir.toString('utf8', pos + 46, pos + 46 + nameLength), {
      method: dir.readUInt16LE(pos + 10),
      compressed: dir.readUInt32LE(pos + 20),
      local: dir.readUInt32LE(pos + 42),
    })
    pos += 46 + skip
  }
  return out
}

// 读一个条目：最多读 limit 字节（压缩后的）；只读一截的时候能解多少解多少
async function readEntry(handle, entry, limit) {
  const head = Buffer.alloc(30)
  await handle.read(head, 0, 30, entry.local)
  if (head.readUInt32LE(0) !== 0x04034b50) return null
  const start = entry.local + 30 + head.readUInt16LE(26) + head.readUInt16LE(28)
  const take = Math.min(entry.compressed, limit)
  const raw = Buffer.alloc(take)
  await handle.read(raw, 0, take, start)
  if (entry.method === 0) return raw.toString('utf8')
  if (entry.method !== 8) return null
  const partial = take < entry.compressed
  // 解压后也封顶：压缩包里几 MB 能解出几 GB（被做过手脚的文件），主进程会被撑爆。超了 zlib 抛错，当读不出来
  const out = await inflate(raw, { ...(partial ? { finishFlush: constants.Z_SYNC_FLUSH } : {}), maxOutputLength: OUT_LIMIT }).catch(() => null)
  return out ? out.toString('utf8') : null
}

// XML 属性：名字 → 值（实体照常解开）
function attrs(tag) {
  const out = {}
  for (const hit of tag.matchAll(/([\w:.-]+)\s*=\s*"([^"]*)"/g)) out[hit[1]] = unescapeXml(hit[2])
  return out
}

function unescapeXml(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (all, code) => {
    const lower = code.toLowerCase()
    if (lower === 'amp') return '&'
    if (lower === 'lt') return '<'
    if (lower === 'gt') return '>'
    if (lower === 'quot') return '"'
    if (lower === 'apos') return "'"
    const value = lower.startsWith('#x') ? parseInt(lower.slice(2), 16) : parseInt(lower.slice(1), 10)
    return Number.isFinite(value) && value > 0 && value <= 0x10ffff ? String.fromCodePoint(value) : all
  })
}

// 列名 → 列号（A → 1，Z → 26，AA → 27）
export function columnNumber(name) {
  let out = 0
  for (const ch of String(name ?? '').toUpperCase()) {
    const code = ch.charCodeAt(0)
    if (code < 65 || code > 90) return 0
    out = out * 26 + (code - 64)
  }
  return out
}

// <dimension ref="A1:F5000"/> → { cols: 6, rows: 5000 }；只有一格（A1）当不知道（有的程序不写真的数据区）
export function dimensionOf(xml) {
  const hit = /<(?:\w+:)?dimension\b[^>]*\bref\s*=\s*"([^"]+)"/.exec(String(xml ?? ''))
  if (!hit) return null
  const parts = hit[1].split(':')
  if (parts.length !== 2) return null
  const end = /^\$?([A-Z]{1,3})\$?(\d{1,7})$/i.exec(parts[1])
  if (!end) return null
  const cols = columnNumber(end[1])
  const rows = Number(end[2])
  if (!(cols > 0) || !(rows > 0)) return null
  return { cols, rows }
}

// workbook.xml 里的表：[{ name, hidden, rid }]（按顺序）
export function sheetsOf(workbookXml) {
  const out = []
  for (const hit of String(workbookXml ?? '').matchAll(/<(?:\w+:)?sheet\b[^>]*>/g)) {
    const one = attrs(hit[0])
    const rid = Object.entries(one).find(([key]) => /(^|:)id$/.test(key) && key !== 'sheetId')?.[1] || ''
    if (typeof one.name !== 'string' || one.name === '' || rid === '') continue
    out.push({ name: one.name, hidden: one.state === 'hidden' || one.state === 'veryHidden', rid })
  }
  return out
}

// workbook.xml.rels：rId → zip 里的条目名（相对 xl/ 或从根起的绝对路径都认）；只要工作表那种
export function targetsOf(relsXml) {
  const out = new Map()
  for (const hit of String(relsXml ?? '').matchAll(/<(?:\w+:)?Relationship\b[^>]*>/g)) {
    const one = attrs(hit[0])
    if (!one.Id || !one.Target || !/\/worksheet$/.test(one.Type || '')) continue
    const target = one.Target.startsWith('/') ? one.Target.slice(1) : `xl/${one.Target.replace(/^\.\//, '')}`
    out.set(one.Id, target)
  }
  return out
}

// 一份 .xlsx 的表：[{ name, hidden, cols, rows }]；有一张看得见的表读不出数据区就整份给 null（照老办法整本渲）
export async function xlsxSheets(path) {
  let handle
  try {
    handle = await open(path, 'r')
    const { size } = await handle.stat()
    if (size < END_MIN) return null
    const entries = await zipEntries(handle, size)
    const book = entries?.get('xl/workbook.xml')
    const rels = entries?.get('xl/_rels/workbook.xml.rels')
    if (!book || !rels) return null
    const sheets = sheetsOf(await readEntry(handle, book, PART_LIMIT))
    const targets = targetsOf(await readEntry(handle, rels, PART_LIMIT))
    if (sheets.length === 0) return null
    const out = []
    for (const one of sheets) {
      const entry = entries.get(targets.get(one.rid) || '')
      const size = entry ? dimensionOf(await readEntry(handle, entry, SHEET_HEAD)) : null
      if (!size && !one.hidden) return null
      out.push({ name: one.name, hidden: one.hidden, cols: size?.cols || 0, rows: size?.rows || 0 })
    }
    return out
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => {})
  }
}
