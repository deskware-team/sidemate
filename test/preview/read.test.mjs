// 预览窗读文件（app/preview/read.mjs，主进程用，全是异步的）：
// 认编码（#5）、上限按类型（网页 10 MB，疑似 4）、空文件单说（#12）、
// PDF 数页数不再整份同步读（疑似 3）、渲出来的临时图用完删掉（#3）。

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CSV_HEAD, TEXT_LIMIT } from '../../app/preview/model.mjs'
import { createTempDirs, pdfPageCount, readTextFile } from '../../app/preview/read.mjs'

const READ = readFileSync(fileURLToPath(new URL('../../app/preview/read.mjs', import.meta.url)), 'utf8')
const roots = []
test.after(() => {
  for (const dir of roots) { try { rmSync(dir, { recursive: true, force: true }) } catch { /* 删不掉留给系统清 */ } }
})
function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-pv-read-'))
  roots.push(dir)
  return dir
}

test('读成字：GBK 记事本、UTF-16、带 BOM 的 UTF-8 都对；空文件、太大、不在了各回各的码', async () => {
  const dir = scratch()
  writeFileSync(join(dir, 'GBK.txt'), Buffer.from('d5e2cac7d2bbb7ddb2e2cad4cec4b1bea1a3', 'hex'))
  writeFileSync(join(dir, 'UTF16.txt'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('这是 UTF-16', 'utf16le')]))
  writeFileSync(join(dir, 'BOM.md'), '\uFEFF# 标题')
  writeFileSync(join(dir, '空.txt'), '')
  writeFileSync(join(dir, '大.txt'), Buffer.alloc(TEXT_LIMIT + 1, 0x61))
  writeFileSync(join(dir, '大.html'), Buffer.alloc(TEXT_LIMIT + 1, 0x61))
  assert.deepEqual(await readTextFile(join(dir, 'GBK.txt'), 'text'), { ok: true, text: '这是一份测试文本。', encoding: 'gbk', size: 18, partial: false })
  assert.equal((await readTextFile(join(dir, 'UTF16.txt'), 'text')).text, '这是 UTF-16')
  assert.equal((await readTextFile(join(dir, 'BOM.md'), 'text')).text, '# 标题')
  assert.deepEqual(await readTextFile(join(dir, '空.txt'), 'text'), { ok: false, code: 'empty' })
  assert.deepEqual(await readTextFile(join(dir, '大.txt'), 'text'), { ok: false, code: 'too-large', size: TEXT_LIMIT + 1, limit: TEXT_LIMIT })
  // 网页单独放宽到 10 MB：2 MB 多一点的照样读
  assert.equal((await readTextFile(join(dir, '大.html'), 'web')).ok, true)
  assert.deepEqual(await readTextFile(join(dir, '没有这个.txt'), 'text'), { ok: false, code: 'missing' })
  assert.deepEqual(await readTextFile(dir, 'text'), { ok: false, code: 'unsupported' })
})

test('CSV 不设上限：大的只读开头一截（partial），不因为切在半个字上当成 GBK', async () => {
  const dir = scratch()
  const row = '张三,一百二十元,备注说明文字\n'
  const big = Buffer.from(row.repeat(Math.ceil((CSV_HEAD + 4096) / Buffer.byteLength(row))), 'utf8')
  writeFileSync(join(dir, '大.csv'), big)
  const got = await readTextFile(join(dir, '大.csv'), 'csv')
  assert.equal(got.ok, true)
  assert.equal(got.partial, true)
  assert.equal(got.encoding, 'utf-8')
  assert.ok(got.text.startsWith(row))
  assert.equal(got.size, big.length)
})

test('PDF 数页数：一块一块地读（块的边上的页对象不多数、不漏数）；不在了当不知道', async () => {
  const dir = scratch()
  const page = '<< /Type /Page /Parent 2 0 R >>\n'
  writeFileSync(join(dir, '三页.pdf'), `%PDF-1.4\n<< /Type /Pages /Count 3 >>\n${page.repeat(3)}`)
  assert.equal(await pdfPageCount(join(dir, '三页.pdf')), 3)
  // 一个页对象正好跨在 1 MB 那块的边上
  const edge = 1024 * 1024
  const pad = 'x'.repeat(edge - 5)
  writeFileSync(join(dir, '跨块.pdf'), `${pad}/Type /Page >>\n${page}`)
  assert.equal(await pdfPageCount(join(dir, '跨块.pdf')), 2)
  assert.equal(await pdfPageCount(join(dir, '没有.pdf')), 0)
  assert.equal(await pdfPageCount(join(dir, '三页.pdf'), { max: 10 }), 0)
  // 主进程里不再同步整份读
  assert.equal(/readFileSync|Sync\(/.test(READ), false)
})

test('渲出来的临时图：只认 sidemate-preview-XXXXXX 目录，换一份看 / 关窗时删掉，别的路径一律不删', async () => {
  const removed = []
  const temps = createTempDirs(async (dir) => { removed.push(dir) })
  temps.track([
    { file: 'C:\\temp\\sidemate-preview-Ab12Cd\\image-0001.png' },
    { file: 'C:\\temp\\sidemate-preview-Ab12Cd\\image-0002.png' },
    { file: 'C:\\temp\\sidemate-preview-Zz99Yy\\image-0001.png' },
    { file: 'C:\\Users\\slow\\文档\\image-0001.png' },
    { file: 'C:\\temp\\sidemate-preview-\\x.png' },
    {},
  ])
  temps.track(null)
  assert.equal(temps.size(), 2)
  const gone = await temps.clear()
  assert.deepEqual(gone.sort(), ['C:\\temp\\sidemate-preview-Ab12Cd', 'C:\\temp\\sidemate-preview-Zz99Yy'])
  assert.deepEqual(removed.sort(), gone.sort())
  assert.equal(temps.size(), 0)
  // 删不掉也不抛
  const broken = createTempDirs(async () => { throw new Error('占用中') })
  broken.track([{ file: 'C:\\temp\\sidemate-preview-Ab12Cd\\a.png' }])
  await broken.clear()
})

test('真删：目录连里面的图一起删掉', async () => {
  const dir = scratch()
  const shots = join(dir, 'sidemate-preview-Q1w2E3')
  mkdirSync(shots)
  writeFileSync(join(shots, 'image-0001.png'), 'png')
  const temps = createTempDirs()
  temps.track([{ file: join(shots, 'image-0001.png') }])
  await temps.clear()
  assert.throws(() => readFileSync(join(shots, 'image-0001.png')))
})

test('主进程：换一份看（新的一份渲出来之前）、关窗时都清；每次渲出来的图都记下来', () => {
  const SHELL = readFileSync(fileURLToPath(new URL('../../app/preview/shell.mjs', import.meta.url)), 'utf8')
  assert.match(SHELL, /\/\/ 上一份渲出来的图用不上了\s*void temps\.clear\(\)/)
  assert.match(SHELL, /win\.on\('closed', \(\) => \{ win = null; void temps\.clear\(\) \}\)/)
  assert.match(SHELL, /function imagesOf\(images, dpi\) \{\s*temps\.track\(images\)/)
})
