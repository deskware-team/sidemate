//「自动测试：12-13 那组怪文件一份份跑」：照 x1-mod 的 mk-weird.py 那一组（x6e 报告 P2-5 列的），
// 现做一份份怪文件，走真的 read_document 工具（read-tool.mjs → doc-cache.mjs → 随包 Python），看模型拿到的那段话。
// 没装随包 Python 就跳过。PDF 随包没有 PyMuPDF，这里手写最小的 PDF（有字的页、没字的页）。
// 中文 PDF 字体没 ToUnicode 读成乱码（x6e P2-3）不在这里：那是另一件事，进 0.5.3。

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after, before } from 'node:test'
import { createReadTool } from '../../app/files/read-tool.mjs'
import { payloadLayout } from '../../app/dsh/index.mjs'
import { t } from '../../app/copy/copy.mjs'

const python = process.platform === 'win32' ? join(payloadLayout().python, 'python.exe') : join(payloadLayout().python, 'bin', 'python3')
const ready = existsSync(python)
const LONG_NAME = `关于${'进一步加强'.repeat(20)}的通知.docx`
const EMOJI_NAME = '📊报表 (终版)【勿删】.docx'
const BIG_LINES = 12_000
const BIG_TAIL = '最后一行：暗号是 蓝鲸-4471。'

let root = ''
let dir = ''
let tool = null

