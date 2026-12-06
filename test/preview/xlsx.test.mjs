// Excel 大表（#6）：自己读 .xlsx 里的表名和数据区（app/preview/xlsx.mjs），大表就能按行一段一段渲。
// 原来整本一次渲：3000 行要等 15 秒，5000 行超过套件一次 20 张图的上限直接「没转出来」。
// 这里在测试里拼一个最小的 .xlsx（zip）来读：存储的、压缩的条目都有。

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateRawSync } from 'node:zlib'
import { columnNumber, dimensionOf, sheetsOf, targetsOf, xlsxSheets } from '../../app/preview/xlsx.mjs'

const roots = []
test.after(() => {
  for (const dir of roots) { try { rmSync(dir, { recursive: true, force: true }) } catch { /* 删不掉留给系统清 */ } }
})
function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-pv-xlsx-'))
  roots.push(dir)
  return dir
}

// 拼一个 zip：[{ name, text, deflate }]（CRC 不核，读的这边也不核）
function zip(entries) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const one of entries) {
    const name = Buffer.from(one.name, 'utf8')
    const raw = Buffer.from(one.text, 'utf8')
    const data = one.deflate ? deflateRawSync(raw) : raw
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(one.deflate ? 8 : 0, 8)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(name.length, 26)
    locals.push(local, name, data)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(one.deflate ? 8 : 0, 10)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(raw.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, name)
    offset += 30 + name.length + data.length
  }
  const dir = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(dir.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, dir, end])
}

const WORKBOOK = '<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>'
  + '<sheet name="明细" sheetId="1" r:id="rId1"/><sheet name="藏起来" sheetId="2" state="hidden" r:id="rId2"/>'
  + '<sheet name="R&amp;D 汇总" sheetId="3" r:id="rId3"/></sheets></workbook>'
const RELS = '<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
  + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/xl/worksheets/sheet2.xml"/>'
  + '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/>'
  + '<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'
const sheet = (ref) => `<worksheet><dimension ref="${ref}"/><sheetData>${'<row r="1"><c r="A1"><v>1</v></c></row>'.repeat(200)}</sheetData></worksheet>`

test('读出表名（实体解开）、藏起来的表、每张表的数据区：存储的、压缩的条目都认', async () => {
  const dir = scratch()
  const file = join(dir, '大表.xlsx')
  writeFileSync(file, zip([
    { name: '[Content_Types].xml', text: '<Types/>' },
    { name: 'xl/workbook.xml', text: WORKBOOK, deflate: true },
    { name: 'xl/_rels/workbook.xml.rels', text: RELS },
    { name: 'xl/worksheets/sheet1.xml', text: sheet('A1:F5001'), deflate: true },
    { name: 'xl/worksheets/sheet2.xml', text: sheet('A1:B2') },
    { name: 'xl/worksheets/sheet3.xml', text: sheet('A1:AN21'), deflate: true },
  ]))
  assert.deepEqual(await xlsxSheets(file), [
    { name: '明细', hidden: false, cols: 6, rows: 5001 },
    { name: '藏起来', hidden: true, cols: 2, rows: 2 },
    { name: 'R&D 汇总', hidden: false, cols: 40, rows: 21 },
  ])
})

test('被做过手脚的「解压炸弹」：workbook 压缩后很小、解开 40 MB（超过上限），给 null，不把主进程撑爆', async () => {
  const dir = scratch()
  const file = join(dir, '炸弹.xlsx')
  writeFileSync(file, zip([
    { name: 'xl/workbook.xml', text: ' '.repeat(40 * 1024 * 1024), deflate: true },
    { name: 'xl/_rels/workbook.xml.rels', text: RELS },
  ]))
  const before = process.memoryUsage().rss
  assert.equal(await xlsxSheets(file), null)
  assert.ok(process.memoryUsage().rss - before < 200 * 1024 * 1024, '没把 40 MB 整个解出来再处理')
})

test('读不出来就给 null（调用方照整本渲的老办法）：不是 zip、少了 workbook、看得见的表没写数据区', async () => {
  const dir = scratch()
  writeFileSync(join(dir, '不是.xlsx'), '这不是 zip')
  assert.equal(await xlsxSheets(join(dir, '不是.xlsx')), null)
  assert.equal(await xlsxSheets(join(dir, '没有这个.xlsx')), null)
  writeFileSync(join(dir, '空.xlsx'), '')
  assert.equal(await xlsxSheets(join(dir, '空.xlsx')), null)
  writeFileSync(join(dir, '缺.xlsx'), zip([{ name: 'xl/_rels/workbook.xml.rels', text: RELS }]))
  assert.equal(await xlsxSheets(join(dir, '缺.xlsx')), null)
  writeFileSync(join(dir, '只有一格.xlsx'), zip([
    { name: 'xl/workbook.xml', text: WORKBOOK },
    { name: 'xl/_rels/workbook.xml.rels', text: RELS },
    { name: 'xl/worksheets/sheet1.xml', text: sheet('A1') },
    { name: 'xl/worksheets/sheet2.xml', text: sheet('A1:B2') },
    { name: 'xl/worksheets/sheet3.xml', text: sheet('A1:C3') },
  ]))
  assert.equal(await xlsxSheets(join(dir, '只有一格.xlsx')), null)
})

test('几个小零件：列名换列号、数据区、表、关系', () => {
  assert.equal(columnNumber('A'), 1)
  assert.equal(columnNumber('Z'), 26)
  assert.equal(columnNumber('AA'), 27)
  assert.equal(columnNumber('AN'), 40)
  assert.equal(columnNumber('XFD'), 16384)
  assert.equal(columnNumber('1'), 0)
  assert.deepEqual(dimensionOf('<x:dimension ref="B2:$F$5000"/>'), { cols: 6, rows: 5000 })
  assert.equal(dimensionOf('<dimension ref="A1"/>'), null)
  assert.equal(dimensionOf('<sheetData/>'), null)
  assert.deepEqual(sheetsOf('<sheet r:id="rId7" name="一月" sheetId="9"/>'), [{ name: '一月', hidden: false, rid: 'rId7' }])
  assert.deepEqual(sheetsOf('<sheet name="很藏" sheetId="1" state="veryHidden" r:id="rId1"/>')[0].hidden, true)
  assert.deepEqual([...targetsOf(RELS)], [['rId1', 'xl/worksheets/sheet1.xml'], ['rId2', 'xl/worksheets/sheet2.xml'], ['rId3', 'xl/worksheets/sheet3.xml']])
})
