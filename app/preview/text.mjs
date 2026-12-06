// 预览窗里读文字、排表格、切长 md 的纯函数：认编码、拆 CSV、把长 md 切成一段一段往下画。
// 页面和主进程都能用：不引 node:，也不引 electron（TextDecoder 两边都有，gbk 也认）。

// ───────── 认编码
//
// txt / csv / md / html 读字时用：先看 BOM（UTF-16 LE / BE、UTF-8），再试 UTF-8（整份都对得上才算，
// 开头的 BOM 去掉），都不是就按 GBK（中文 Windows 老记事本默认存的 ANSI、Excel 存的 CSV 多半是它）。
// 没有 BOM 的 UTF-16 看 0 字节：英文和数字多的 UTF-16，单数或双数位上一大半是 0。
// partial：只读了文件开头一截（csv），最后半个字不算错
export function decodeText(input, { partial = false } = {}) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input || [])
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return utf16(bytes.subarray(2), 'utf-16le', partial)
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return utf16(bytes.subarray(2), 'utf-16be', partial)
  const body = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? bytes.subarray(3) : bytes
  // 先看是不是没 BOM 的 UTF-16：它满篇 0 字节，0 字节在 UTF-8 里也「有效」，不先挑出来会被当成 UTF-8
  const guess = body === bytes ? utf16Guess(body) : ''
  if (guess) return utf16(body, guess, partial)
  try {
    return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(partial ? wholeUtf8(body) : body), encoding: 'utf-8' }
  } catch {
    // 不是 UTF-8：按 GBK
  }
  return { text: new TextDecoder('gbk').decode(body), encoding: 'gbk' }
}

function utf16(bytes, encoding, partial) {
  const even = partial && bytes.length % 2 === 1 ? bytes.subarray(0, bytes.length - 1) : bytes
  return { text: new TextDecoder(encoding, { ignoreBOM: true }).decode(even), encoding }
}

// 只读了一截：最后一个字可能只读到一半，切掉这半个字（最多往回看 3 个字节）
function wholeUtf8(bytes) {
  for (let back = 1; back <= Math.min(3, bytes.length); back += 1) {
    const byte = bytes[bytes.length - back]
    if ((byte & 0xc0) === 0x80) continue // 续字节：再往前找开头
    const need = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1
    return need > back ? bytes.subarray(0, bytes.length - back) : bytes
  }
  return bytes
}

// 没有 BOM 的 UTF-16：看开头 4 KB 里单数位、双数位上的 0 字节
function utf16Guess(bytes) {
  const n = Math.min(bytes.length, 4096) & ~1
  if (n < 4) return ''
  let evenZero = 0
  let oddZero = 0
  for (let at = 0; at < n; at += 2) {
    if (bytes[at] === 0) evenZero += 1
    if (bytes[at + 1] === 0) oddZero += 1
  }
  const pairs = n / 2
  if (oddZero > pairs * 0.3 && evenZero < pairs * 0.05) return 'utf-16le'
  if (evenZero > pairs * 0.3 && oddZero < pairs * 0.05) return 'utf-16be'
  return ''
}

// ───────── CSV
//
// 照 RFC 4180 拆：引号里的逗号、换行照字算，引号里两个引号是一个引号；\r\n、\n、\r 都算换行。
// 分隔符看第一行（引号外面）逗号、分号、制表符哪个多；Excel 写的第一行「sep=;」也认。
// 最多拆 maxRows 行就停（后面的不拆，truncated 标出来，页面写「只显示前 N 行」）
export const CSV_ROWS = 2000

export function csvDelimiter(text) {
  const src = String(text ?? '')
  const counts = { ',': 0, ';': 0, '\t': 0 }
  let quoted = false
  for (let at = 0; at < src.length; at += 1) {
    const ch = src[at]
    if (ch === '"') quoted = !quoted
    else if (!quoted && (ch === '\n' || ch === '\r')) break
    else if (!quoted && ch in counts) counts[ch] += 1
  }
  let best = ','
  for (const ch of [';', '\t']) if (counts[ch] > counts[best]) best = ch
  return best
}

