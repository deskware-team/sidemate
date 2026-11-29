// Word 成品的中文字体兜底（11-28）：python-docx 空白模板生成的 docx，跑一遍以后中文字体、东亚语言、标题颜色都对；
// 模型自己写了中文字体的不动；挂着主题又写了字体的，去掉主题。要随包 Python（payload/python），没有就跳过。
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { docxTargets, fixDocxFonts, pythonExe } from '../../app/dsh/docx-fonts.mjs'
import { payloadLayout } from '../../app/dsh/index.mjs'

const root = payloadLayout().python
const exe = pythonExe(root)
const skip = existsSync(exe) ? false : '没有随包 Python（npm run payload）'
const env = { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1' }
const py = (code, ...args) => {
  const r = spawnSync(exe, ['-c', code, ...args], { encoding: 'utf8', env })
  if (r.status !== 0) throw new Error(r.stderr)
  return r.stdout.trim()
}

// 读 styles.xml / document.xml 里要看的几处
const READ = `
import sys, re, zipfile, json
z = zipfile.ZipFile(sys.argv[1])
s = z.read('word/styles.xml').decode('utf8'); d = z.read('word/document.xml').decode('utf8')
dd = re.search(r'<w:docDefaults>.*?</w:docDefaults>', s, re.S).group(0)
def style(sid): m = re.search(r'w:styleId="%s".*?</w:style>' % sid, s, re.S); return m.group(0) if m else ''
print(json.dumps({
  'defaults': re.findall(r'<w:rFonts[^>]*/>', dd), 'lang': re.findall(r'<w:lang [^>]*/>', dd),
  'h1': re.findall(r'<w:rFonts[^>]*/>|<w:color[^>]*/>', style('Heading1')),
  'title': re.findall(r'<w:rFonts[^>]*/>|<w:color[^>]*/>', style('Title')),
  'runs': re.findall(r'<w:rFonts[^>]*/>', d),
}, ensure_ascii=False))
`
const read = (file) => JSON.parse(py(READ, file))

test('docxTargets：只要 .docx，不要 Word 开着时留的 ~$ 临时文件', () => {
  assert.deepEqual(docxTargets(['C:/t/a.docx', 'C:/t/~$a.docx', 'C:/t/b.pptx', 'C:/t/C.DOCX']), ['C:/t/a.docx', 'C:/t/C.DOCX'])
})

test('python-docx 空白模板：补上正文宋体、标题黑体、东亚语言 zh-CN，标题去掉模板的蓝色；写了字体又挂主题的去掉主题', { skip }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'docx-fonts-'))
  try {
    const file = join(dir, '报告.docx')
    py(`
import sys
from docx import Document
from docx.oxml.ns import qn
d = Document()
d.add_heading('环境自检报告', level=0)
d.add_heading('一、结论', level=1)
d.add_paragraph('一切正常。')
p = d.add_paragraph()
r = p.add_run('这段模型自己定了仿宋')
r.font.name = 'FangSong'
r._element.rPr.rFonts.set(qn('w:eastAsia'), '仿宋')
r._element.rPr.rFonts.set(qn('w:eastAsiaTheme'), 'minorEastAsia')
d.save(sys.argv[1])
`, file)
    const before = read(file)
    assert.match(before.defaults[0], /eastAsiaTheme="minorEastAsia"/)
    const fixed = await fixDocxFonts([file], { pythonRoot: root })
    assert.deepEqual(fixed, [file])
    const after = read(file)
    assert.match(after.defaults[0], /w:eastAsia="宋体"/)
    assert.doesNotMatch(after.defaults[0], /eastAsiaTheme/)
    assert.match(after.lang[0], /w:eastAsia="zh-CN"/)
    assert.match(after.h1.join(' '), /w:eastAsia="黑体"/)
    assert.match(after.h1.join(' '), /<w:color w:val="000000"\/>/)
    assert.match(after.title.join(' '), /w:eastAsia="黑体"/)
    // 模型自己写的仿宋留着，主题去掉（不然主题会盖掉它）
    const own = after.runs.find((one) => one.includes('仿宋'))
    assert.ok(own)
    assert.doesNotMatch(own, /eastAsiaTheme/)
    // 文件还能用 python-docx 打开，字都在
    assert.equal(py(`
import sys
from docx import Document
print(len(Document(sys.argv[1]).paragraphs))
`, file), '4')
    // 再跑一遍：已经有中文字体了，不再动
    assert.deepEqual(await fixDocxFonts([file], { pythonRoot: root }), [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('主题里已经给了中文字体的文档（比如用户自己的模板）：一处不动', { skip }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'docx-fonts-'))
  try {
    const file = join(dir, '照模板.docx')
    py(`
import sys, zipfile, re, io
from docx import Document
d = Document(); d.add_paragraph('有模板'); buf = io.BytesIO(); d.save(buf)
src = zipfile.ZipFile(io.BytesIO(buf.getvalue()))
with zipfile.ZipFile(sys.argv[1], 'w') as out:
    for info in src.infolist():
        data = src.read(info.filename)
        if info.filename == 'word/theme/theme1.xml':
            data = re.sub(rb'<a:ea typeface=""/>', '<a:ea typeface="等线"/>'.encode('utf8'), data)
        out.writestr(info, data)
`, file)
    assert.deepEqual(await fixDocxFonts([file], { pythonRoot: root }), [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('新闻转 Word：正文里的 [标题](链接) 换成能点的超链接，字只留标题；用户模板也换', { skip }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'docx-fonts-'))
  try {
    const file = join(dir, '新闻.docx')
    // 主题里给了中文字体（字体那一步不动），链接这一步照样做
    py(`
import sys, zipfile, re, io
from docx import Document
d = Document()
d.add_paragraph('来源：甲站 [甲厂发了新模型](https://a.example/news/1?x=1&y=2)')
p = d.add_paragraph()
r = p.add_run('两条：[一](https://b.example/1) 和 [二](https://c.example/2) 完')
r.bold = True
p = d.add_paragraph()
p.add_run('拆开的 [不')
p.add_run('碰](https://d.example/3)')
d.add_paragraph('不是链接的 [方括号] 和 (圆括号)')
buf = io.BytesIO(); d.save(buf)
src = zipfile.ZipFile(io.BytesIO(buf.getvalue()))
with zipfile.ZipFile(sys.argv[1], 'w') as out:
    for info in src.infolist():
        data = src.read(info.filename)
        if info.filename == 'word/theme/theme1.xml':
            data = re.sub(rb'<a:ea typeface=""/>', '<a:ea typeface="等线"/>'.encode('utf8'), data)
        out.writestr(info, data)
`, file)
    assert.deepEqual(await fixDocxFonts([file], { pythonRoot: root }), [file])
    const got = JSON.parse(py(`
import sys, zipfile, json, re
z = zipfile.ZipFile(sys.argv[1])
d = z.read('word/document.xml').decode('utf8'); rels = z.read('word/_rels/document.xml.rels').decode('utf8')
from docx import Document
doc = Document(sys.argv[1])
links = []
for m in re.finditer(r'<w:hyperlink r:id="(rId\\d+)">(.*?)</w:hyperlink>', d, re.S):
    target = re.search(r'Id="%s"[^>]*Target="([^"]+)"|Target="([^"]+)"[^>]*Id="%s"' % (m.group(1), m.group(1)), rels)
    text = ''.join(re.findall(r'<w:t[^>]*>([^<]*)</w:t>', m.group(2)))
    links.append([text, (target.group(1) or target.group(2)).replace('&amp;', '&'), 'w:val="0563C1"' in m.group(2), '<w:u w:val="single"/>' in m.group(2), '<w:b/>' in m.group(2)])
texts = [''.join(re.findall(r'<w:t[^>]*>([^<]*)</w:t>', p)) for p in re.findall(r'<w:p[ >].*?</w:p>', d, re.S)]
print(json.dumps({'links': links, 'texts': texts, 'external': rels.count('TargetMode="External"'), 'paras': len(doc.paragraphs)}, ensure_ascii=False))
`, file))
    assert.deepEqual(got.links, [
      ['甲厂发了新模型', 'https://a.example/news/1?x=1&y=2', true, true, false],
      ['一', 'https://b.example/1', true, true, true],
      ['二', 'https://c.example/2', true, true, true],
    ])
    assert.equal(got.external, 3)
    assert.deepEqual(got.texts, ['来源：甲站 甲厂发了新模型', '两条：一 和 二 完', '拆开的 [不碰](https://d.example/3)', '不是链接的 [方括号] 和 (圆括号)'])
    assert.equal(got.paras, 4, '文件还能用 python-docx 打开')
    // 再跑一遍：没有 Markdown 链接了，不再动
    assert.deepEqual(await fixDocxFonts([file], { pythonRoot: root }), [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('坏文件、不存在的文件：跳过，不报错', { skip }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'docx-fonts-'))
  try {
    const bad = join(dir, '坏的.docx')
    writeFileSync(bad, 'not a zip')
    const logs = []
    assert.deepEqual(await fixDocxFonts([bad, join(dir, '没有.docx')], { pythonRoot: root, log: (...p) => logs.push(p.join(' ')) }), [])
    assert.ok(logs.length)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
