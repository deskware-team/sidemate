// 每一轮开工前给成品留版本：改过的才留，最多留 10 份，received\ 和 .sidemate\ 里不留，拷不动不挡这一轮。

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { KEEP_MAX, keepVersion } from '../../app/task/outputs.mjs'
import { processBase } from '../../app/task/process-dir.mjs'
import { MAX_VERSIONS, snapshotVersions, versionCount } from '../../app/task/versions.mjs'

const roots = []

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-ver-'))
  roots.push(dir)
  return dir
}

after(() => {
  for (const dir of roots) { try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* Windows 上删不掉就留给系统清 */ } }
})

// 开工前留的版本放在 .sidemate\versions\before\<文件名>\ 里
function versionsDir(workspace, name) {
  return join(workspace, '.sidemate', 'versions', 'before', name)
}

test('改过的才留版本，没动过的不留', () => {
  const workspace = scratch()
  const file = join(workspace, '报告.docx')
  writeFileSync(file, '一版')
  const first = snapshotVersions(workspace)
  assert.equal(first.length, 1)
  assert.ok(first[0].includes(join('.sidemate', 'versions', 'before', '报告.docx')), first[0])
  assert.equal(versionCount(workspace, '报告.docx'), 1)
  // 没动过：再留一次也不多留
  assert.deepEqual(snapshotVersions(workspace), [])
  assert.equal(versionCount(workspace, '报告.docx'), 1)
  // 改过了：留新的一份（长度也变了：只比修改时间和大小，同一毫秒里写一样长的认不出来）
  writeFileSync(file, '二版，加了一段')
  const third = snapshotVersions(workspace)
  assert.equal(third.length, 1)
  assert.equal(versionCount(workspace, '报告.docx'), 2)
  // 留的那几份里能找出旧的那一版
  const names = readdirSync(versionsDir(workspace, '报告.docx'))
  assert.equal(names.length, 2)
  assert.ok(names.every((one) => one.endsWith('.docx')), names.join(','))
})

test('内容变了但修改时间和大小都没变的，不留新的一份', () => {
  const workspace = scratch()
  const file = join(workspace, '材料.docx')
  writeFileSync(file, '一版')
  const st = statSync(file)
  assert.equal(snapshotVersions(workspace).length, 1)
  // 内容换掉，长度一样，再把修改时间改回去
  writeFileSync(file, '二版')
  utimesSync(file, new Date(st.atimeMs), new Date(st.mtimeMs))
  assert.deepEqual(snapshotVersions(workspace), [])
  assert.equal(versionCount(workspace, '材料.docx'), 1)
})

test('一个文件最多留 10 份，多的把最老的删掉', () => {
  const workspace = scratch()
  const file = join(workspace, '材料.docx')
  for (let i = 0; i < MAX_VERSIONS + 3; i += 1) {
    writeFileSync(file, `第 ${i} 版`)
    // 修改时间手动往前挪，免得同一秒里写好几版看不出来
    const at = new Date(Date.now() + i * 1000)
    utimesSync(file, at, at)
    snapshotVersions(workspace)
  }
  assert.equal(versionCount(workspace, '材料.docx'), MAX_VERSIONS)
})

test('received\\ 和 .sidemate\\ 里的不留版本', () => {
  const workspace = scratch()
  mkdirSync(join(workspace, 'received'), { recursive: true })
  writeFileSync(join(workspace, 'received', '范本.docx'), '范本')
  mkdirSync(join(workspace, '.sidemate'), { recursive: true })
  writeFileSync(join(workspace, '.sidemate', '中间稿.docx'), '中间')
  assert.deepEqual(snapshotVersions(workspace), [])
  assert.equal(existsSync(join(workspace, '.sidemate', 'versions')), false)
})

test('太大了的不拷，记一行日志', () => {
  const workspace = scratch()
  const file = join(workspace, '大文件.pptx')
  writeFileSync(file, Buffer.alloc(KEEP_MAX + 1))
  const logs = []
  const saved = snapshotVersions(workspace, { log: (kind, info) => logs.push([kind, info]) })
  assert.deepEqual(saved, [])
  assert.equal(versionCount(workspace, '大文件.pptx'), 0)
  assert.equal(logs.length, 1)
  assert.equal(logs[0][0], 'version-skip')
  assert.equal(logs[0][1].reason, 'too-large')
})

test('拷不动就跳过，不抛错，也不挡这一轮', () => {
  const workspace = scratch()
  // .sidemate 被一个文件占着，版本目录建不出来
  writeFileSync(join(workspace, '.sidemate'), '占着')
  writeFileSync(join(workspace, '报告.docx'), '一版')
  const logs = []
  const saved = snapshotVersions(workspace, { log: (kind, info) => logs.push([kind, info]) })
  assert.deepEqual(saved, [])
  assert.equal(logs.length, 1)
  assert.equal(logs[0][0], 'version-skip')
})

test('伙伴的版本留在 files 外面那层（bots\<编号>\.sidemate\versions），模型在 files 里删不到；任务文件夹照旧（12-10 小周）', () => {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-ver-bot-'))
  try {
    const ws = join(root, 'bots', 'desk', 'files')
    mkdirSync(ws, { recursive: true })
    assert.equal(processBase(ws), join(root, 'bots', 'desk'))
    const plain = join(root, 'tasks', '20261210120000')
    assert.equal(processBase(plain), plain, '任务文件夹照旧')
    // 开工前留一份
    writeFileSync(join(ws, '纪要.docx'), 'v1')
    const saved = snapshotVersions(ws)
    assert.equal(saved.length, 1)
    assert.ok(saved[0].startsWith(join(root, 'bots', 'desk', '.sidemate', 'versions')), saved[0])
    assert.equal(existsSync(join(ws, '.sidemate')), false, 'files 里不该再有 .sidemate')
    assert.equal(versionCount(ws, '纪要.docx'), 1)
    // 出卡时留的那份也在外面
    const kept = keepVersion(ws, 2, join(ws, '纪要.docx'))
    assert.equal(kept, join(root, 'bots', 'desk', '.sidemate', 'versions', '2', '纪要.docx'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})