export function parseCsv(text, { maxRows = CSV_ROWS } = {}) {
  let src = String(text ?? '')
  if (src.charCodeAt(0) === 0xfeff) src = src.slice(1)
  let delimiter = csvDelimiter(src)
  const sep = /^sep=(.)\r?\n/i.exec(src)
  if (sep) {
    delimiter = sep[1]
    src = src.slice(sep[0].length)
  }
  const rows = []
  let row = []
  let field = ''
  let at = 0
  let truncated = false
  const endRow = () => {
    row.push(field)
    field = ''
    rows.push(row)
    row = []
  }
  while (at < src.length) {
    if (rows.length >= maxRows) { truncated = true; break }
    const ch = src[at]
    if (ch === '"' && field === '') {
      // 引号包着的一格：到配对的引号为止，"" 是一个引号
      at += 1
      while (at < src.length) {
        if (src[at] === '"') {
          if (src[at + 1] === '"') { field += '"'; at += 2; continue }
          at += 1
          break
        }
        field += src[at]
        at += 1
      }
      continue
    }
    if (ch === delimiter) { row.push(field); field = ''; at += 1; continue }
    if (ch === '\r' || ch === '\n') {
      endRow()
      at += ch === '\r' && src[at + 1] === '\n' ? 2 : 1
      continue
    }
    field += ch
    at += 1
  }
  if (!truncated && (field !== '' || row.length > 0)) endRow()
  const columns = rows.reduce((most, one) => Math.max(most, one.length), 0)
  return { rows, columns, truncated, delimiter }
}

// ───────── 长 md 一段一段往下画
//
// markdownEl 一口气建完整份的节点，流程图、公式也一起画：一份 md 里几百个流程图，预览窗会卡好几分钟、吃好几 GB。
// 所以预览把 md 切成一段一段，先画开头一段，滚到快看见下一段时再画下一段（任务窗不受影响）。
// 只在代码块外面的空行处切：markdownBlocks 遇到空行本来就结束段落、列表、表格，切开以后每段排出来的块
// 跟整份一起排的一模一样。一段最多 size 个字，或者最多 heavy 个流程图 / 公式 / 统计图块
export const MD_CHUNK = 20000
export const MD_CHUNK_HEAVY = 4
const FENCE = /^\s*```/
const HEAVY_FENCE = /^\s*```\s*(mermaid|math|chart)\s*$/i

export function markdownChunks(text, { size = MD_CHUNK, heavy = MD_CHUNK_HEAVY } = {}) {
  const lines = String(text ?? '').split('\n')
  const out = []
  let start = 0
  let chars = 0
  let weight = 0
  let fenced = false
  for (let at = 0; at < lines.length; at += 1) {
    const line = lines[at]
    if (FENCE.test(line)) {
      if (!fenced && HEAVY_FENCE.test(line)) weight += 1
      fenced = !fenced
    } else if (!fenced && /\$\$|\\\[/.test(line)) {
      weight += 1
    }
    chars += line.length + 1
    if (!fenced && line.trim() === '' && (chars >= size || weight >= heavy) && at + 1 < lines.length) {
      out.push(lines.slice(start, at + 1).join('\n'))
      start = at + 1
      chars = 0
      weight = 0
    }
  }
  out.push(lines.slice(start).join('\n'))
  return out
}

// Ctrl+F 只找得到已经画出来的段：没画的段（from 往后）里头一个含 query 的是第几段，没有给 -1。
// 拿原文查（md 符号、链接地址也算进去，差一点不要紧），不分大小写跟 findInPage 一致
export function chunkWith(chunks, from, query) {
  const want = String(query ?? '').toLowerCase()
  if (want === '') return -1
  for (let at = Math.max(0, from); at < chunks.length; at += 1) if (chunks[at].toLowerCase().includes(want)) return at
  return -1
}
