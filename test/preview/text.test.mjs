// 预览窗读文字、排 CSV、切长 md（app/preview/text.mjs）：
// 编码（GBK 记事本、UTF-16 显示成乱码 #5）、CSV 全部看不了（#2）、长 md 里几百个流程图卡死（深测报告第 4 节）。

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chunkWith, csvDelimiter, CSV_ROWS, decodeText, markdownChunks, MD_CHUNK, parseCsv } from '../../app/preview/text.mjs'
import { markdownBlocks } from '../../app/task/markdown.mjs'

const utf16le = (text, bom = true) => Buffer.concat([bom ? Buffer.from([0xff, 0xfe]) : Buffer.alloc(0), Buffer.from(text, 'utf16le')])
const utf16be = (text) => {
  const le = Buffer.from(text, 'utf16le')
  for (let at = 0; at + 1 < le.length; at += 2) [le[at], le[at + 1]] = [le[at + 1], le[at]]
  return Buffer.concat([Buffer.from([0xfe, 0xff]), le])
}
// 「这是一份测试文本。」的 GBK 字节（老记事本存的 ANSI）
const GBK = Buffer.from('d5e2cac7d2bbb7ddb2e2cad4cec4b1bea1a3', 'hex')

test('认编码：UTF-16 LE / BE（看 BOM）、UTF-8（有效就用，BOM 去掉）、都不是就按 GBK', () => {
  assert.deepEqual(decodeText(utf16le('第一行\r\n第二行')), { text: '第一行\r\n第二行', encoding: 'utf-16le' })
  assert.deepEqual(decodeText(utf16be('大端的')), { text: '大端的', encoding: 'utf-16be' })
  assert.deepEqual(decodeText(Buffer.from('\uFEFF带 BOM 的', 'utf8')), { text: '带 BOM 的', encoding: 'utf-8' })
  assert.deepEqual(decodeText(Buffer.from('没带 BOM', 'utf8')), { text: '没带 BOM', encoding: 'utf-8' })
  assert.deepEqual(decodeText(GBK), { text: '这是一份测试文本。', encoding: 'gbk' })
  // 没有 BOM、英文为主的 UTF-16（单数位上一大半是 0）
  assert.equal(decodeText(utf16le('name,age\r\nTom,3\r\n', false)).encoding, 'utf-16le')
  assert.equal(decodeText(utf16le('name,age\r\nTom,3\r\n', false)).text, 'name,age\r\nTom,3\r\n')
  assert.deepEqual(decodeText(new Uint8Array(0)), { text: '', encoding: 'utf-8' })
  // 中间夹着 NUL 的那种乱码不会再出现
  assert.equal(decodeText(utf16le('中文')).text.includes('\u0000'), false)
})

test('只读了开头一截（大 CSV）：最后半个字切掉，不因此当成 GBK', () => {
  const bytes = Buffer.from('名字,金额\n张三,12\n李四', 'utf8')
  const cut = bytes.subarray(0, bytes.length - 1) // 「四」只剩两个字节
  assert.equal(decodeText(cut, { partial: true }).encoding, 'utf-8')
  assert.equal(decodeText(cut, { partial: true }).text, '名字,金额\n张三,12\n李')
  // 整份读的不放过：坏的就是坏的
  assert.equal(decodeText(cut).encoding, 'gbk')
  // UTF-16 读到半个字
  assert.equal(decodeText(utf16le('一二三').subarray(0, 7), { partial: true }).text, '一二')
})

test('CSV：引号里的逗号、换行，两个引号算一个；\\r\\n、\\n、\\r 都算换行', () => {
  const text = '名字,备注,金额\r\n"张三","买了 ""三件"" 东西，共计",12\r\n李四,"第一行\n第二行",7\n王五,,3'
  const got = parseCsv(text)
  assert.deepEqual(got.rows, [
    ['名字', '备注', '金额'],
    ['张三', '买了 "三件" 东西，共计', '12'],
    ['李四', '第一行\n第二行', '7'],
    ['王五', '', '3'],
  ])
  assert.equal(got.columns, 3)
  assert.equal(got.truncated, false)
  // 引号里的逗号不分格
  assert.deepEqual(parseCsv('"a,b",c').rows, [['a,b', 'c']])
  // 结尾的换行不多出一空行；空的给空表
  assert.deepEqual(parseCsv('a,b\n').rows, [['a', 'b']])
  assert.deepEqual(parseCsv('').rows, [])
  assert.deepEqual(parseCsv('\uFEFFa,b').rows, [['a', 'b']])
  // 只有 \r 的老写法
  assert.deepEqual(parseCsv('a\rb').rows, [['a'], ['b']])
})

