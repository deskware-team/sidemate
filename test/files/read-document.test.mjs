// 读文档脚本（app/files/read_document.py）：空文件、加了密码、老版 Office 改了后缀、表格太长、txt 编码
// 测试文件都是现造的（不提交二进制样本）；没装随包 Python 就跳过。

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath } from 'node:url'

const roots = []
after(() => { for (const dir of roots) rmSync(dir, { recursive: true, force: true }) })
const scratch = () => { const dir = mkdtempSync(join(tmpdir(), 'sidemate-readdoc-')); roots.push(dir); return dir }

const SCRIPT = fileURLToPath(new URL('../../app/files/read_document.py', import.meta.url))
// 小标（表格没读完那一句）照 app/copy 里的话传进去，{n} 读了几行、{total} 一共多少行
const LABELS = JSON.stringify({ moreRows: '（只读了前 {n} 行，一共 {total} 行，要算全部请用表格工具）' })

const pythonPath = () => process.env.SIDEMATE_TEST_PYTHON || 'C:\\deskware\\work\\m050\\payload\\python\\python.exe'
const havePython = () => existsSync(pythonPath())

// 跑脚本读一份文件，回它打印的那行 JSON
function readDoc(python, file, { isolated = true, env = {} } = {}) {
  const args = isolated ? ['-I', SCRIPT, file] : [SCRIPT, file]
  const out = execFileSync(python, args, { encoding: 'utf8', env: { ...process.env, SIDEMATE_READ_LABELS: LABELS, ...env } })
  return JSON.parse(String(out).trim().split(/\r?\n/).pop())
}

// 有没有 charset_normalizer：探一下 import（不带 -I，-I 不认 PYTHONPATH）
const hasCharsetNormalizer = (python) => {
  try { execFileSync(python, ['-c', 'import charset_normalizer'], { stdio: 'ignore' }); return true } catch { return false }
}

test('空文件：0 字节说是空文件，不当解析失败', (t2) => {
  const python = pythonPath()
  if (!havePython()) { t2.skip('python is not installed'); return }
  const dir = scratch()
  const file = join(dir, '空.txt')
  writeFileSync(file, '')
  const got = readDoc(python, file)
  assert.equal(got.ok, false)
  assert.equal(got.error, 'empty')
})

test('加了密码的 Office 文件：OLE 头 + 有 EncryptedPackage 流，说是加了密码', (t2) => {
  const python = pythonPath()
  if (!havePython()) { t2.skip('python is not installed'); return }
  const dir = scratch()
  const ole = Buffer.alloc(1024)
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(ole, 0)
  const withKey = Buffer.from(ole)
  Buffer.from('EncryptedPackage', 'utf16le').copy(withKey, 600)
  const file = join(dir, '加密.docx')
  writeFileSync(file, withKey)
  const got = readDoc(python, file)
  assert.equal(got.ok, false)
  assert.equal(got.error, 'encrypted')
})

test('老版 Office 改了后缀：OLE 头但没有 EncryptedPackage 流，说是老版文件', (t2) => {
  const python = pythonPath()
  if (!havePython()) { t2.skip('python is not installed'); return }
  const dir = scratch()
  const ole = Buffer.alloc(1024)
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(ole, 0)
  const file = join(dir, '假的.docx')
  writeFileSync(file, ole)
  const got = readDoc(python, file)
  assert.equal(got.ok, false)
  assert.equal(got.error, 'oldFormat')
})

test('表格太长：只读前 300 行，说出一共多少行', (t2) => {
  const python = pythonPath()
  if (!havePython()) { t2.skip('python is not installed'); return }
  const dir = scratch()
  const make = [
    'import openpyxl, sys',
    'w = openpyxl.Workbook(); ws = w.active; ws.title = "表"',
    'for i in range(1, 351): ws.append(["行" + str(i)])',
    'w.save(sys.argv[1] + "/长表.xlsx")',
  ].join('\n')
  execFileSync(python, ['-I', '-c', make, dir])
  const got = readDoc(python, join(dir, '长表.xlsx'))
  assert.equal(got.ok, true, JSON.stringify(got))
  assert.ok(got.text.includes('只读了前 300 行'), got.text.slice(-200))
  assert.ok(got.text.includes('一共 350 行'), got.text.slice(-200))
  assert.ok(got.text.includes('行300'), '读到第 300 行')
  assert.ok(!got.text.includes('行301'), '第 301 行不读')
})

test('txt 的编码：UTF-16 带 BOM、GBK、没 BOM 的 UTF-8 都读对', (t2) => {
  const python = pythonPath()
  if (!havePython()) { t2.skip('python is not installed'); return }
  const dir = scratch()
  const make = [
    'import sys',
    'open(sys.argv[1] + "/宽.txt", "wb").write("宽编码的通知".encode("utf-16"))',
    'open(sys.argv[1] + "/国.txt", "wb").write("国标编码的通知".encode("gbk"))',
    'open(sys.argv[1] + "/普.txt", "wb").write("普通编码的通知".encode("utf-8"))',
  ].join('\n')
  execFileSync(python, ['-I', '-c', make, dir])
  for (const [name, want] of [['宽.txt', '宽编码的通知'], ['国.txt', '国标编码的通知'], ['普.txt', '普通编码的通知']]) {
    const got = readDoc(python, join(dir, name))
    assert.equal(got.ok, true, JSON.stringify(got))
    assert.equal(got.text, want, name)
  }
})

test('txt 的编码：Big5（有 charset_normalizer 才读得对）', (t2) => {
  const python = pythonPath()
  if (!havePython()) { t2.skip('python is not installed'); return }
  if (!hasCharsetNormalizer(python)) { t2.skip('charset_normalizer is not installed'); return }
  const dir = scratch()
  const make = 'import sys; open(sys.argv[1] + "/繁.txt", "wb").write("繁體中文測試".encode("big5"))'
  execFileSync(python, ['-I', '-c', make, dir])
  // charset_normalizer 装在别处时要靠 PYTHONPATH，-I 不认它，所以这次不隔离
  const got = readDoc(python, join(dir, '繁.txt'), { isolated: false })
  assert.equal(got.ok, true, JSON.stringify(got))
  assert.equal(got.text, '繁體中文測試')
})
