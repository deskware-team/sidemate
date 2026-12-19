// 资料页（app/bots/materials.mjs）：它做的、你给它的。
// 做到一半的文件跟定时任务做出来的撞了名：两条都列，名字上加个区分，别长得一模一样。

import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { listMaterials } from '../../app/bots/materials.mjs'

// 一个伙伴的文件夹：files\ 是它干活的地方
function world() {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-materials-'))
  const work = join(root, 'files')
  mkdirSync(work, { recursive: true })
  return { root, work }
}

test('做到一半的文件跟定时任务做出来的同名：两条名字不一样', () => {
  const { root, work } = world()
  try {
    writeFileSync(join(work, '公文.docx'), '做到一半的')
    const dir = join(work, 'scheduled', 'r1', '2026-12-14', '093000')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, '公文.docx'), '定时任务做出来的')
    const { made } = listMaterials(root)
    assert.equal(made.length, 2, '两条都列，一条也不删')
    const names = made.map((one) => one.name)
    assert.equal(new Set(names).size, 2, '名字不一样')
    assert.ok(names.includes('公文.docx'), names.join(' | '))
    assert.ok(names.some((one) => one.startsWith('公文.docx · 定时任务 2026-12-14')), names.join(' | '))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('不撞名的照旧只写文件名', () => {
  const { root, work } = world()
  try {
    writeFileSync(join(work, '周报.docx'), 'x')
    const dir = join(work, 'scheduled', 'r1', '2026-12-14')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, '新闻.md'), 'x')
    const { made } = listMaterials(root)
    assert.deepEqual(made.map((one) => one.name).sort(), ['周报.docx', '新闻.md'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('你给它的：只列 received 里的', () => {
  const { root, work } = world()
  try {
    const given = join(work, 'received')
    mkdirSync(given, { recursive: true })
    writeFileSync(join(given, '原件.pdf'), 'x')
    writeFileSync(join(work, '成品.docx'), 'x')
    const out = listMaterials(root)
    assert.deepEqual(out.given.map((one) => one.name), ['原件.pdf'])
    assert.deepEqual(out.made.map((one) => one.name), ['成品.docx'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
