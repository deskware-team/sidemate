// 伙伴写到资料外面的文件（12-16 用户：定时任务写回「收件」的摘要，资料列表里看不到）：记一笔、资料列表照样列
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { noteWrote, readMadeOutside } from '../../app/bots/made-outside.mjs'
import { listMaterials } from '../../app/bots/materials.mjs'
import { wrotePath } from '../../app/dsh/tool-calls.mjs'

function lab() {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-made-out-'))
  const home = join(root, 'bots', 'desk')
  const work = join(home, 'files')
  const inbox = join(root, 'inbox')
  mkdirSync(work, { recursive: true })
  mkdirSync(inbox, { recursive: true })
  return { root, home, work, inbox }
}

test('写到资料外面的：记一笔，资料「它做的」里列出来（带 outside，点了打开原处那份）；资料里面的不重复记', () => {
  const { root, home, work, inbox } = lab()
  try {
    const out = join(inbox, 'summary.md')
    writeFileSync(out, '# 摘要\n')
    writeFileSync(join(work, 'report.docx'), 'x')
    assert.equal(noteWrote(home, work, out), true)
    assert.equal(noteWrote(home, work, join(work, 'report.docx')), false, '资料里面的不记，列表本来就列')
    assert.equal(noteWrote(home, work, 'report.docx'), false, '相对路径按资料算，也在里面')
    const made = listMaterials(home).made
    assert.deepEqual(made.map((one) => one.name).sort(), ['report.docx', 'summary.md'])
    assert.equal(made.find((one) => one.name === 'summary.md').outside, true)
    assert.equal(made.find((one) => one.name === 'summary.md').path, out)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('同一份写两次只记一条；文件删了就不列；记录坏了当空', () => {
  const { root, home, work, inbox } = lab()
  try {
    const out = join(inbox, 'summary.md')
    writeFileSync(out, 'a')
    noteWrote(home, work, out, { now: 1 })
    noteWrote(home, work, out, { now: 2 })
    assert.equal(readMadeOutside(home).length, 1)
    rmSync(out)
    assert.deepEqual(readMadeOutside(home), [], '不在了就不列')
    writeFileSync(join(home, '.sidemate', 'made-outside.json'), '{坏的')
    assert.deepEqual(readMadeOutside(home), [])
    assert.equal(noteWrote(home, work, join(inbox, 'b.md')), true, '坏的当空，照样能记')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('wrotePath：写文件的工具做完了给路径；别的工具、没路径的给空', () => {
  assert.equal(wrotePath({ name: 'write', input: { file_path: 'D:\\收件\\a.md' } }), 'D:\\收件\\a.md')
  assert.equal(wrotePath({ name: 'edit', input: { path: 'received/b.md' } }), 'received/b.md')
  assert.equal(wrotePath({ name: 'read', input: { file_path: 'D:\\收件\\a.md' } }), '')
  assert.equal(wrotePath({ name: 'write', input: {} }), '')
  assert.equal(wrotePath(null), '')
})
