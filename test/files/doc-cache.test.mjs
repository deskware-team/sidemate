// 读过的文件不再读（app/files/doc-cache.mjs、read-tool.mjs、read_document.py，0.5.1）
// 存取用假的解析测；Word、PPT、Excel、txt 用随包 Python 现做几份、真读一遍（没装随包 Python 就跳过）。

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, truncateSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { CHUNK, CACHE_MAX_BYTES, prune, readDocument } from '../../app/files/doc-cache.mjs'
import { createReadTool } from '../../app/files/read-tool.mjs'
import { payloadLayout } from '../../app/dsh/index.mjs'
import { t } from '../../app/copy/copy.mjs'

const roots = []
after(() => { for (const dir of roots) rmSync(dir, { recursive: true, force: true }) })
const scratch = () => { const dir = mkdtempSync(join(tmpdir(), 'sidemate-doc-')); roots.push(dir); return dir }

test('按内容认：读过一次存下，换个名字、换个地方的同一份内容直接给存的；内容变了重新读', async () => {
  const dir = scratch()
  const cacheDir = join(dir, 'parsed')
  const a = join(dir, '通知.txt')
  writeFileSync(a, '元旦放假通知')
  let reads = 0
  const read = async (_python, path) => { reads += 1; return { ok: true, kind: 'text', text: `读到：${path.endsWith('.txt') ? '元旦放假通知' : ''}` } }
  const first = await readDocument({ path: a, cacheDir, python: 'py', read })
  assert.equal(first.ok, true)
  assert.equal(first.cached, false)
  assert.equal(first.text, '读到：元旦放假通知')
  const b = join(dir, '换个名字.txt')
  writeFileSync(b, '元旦放假通知')
  const again = await readDocument({ path: b, cacheDir, python: 'py', read })
  assert.equal(again.cached, true)
  assert.equal(reads, 1, '同一份内容不该再解析')
  writeFileSync(b, '改过了')
  assert.equal((await readDocument({ path: b, cacheDir, python: 'py', read })).cached, false)
  assert.equal(reads, 2)
  assert.equal(readdirSync(cacheDir).filter((one) => one.endsWith('.json')).length, 2)
})

test('长的分段给：一段最多 CHUNK 个字，next 是下一段从哪起，最后一段 next 是 null', async () => {
  const dir = scratch()
  const file = join(dir, 'long.md')
  writeFileSync(file, 'x')
  const long = 'a'.repeat(CHUNK + 10)
  let reads = 0
  const read = async () => { reads += 1; return { ok: true, kind: 'text', text: long } }
  const one = await readDocument({ path: file, cacheDir: join(dir, 'p'), python: 'py', read })
  assert.equal(one.text.length, CHUNK)
  assert.equal(one.next, CHUNK)
  const two = await readDocument({ path: file, offset: one.next, cacheDir: join(dir, 'p'), python: 'py', read })
  assert.equal(two.text.length, 10)
  assert.equal(two.next, null)
  assert.equal(two.total, CHUNK + 10)
  assert.equal(reads, 1, '翻第 2 页该命中缓存，不该再解析一遍')
  assert.equal(two.cached, true)
})

// 造一份指定大小的缓存（稀疏文件：不真占盘）
function fakeCache(cacheDir, name, bytes, at) {
  const file = join(cacheDir, name)
  writeFileSync(file, '{}')
  truncateSync(file, bytes)
  const when = new Date(at)
  utimesSync(file, when, when)
  return file
}

test('缓存超上限：总大小过了先删最老的，刚写的那份留着', () => {
  const dir = scratch()
  const cacheDir = join(dir, 'parsed')
  mkdirSync(cacheDir, { recursive: true })
  const big = 100 * 1024 * 1024
  const now = Date.now()
  fakeCache(cacheDir, 'old.json', big, now - 4000)
  fakeCache(cacheDir, 'mid.json', big, now - 3000)
  fakeCache(cacheDir, 'new.json', big, now - 2000)
  fakeCache(cacheDir, 'newest.json', big, now - 1000)
  prune(cacheDir)
  // 四份一共 400 MB，超了 200 MB：从最老的开始删，删到不超为止
  assert.equal(existsSync(join(cacheDir, 'old.json')), false)
  assert.equal(existsSync(join(cacheDir, 'mid.json')), false)
  assert.equal(existsSync(join(cacheDir, 'new.json')), true)
  assert.equal(existsSync(join(cacheDir, 'newest.json')), true)
})