test('CSV 的分隔符：逗号、分号、制表符看第一行哪个多；Excel 写的「sep=;」也认', () => {
  assert.equal(csvDelimiter('a,b,c\n1;2'), ',')
  assert.equal(csvDelimiter('a;b;c\n1,2'), ';')
  assert.equal(csvDelimiter('a\tb\tc'), '\t')
  assert.equal(csvDelimiter('"x;y;z",b'), ',')
  assert.deepEqual(parseCsv('sep=;\nname;age\nTom;3').rows, [['name', 'age'], ['Tom', '3']])
  assert.deepEqual(parseCsv('a;b\n1;2').rows, [['a', 'b'], ['1', '2']])
})

test('CSV 太长只拆前几千行（后面的不拆，标出来，页面写「只显示前 N 行」）', () => {
  const text = Array.from({ length: CSV_ROWS + 500 }, (_, at) => `${at},第${at}行`).join('\n')
  const got = parseCsv(text)
  assert.equal(got.rows.length, CSV_ROWS)
  assert.equal(got.truncated, true)
  const start = performance.now()
  parseCsv(`${'1,2,3,4,5\n'.repeat(400000)}`)
  assert.ok(performance.now() - start < 200, '只拆前几千行，后面的不碰')
  assert.equal(parseCsv('a\nb', { maxRows: 1 }).truncated, true)
  assert.equal(parseCsv('a', { maxRows: 1 }).truncated, false)
})

test('长 md 切成一段一段：只在代码块外面的空行处切，切开以后排出来的块跟整份一起排一模一样', () => {
  const section = (n) => [
    `## 第 ${n} 节`, '', '正文一段，带 **粗体** 和 [链接](https://example.com)。', '',
    '| 门店 | 一月 |', '| --- | --- |', `| 东湖 | ${n} |`, '',
    '- 一', '- 二', '',
    '```mermaid', 'graph LR', '', '  A --> B', '```', '',
    '$$', 'E = mc^2', '$$', '',
    '```js', 'const a = 1', '', 'const b = 2', '```', '',
  ].join('\n')
  const text = Array.from({ length: 60 }, (_, at) => section(at)).join('\n')
  for (const options of [{}, { size: 300 }, { size: 50, heavy: 1 }, { size: 1e9, heavy: 1e9 }]) {
    const chunks = markdownChunks(text, options)
    assert.equal(chunks.join('\n'), text)
    assert.deepEqual(chunks.flatMap((one) => markdownBlocks(one)), markdownBlocks(text), JSON.stringify(options))
    // 代码块不会被切在中间
    for (const one of chunks) assert.equal((one.match(/^\s*```/gm) || []).length % 2, 0)
  }
  // 一段最多 4 个流程图 / 公式块（滚到快看见才画下一段）
  const chunks = markdownChunks(text)
  assert.ok(chunks.length >= 60 / 2)
  for (const one of chunks) assert.ok((one.match(/```mermaid/g) || []).length <= 4)
  // 短的、没有流程图的不切
  assert.deepEqual(markdownChunks('# 一\n\n二'), ['# 一\n\n二'])
  assert.ok(MD_CHUNK >= 10000)
})

test('Ctrl+F 往下画：没画的段（from 往后）里头一个含这个词的是第几段；拿原文查、不分大小写，没有给 -1', () => {
  const chunks = ['# 开头\n\n正文', '第二段 Mermaid', '第三段 关键词', '第四段 关键词']
  assert.equal(chunkWith(chunks, 1, '关键词'), 2)
  assert.equal(chunkWith(chunks, 3, '关键词'), 3)
  assert.equal(chunkWith(chunks, 4, '关键词'), -1)
  assert.equal(chunkWith(chunks, 1, 'MERMAID'), 1)
  // 已经画了的段不算
  assert.equal(chunkWith(chunks, 1, '开头'), -1)
  assert.equal(chunkWith(chunks, 0, ''), -1)
})

test('CRLF 的 md 也照样切（空行是「\\r」）', () => {
  const text = Array.from({ length: 30 }, (_, at) => `## 节 ${at}\r\n\r\n\`\`\`mermaid\r\ngraph LR\r\n\`\`\`\r\n`).join('\r\n')
  const chunks = markdownChunks(text)
  assert.ok(chunks.length > 1)
  assert.equal(chunks.join('\n'), text)
  assert.deepEqual(chunks.flatMap((one) => markdownBlocks(one)), markdownBlocks(text))
})
