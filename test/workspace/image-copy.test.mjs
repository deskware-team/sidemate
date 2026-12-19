// 图拷进工作区：12-15 审，不做输入限制（照 dsh / OpenClaw）——坏图、超大图、改了后缀的都照拷，
// 不再先验图（image-size 模块删了）。读不读得了交给模型自己的工具（看不了就开新会话让它自己读，app/task/session.mjs）。
// 原来：坏图、超大图这一轮不收下（记成 image-broken / image-too-big）。

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import test, { after } from 'node:test'
import { copyMaterials, loadSkipped, prepareTask } from '../../app/workspace/index.mjs'
import { jpegBytes, jpegBytesFar, pngBytes, webpBytes } from './image-bytes.mjs'

const roots = []
const now = new Date(2026, 10, 4)

after(() => {
  for (const dir of roots) { try { rmSync(dir, { recursive: true, force: true }) } catch { /* 删不掉留给系统 */ } }
})

function scratch(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  roots.push(dir)
  return dir
}

function writeBytes(path, bytes) {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, bytes)
  return path
}

test('正常的图照收：PNG、JPEG、WebP 都拷进工作区', () => {
  const root = scratch('sidemate-img-ok-')
  const folder = join(root, '材料')
  writeBytes(join(folder, '截图.png'), pngBytes(100, 100))
  writeBytes(join(folder, '照片.jpg'), jpegBytes(1920, 1080))
  writeBytes(join(folder, '样张.webp'), webpBytes(800, 600))
  writeBytes(join(folder, '说明.md'), Buffer.from('正文'))
  const task = prepareTask({ paths: [folder], prompt: '看看这些图', root, now })
  assert.deepEqual(task.copied.map((one) => basename(one.to)).sort(), ['截图.png', '样张.webp', '照片.jpg', '说明.md'])
  assert.deepEqual(task.skipped, [])
})

test('太大的图照拷：不跳过、不记成没收下', () => {
  const root = scratch('sidemate-img-big-')
  const folder = join(root, '材料')
  const big = pngBytes(16000, 16000)
  writeBytes(join(folder, '大图.png'), big)
  writeBytes(join(folder, '要点.md'), Buffer.from('正文'))
  const task = prepareTask({ paths: [folder], prompt: '看看', root, now })
  assert.deepEqual(task.copied.map((one) => basename(one.to)).sort(), ['大图.png', '要点.md'].sort())
  assert.deepEqual(task.skipped, [])
  assert.deepEqual(readFileSync(join(task.workspace, 'received', '大图.png')), big, '原样拷')
  assert.deepEqual(loadSkipped(task.workspace), [])
})

test('坏图照拷：读不出宽高的也拷进去，交给模型自己读', () => {
  const root = scratch('sidemate-img-bad-')
  const folder = join(root, '材料')
  writeBytes(join(folder, '坏图.jpg'), Buffer.from('这根本不是图'))
  writeBytes(join(folder, '图.png'), pngBytes(100, 100))
  const task = prepareTask({ paths: [folder], prompt: '看看', root, now })
  assert.deepEqual(task.copied.map((one) => basename(one.to)).sort(), ['图.png', '坏图.jpg'].sort())
  assert.deepEqual(task.skipped, [])
  assert.equal(readFileSync(join(task.workspace, 'received', '坏图.jpg'), 'utf8'), '这根本不是图')
})

test('中途加材料（接着说时贴的图）也一样：大图、坏图、好图都照拷', () => {
  const root = scratch('sidemate-img-more-')
  const ws = join(root, 'tasks', '202611040000')
  mkdirSync(ws, { recursive: true })
  const big = writeBytes(join(root, '贴的图-1.png'), pngBytes(16000, 16000))
  const bad = writeBytes(join(root, '贴的图-2.jpg'), Buffer.from('坏图'))
  const good = writeBytes(join(root, '贴的图-3.png'), pngBytes(100, 100))
  const more = copyMaterials({ workspace: ws, paths: [big, bad, good] })
  assert.deepEqual(more.copied.map((one) => basename(one.to)), ['贴的图-1.png', '贴的图-2.jpg', '贴的图-3.png'])
  assert.deepEqual(more.skipped, [])
  for (const name of ['贴的图-1.png', '贴的图-2.jpg', '贴的图-3.png']) assert.ok(existsSync(join(ws, 'received', name)), name)
})

test('大坏图（改了后缀的、下载到一半的）也照拷：不看签名', () => {
  const root = scratch('sidemate-img-bigbad-')
  const folder = join(root, '材料')
  // 600 KB 随机字节，后缀是 .jpg：原来读文件头认出不是图就不收
  const junk = Buffer.alloc(600 * 1024)
  for (let i = 0; i < junk.length; i += 1) junk[i] = (i * 7 + 13) % 251
  writeBytes(join(folder, '坏图-大.jpg'), junk)
  writeBytes(join(folder, '要点.md'), Buffer.from('正文'))
  const task = prepareTask({ paths: [folder], prompt: '看看', root, now })
  assert.deepEqual(task.copied.map((one) => basename(one.to)).sort(), ['坏图-大.jpg', '要点.md'].sort())
  assert.deepEqual(task.skipped, [])
  assert.deepEqual(readFileSync(join(task.workspace, 'received', '坏图-大.jpg')), junk)
})

test('宽高在 256 KB 之后的真 JPEG：照常收下', () => {
  const root = scratch('sidemate-img-far-')
  const folder = join(root, '材料')
  writeBytes(join(folder, '长图.jpg'), jpegBytesFar(1080, 20000))
  writeBytes(join(folder, '要点.md'), Buffer.from('正文'))
  const task = prepareTask({ paths: [folder], prompt: '看看', root, now })
  assert.deepEqual(task.copied.map((one) => basename(one.to)).sort(), ['长图.jpg', '要点.md'].sort())
  assert.deepEqual(task.skipped, [])
})

test('拖进来的文件夹的子文件夹里的坏图、大图：一样整棵照拷进 received\\<子文件夹名>\\', () => {
  const root = scratch('sidemate-img-sub-')
  const folder = join(root, '材料')
  writeBytes(join(folder, '截图', '坏的.png'), Buffer.from('不是 PNG'))
  writeBytes(join(folder, '截图', '更早', '大的.png'), pngBytes(16000, 16000))
  const task = prepareTask({ paths: [folder], prompt: '看看', root, now })
  assert.deepEqual(task.skipped, [])
  assert.equal(readFileSync(join(task.workspace, 'received', '截图', '坏的.png'), 'utf8'), '不是 PNG')
  assert.ok(existsSync(join(task.workspace, 'received', '截图', '更早', '大的.png')))
})