test('缓存超上限：刚写的那份不删（哪怕它最老、就算上限还超着）', () => {
  const dir = scratch()
  const cacheDir = join(dir, 'parsed')
  mkdirSync(cacheDir, { recursive: true })
  const big = 100 * 1024 * 1024
  const now = Date.now()
  fakeCache(cacheDir, 'just-written.json', big, now - 3000)
  fakeCache(cacheDir, 'other.json', big, now - 2000)
  fakeCache(cacheDir, 'newest.json', big, now - 1000)
  prune(cacheDir, 'just-written.json')
  assert.equal(existsSync(join(cacheDir, 'just-written.json')), true, '刚写的不能删')
  assert.equal(existsSync(join(cacheDir, 'other.json')), false)
  assert.equal(existsSync(join(cacheDir, 'newest.json')), true)
})

test('读过的缓存命中时 mtime 被刷新：常用的那份不会被当成最老的删掉', async () => {
  const dir = scratch()
  const cacheDir = join(dir, 'parsed')
  const doc = join(dir, '周报.md')
  writeFileSync(doc, '本周')
  const read = async () => ({ ok: true, kind: 'text', text: '本周完成' })
  const first = await readDocument({ path: doc, cacheDir, python: 'py', read })
  assert.equal(first.cached, false)
  const name = readdirSync(cacheDir).find(one => one.endsWith('.json'))
  const file = join(cacheDir, name)
  const old = new Date(Date.now() - 3600_000)
  utimesSync(file, old, old)
  const again = await readDocument({ path: doc, cacheDir, python: 'py', read })
  assert.equal(again.cached, true)
  assert.ok(statSync(file).mtimeMs > old.getTime(), '命中后该 touch 一下 mtime')
  // 别的缓存超上限被删时，常用的这份留着（它的 mtime 最新）
  fakeCache(cacheDir, 'huge.json', CACHE_MAX_BYTES + 1024, Date.now() - 7200_000)
  prune(cacheDir)
  assert.equal(existsSync(join(cacheDir, 'huge.json')), false)
  assert.equal(existsSync(file), true, '常用的不该被当成最老的删掉')
})

test('读不了的：不是完整路径、不在了、不认的格式、解析失败（不存）', async () => {
  const dir = scratch()
  const cacheDir = join(dir, 'p')
  assert.equal((await readDocument({ path: 'a.docx', cacheDir, python: 'py' })).error, 'badPath')
  assert.equal((await readDocument({ path: join(dir, '没有.docx'), cacheDir, python: 'py' })).error, 'missing')
  writeFileSync(join(dir, 'old.doc'), 'x')
  assert.equal((await readDocument({ path: join(dir, 'old.doc'), cacheDir, python: 'py' })).error, 'unsupported')
  writeFileSync(join(dir, 'bad.pdf'), 'x')
  const failed = await readDocument({ path: join(dir, 'bad.pdf'), cacheDir, python: 'py', read: async () => ({ ok: false, error: 'failed', detail: 'PdfReadError' }) })
  assert.equal(failed.error, 'failed')
  assert.equal(existsSync(cacheDir), false, '没读出来的不存')
})

test('read_document 工具：开头一行写全文多少字、这是哪一段，读过的标「以前读过」；后面还有说 offset；出错回 isError', async () => {
  const dir = scratch()
  const file = join(dir, '周报.md')
  writeFileSync(file, '本周')
  // roots 给假的（读范围闸在 app/dsh/read-scope.mjs 那边单独测）：测试文件都在临时目录里，给它整个目录
  const tool = createReadTool({ cacheDir: join(dir, 'p'), python: 'py', read: async () => ({ ok: true, kind: 'text', text: '本周完成三件事' }), roots: () => [dir] })
  assert.deepEqual(tool.tools()[0].inputSchema.required, ['path'])
  const first = await tool.call('desk', 'read_document', { path: file })
  assert.ok(first.text.startsWith(t('readDoc.head', { name: '周报.md', total: 7, from: 1, to: 7 })), first.text)
  assert.ok(first.text.includes('本周完成三件事'))
  assert.ok((await tool.call('desk', 'read_document', { path: file })).text.startsWith(t('readDoc.headCached', { name: '周报.md', total: 7, from: 1, to: 7 })))
  const missing = await tool.call('desk', 'read_document', { path: join(dir, '没有.docx') })
  assert.equal(missing.isError, true)
  assert.equal(missing.text, t('readDoc.missing', { name: '没有.docx' }))
})

