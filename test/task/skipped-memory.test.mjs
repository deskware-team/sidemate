// 重启以后：以前轮次拷不进来的（.env、原件没了、快捷方式）不再自动重试，
// 也不跟着下一句不相干的话走（以前重启一次就重试一遍，旧的那份被夹进新的一句）。
// 12-15 审：不做输入限制，大图、坏图、什么类型都照拷，不再记成「没收下」。

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { freshFiles } from '../../app/task/attach.mjs'
import { loadSkipped, prepareTask, rememberSkipped } from '../../app/workspace/index.mjs'
import { pngBytes } from '../workspace/image-bytes.mjs'

const roots = []
const now = new Date(2026, 10, 4)

after(() => {
  for (const dir of roots) { try { rmSync(dir, { recursive: true, force: true }) } catch { /* 删不掉留给系统 */ } }
})

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-skipmem-'))
  roots.push(dir)
  return dir
}

function writeBytes(path, bytes) {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, bytes)
  return path
}

// 拷文件的假壳：真拷的话说明这一轮又去试了以前没收下的
const deps = {
  copyMaterials: () => { throw new Error('以前没收下的，不该再拷一遍') },
}

test('拷不进来的那几份（.env）记在任务文件夹里：重启以后还认得；超大分辨率的图照拷、不记', () => {
  const root = scratch()
  const folder = join(root, '材料')
  const big = writeBytes(join(folder, '超大分辨率.png'), pngBytes(16000, 16000))
  const env = writeBytes(join(folder, '.env'), Buffer.from('KEY=1'))
  const task = prepareTask({ paths: [folder], prompt: '看看', root, now })
  const remembered = loadSkipped(task.workspace)
  assert.deepEqual(remembered.map((one) => one.path), [env])
  assert.equal(remembered[0].reason, 'env-file')
  assert.ok(task.copied.some((one) => one.from === big), '大图照拷')
  assert.ok(existsSync(join(task.workspace, 'received', '超大分辨率.png')))
})

test('重启以后下一句不相干的话：以前拷不进来的不再重试，也不跟进去', () => {
  const root = scratch()
  const folder = join(root, '材料')
  const big = writeBytes(join(folder, '超大分辨率.png'), pngBytes(16000, 16000))
  const env = writeBytes(join(folder, '.env'), Buffer.from('KEY=1'))
  const note = writeBytes(join(folder, '要点.md'), Buffer.from('正文'))
  const task = prepareTask({ paths: [folder], prompt: '看看', root, now })
  // 重启：新的 task（跳过过的清单是空的），工作区还在
  const again = { workspace: task.workspace, prepared: { copied: task.copied, skipped: [] } }
  const copied = freshFiles(deps, again, [env, big, note], () => {})
  // 拷过的那几份（大图也拷过了）照旧指过去；以前没收下的那份不重试，也不报成这一轮没收下的
  assert.deepEqual(copied.map((one) => one.name), ['超大分辨率.png', '要点.md'])
  assert.deepEqual(again.prepared.skipped, [], '不跟着这一句不相干的话走')
})

test('被别的程序占着的那份不记：下次再拖照样试', () => {
  const root = scratch()
  const folder = join(root, '材料')
  mkdirSync(folder, { recursive: true })
  const task = prepareTask({ paths: [folder], prompt: '看看', root, now })
  const locked = join(folder, '锁着的.docx')
  writeBytes(locked, Buffer.from('x'))
  rememberSkipped(task.workspace, [{ path: locked, reason: 'unreadable' }])
  assert.deepEqual(loadSkipped(task.workspace), [], '占着的不记')
})