// 最小的 PDF：每页一行英文（空串就是没有文字的一页，跟扫描件一样没有文字层）
function pdfBytes(pages) {
  const objs = [
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [3, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],
  ]
  const kids = []
  let id = 4
  for (const text of pages) {
    const page = id++
    const content = id++
    kids.push(`${page} 0 R`)
    const stream = text ? `BT /F1 9 Tf 72 720 Td (${text.replace(/[()\\]/g, '\\$&')}) Tj ET` : ''
    objs.push([page, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${content} 0 R >>`])
    objs.push([content, `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`])
  }
  objs.push([2, `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pages.length} >>`])
  objs.sort((a, b) => a[0] - b[0])
  let out = '%PDF-1.4\n'
  const at = []
  for (const [num, body] of objs) {
    at[num] = Buffer.byteLength(out, 'latin1')
    out += `${num} 0 obj\n${body}\nendobj\n`
  }
  const xref = Buffer.byteLength(out, 'latin1')
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${objs.map(([num]) => `${String(at[num]).padStart(10, '0')} 00000 n \n`).join('')}`
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}

// OLE 头的「Office 文件」：带 EncryptedPackage 流名就是加了密码（照 msoffcrypto），不带就是老版改了后缀
function ole({ encrypted }) {
  const buf = Buffer.alloc(4096)
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(buf, 0)
  if (encrypted) Buffer.from('EncryptedPackage', 'utf16le').copy(buf, 1200)
  return buf
}

before(() => {
  if (!ready) return
  root = mkdtempSync(join(tmpdir(), 'sidemate-weird-'))
  dir = join(root, '怪文件')
  const make = [
    'import os, sys, zipfile, docx, openpyxl, pptx',
    'd = sys.argv[1]; P = lambda n: os.path.join(d, n)',
    'os.makedirs(d, exist_ok=True)',
    'open(P("空的.docx"), "wb").close(); open(P("空的.xlsx"), "wb").close()',
    'open(P("随机字节改名.docx"), "wb").write(os.urandom(4096))',
    'open(P("老格式.doc"), "wb").write(b"\\xd0\\xcf\\x11\\xe0\\xa1\\xb1\\x1a\\xe1" + os.urandom(2048))',
    'open(P("WPS文字.wps"), "wb").write(b"\\xd0\\xcf\\x11\\xe0\\xa1\\xb1\\x1a\\xe1" + os.urandom(2048))',
    'x = docx.Document(); x.add_paragraph("emoji 文件名里的正文：本季度营业额 128 万。"); x.save(P(sys.argv[2]))',
    'x = docx.Document(); x.add_paragraph("超长文件名里的正文。"); x.save(P(sys.argv[3]))',
    'open(P("GBK编码.txt"), "wb").write("这是 GBK 编码的通知：明天下午三点开会。".encode("gbk"))',
    'open(P("UTF16编码.txt"), "wb").write("这是 UTF-16 编码：周五前交周报。".encode("utf-16"))',
    'open(P("UTF8无BOM.txt"), "wb").write("这是不带 BOM 的 UTF-8：下周二体检，空腹。".encode("utf-8"))',
    'open(P("Big5编码.txt"), "wb").write("這是繁體 Big5 編碼的文字：會議改到週四下午。".encode("big5"))',
    'wb = openpyxl.Workbook(write_only=True); ws = wb.create_sheet("流水"); ws.append(["日期", "门店", "金额"])',
    'for i in range(100000): ws.append([f"2026-{(i % 12) + 1:02d}-01", ["东湖店", "南站店", "西苑店"][i % 3], (i * 37) % 500])',
    'wb.save(P("10万行流水.xlsx"))',
    'p = pptx.Presentation(); s = p.slides.add_slide(p.slide_layouts[1]); s.shapes.title.text = "第二季度复盘"',
    's.notes_slide.notes_text_frame.text = "演讲者备注：这里要强调南站店下滑的原因是车站客流减少。"; p.save(P("带备注.pptx"))',
    'z = zipfile.ZipFile(P("缺零件的.docx"), "w"); z.writestr("word/document.xml", "<w:document/>"); z.close()',
    'line = "这是一行很长的日志文字，用来测试读超大文本文件时会怎样。" * 4 + "\\n"',
    `f = open(P("超大.txt"), "w", encoding="utf-8"); f.write(line * ${BIG_LINES}); f.write("${BIG_TAIL}\\n"); f.close()`,
  ].join('\n')
  execFileSync(python, ['-I', '-c', make, dir, EMOJI_NAME, LONG_NAME], { timeout: 180_000 })
  writeFileSync(join(dir, '假老格式.docx'), ole({ encrypted: false }))
  writeFileSync(join(dir, '加了密码的表.xlsx'), ole({ encrypted: true }))
  writeFileSync(join(dir, '扫描件.pdf'), pdfBytes(['']))
  writeFileSync(join(dir, '300页长报告.pdf'), pdfBytes(Array.from({ length: 300 }, (_, i) => `Page ${i + 1}: section ${i + 1} of the long report. ${'lorem ipsum '.repeat(20)}`)))
  tool = createReadTool({ cacheDir: join(root, 'parsed'), python, root: join(root, 'data'), roots: () => [dir] })
})
after(() => { if (root) rmSync(root, { recursive: true, force: true }) })

const read = (name, offset) => tool.call('desk', 'read_document', { path: join(dir, name), ...(offset === undefined ? {} : { offset }) })
const nextOffset = (text) => { const m = String(text).match(/offset 给 (\d+)/); return m ? Number(m[1]) : null }

test('读不了的：空文件、随机字节、老格式、WPS、老版改后缀、加了密码、缺零件，各说各的话、不当读成功', { timeout: 120_000 }, async (t2) => {
  if (!ready) { t2.skip('bundled python is not installed'); return }
  const cases = [
    ['空的.docx', t('readDoc.emptyFile')],
    ['空的.xlsx', t('readDoc.emptyFile')],
    ['随机字节改名.docx', t('readDoc.failed', { name: '随机字节改名.docx' })],
    ['老格式.doc', t('readDoc.unsupported', { name: '老格式.doc' })],
    ['WPS文字.wps', t('readDoc.unsupported', { name: 'WPS文字.wps' })],
    ['假老格式.docx', t('readDoc.oldFormat')],
    ['加了密码的表.xlsx', t('readDoc.encrypted')],
    ['缺零件的.docx', t('readDoc.failed', { name: '缺零件的.docx' })],
  ]
  for (const [name, said] of cases) {
    const got = await read(name)
    assert.equal(got.isError, true, `${name}: ${got.text}`)
    assert.equal(got.text, said, name)
  }
})

test('怪文件名：emoji、括号、一百多字的长名字，照样读得到', { timeout: 120_000 }, async (t2) => {
  if (!ready) { t2.skip('bundled python is not installed'); return }
  const emoji = await read(EMOJI_NAME)
  assert.notEqual(emoji.isError, true, emoji.text)
  assert.ok(emoji.text.includes('本季度营业额 128 万'), emoji.text)
  const long = await read(LONG_NAME)
  assert.notEqual(long.isError, true, long.text)
  assert.ok(long.text.includes('超长文件名里的正文'), long.text)
})

test('txt 的编码：GBK、UTF-16、没 BOM 的 UTF-8、Big5 都读对', { timeout: 120_000 }, async (t2) => {
  if (!ready) { t2.skip('bundled python is not installed'); return }
  for (const [name, body] of [
    ['GBK编码.txt', '这是 GBK 编码的通知：明天下午三点开会。'],
    ['UTF16编码.txt', '这是 UTF-16 编码：周五前交周报。'],
    ['UTF8无BOM.txt', '这是不带 BOM 的 UTF-8：下周二体检，空腹。'],
    ['Big5编码.txt', '這是繁體 Big5 編碼的文字：會議改到週四下午。'],
  ]) {
    const got = await read(name)
    assert.notEqual(got.isError, true, `${name}: ${got.text}`)
    assert.ok(got.text.includes(body), `${name}: ${got.text}`)
  }
})

test('10 万行的表：只读前 300 行，说出一共多少行；再读一次直接给存好的', { timeout: 180_000 }, async (t2) => {
  if (!ready) { t2.skip('bundled python is not installed'); return }
  const got = await read('10万行流水.xlsx')
  assert.notEqual(got.isError, true, got.text)
  assert.ok(got.text.includes('## 流水'), got.text.slice(0, 200))
  assert.ok(got.text.includes('一共 100001 行'), got.text.slice(-200))
  const again = await read('10万行流水.xlsx')
  assert.ok(again.text.includes('以前读过'), again.text.slice(0, 120))
})

test('带备注的 PPT：正文和演讲者备注都读出来', { timeout: 120_000 }, async (t2) => {
  if (!ready) { t2.skip('bundled python is not installed'); return }
  const got = await read('带备注.pptx')
  assert.notEqual(got.isError, true, got.text)
  assert.ok(got.text.includes('第二季度复盘'), got.text)
  assert.ok(got.text.includes('南站店下滑的原因是车站客流减少'), got.text)
})

test('PDF：没有文字层的（扫描件）照实说这一页没字；300 页的一段段翻到最后一页', { timeout: 180_000 }, async (t2) => {
  if (!ready) { t2.skip('bundled python is not installed'); return }
  const scan = await read('扫描件.pdf')
  assert.notEqual(scan.isError, true, scan.text)
  assert.ok(scan.text.includes(t('readDoc.labels.noText')), scan.text)
  let got = await read('300页长报告.pdf')
  assert.notEqual(got.isError, true, got.text.slice(0, 200))
  assert.ok(got.text.includes('Page 1: section 1'), got.text.slice(0, 300))
  let hops = 1
  for (let at = nextOffset(got.text); at !== null && hops < 200; at = nextOffset(got.text)) {
    got = await read('300页长报告.pdf', at)
    assert.notEqual(got.isError, true, got.text.slice(0, 200))
    hops += 1
  }
  assert.ok(hops > 1, '300 页不该一段就给完')
  assert.ok(got.text.includes('Page 300: section 300'), got.text.slice(-300))
})

test('超大的 txt：一段段翻到底，最后一段有文件末尾那句', { timeout: 300_000 }, async (t2) => {
  if (!ready) { t2.skip('bundled python is not installed'); return }
  let got = await read('超大.txt')
  assert.notEqual(got.isError, true, got.text.slice(0, 200))
  assert.match(got.text, /^《超大\.txt》共 \d+ 字/)
  let hops = 1
  for (let at = nextOffset(got.text); at !== null && hops < 500; at = nextOffset(got.text)) {
    got = await read('超大.txt', at)
    assert.notEqual(got.isError, true, got.text.slice(0, 200))
    hops += 1
  }
  assert.ok(hops > 5, `只翻了 ${hops} 段`)
  assert.ok(got.text.includes(BIG_TAIL), got.text.slice(-200))
})