test('读不了的几种说法：空文件、加了密码、老版改了后缀，各有各的话', async () => {
  const dir = scratch()
  const file = join(dir, '报告.docx')
  writeFileSync(file, 'x')
  const cacheDir = join(dir, 'p')
  for (const [error, key] of [['empty', 'readDoc.emptyFile'], ['encrypted', 'readDoc.encrypted'], ['oldFormat', 'readDoc.oldFormat']]) {
    const read = async () => ({ ok: false, error })
    const got = await readDocument({ path: file, cacheDir, python: 'py', read })
    assert.equal(got.error, error, error)
    const tool = createReadTool({ cacheDir, python: 'py', read, roots: () => [dir] })
    const out = await tool.call('desk', 'read_document', { path: file })
    assert.equal(out.isError, true)
    assert.equal(out.text, t(key), error)
  }
})

test('随包 Python 真读：Word 的标题和表格、PPT 一页一节、Excel 一张表一节、txt 认 GBK', { timeout: 120_000 }, async (t2) => {
  const python = process.platform === 'win32' ? join(payloadLayout().python, 'python.exe') : join(payloadLayout().python, 'bin', 'python3')
  if (!existsSync(python)) { t2.skip('bundled python is not installed'); return }
  const dir = scratch()
  const make = [
    'import docx, pptx, openpyxl, sys',
    'd = docx.Document(); d.add_heading("元旦放假通知", 1); d.add_paragraph("各部门：1 月 1 日放假一天。")',
    't = d.add_table(rows=2, cols=2); t.cell(0,0).text = "部门"; t.cell(0,1).text = "值班"; t.cell(1,0).text = "办公室"; t.cell(1,1).text = "张三"',
    'd.save(sys.argv[1] + "/通知.docx")',
    'p = pptx.Presentation(); s = p.slides.add_slide(p.slide_layouts[1]); s.shapes.title.text = "季度汇报"; s.placeholders[1].text = "收入增长 12%"; p.save(sys.argv[1] + "/汇报.pptx")',
    'w = openpyxl.Workbook(); ws = w.active; ws.title = "销售"; ws.append(["月份", "金额"]); ws.append(["1 月", 100]); w.save(sys.argv[1] + "/销售.xlsx")',
    'open(sys.argv[1] + "/旧.txt", "wb").write("国标编码的通知".encode("gbk"))',
  ].join('\n')
  execFileSync(python, ['-I', '-c', make, dir])
  const cacheDir = join(dir, 'parsed')
  const docx = await readDocument({ path: join(dir, '通知.docx'), cacheDir, python })
  assert.equal(docx.ok, true, JSON.stringify(docx))
  assert.match(docx.text, /^# 元旦放假通知/)
  assert.ok(docx.text.includes('| 部门 | 值班 |') && docx.text.includes('| 办公室 | 张三 |'), docx.text)
  const ppt = await readDocument({ path: join(dir, '汇报.pptx'), cacheDir, python })
  assert.ok(ppt.text.includes('## 第 1 页') && ppt.text.includes('季度汇报') && ppt.text.includes('收入增长 12%'), ppt.text)
  const xlsx = await readDocument({ path: join(dir, '销售.xlsx'), cacheDir, python })
  assert.ok(xlsx.text.includes('## 销售') && xlsx.text.includes('| 1 月 | 100 |'), xlsx.text)
  const txt = await readDocument({ path: join(dir, '旧.txt'), cacheDir, python })
  assert.equal(txt.text, '国标编码的通知')
})
