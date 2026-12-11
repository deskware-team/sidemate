// bot 的文件夹（0.5 起）：在里面干活、不清、它自己的那几样不算产出
import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { clearWorkspace, isDeskWorkspace, prepareBot, snapshotWorkspace } from '../../app/workspace/index.mjs'
import { outputCards, rootFiles } from '../../app/task/outputs.mjs'
import { ensureBotsHome } from '../../app/bots/index.mjs'

function scratch() {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-botws-'))
  ensureBotsHome(root)
  return root
}

test('prepareBot：在 bot 的「资料」里干，拖进来的拷进「资料」里的 received；规矩、记忆在上一层，不进快照', () => {
  const root = scratch()
  try {
    const src = join(root, '原件.md')
    writeFileSync(src, 'x')
    const got = prepareBot({ root, botId: 'desk', paths: [src] })
    const desk = join(root, 'bots', 'desk')
    const work = join(desk, 'files')
    assert.equal(got.workspace, work)
    assert.ok(existsSync(join(work, 'received', '原件.md')))
    assert.ok(!existsSync(join(desk, 'received')), 'bot 文件夹根上不再有 received')
    assert.deepEqual(got.snapshot, [], '「资料」里还没有成品')
    assert.ok(isDeskWorkspace(work, root))
    assert.ok(isDeskWorkspace(desk, root), '老记录里记的 bot 文件夹也认')
    assert.equal(isDeskWorkspace(join(desk, 'memory'), root), false)
    assert.equal(isDeskWorkspace(join(work, 'received'), root), false, 'files 里面再往下一层不算')
    assert.throws(() => prepareBot({ root, botId: '../tasks', paths: [] }))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('clearWorkspace 碰到 bot 的文件夹、它的「资料」什么都不删', () => {
  const root = scratch()
  try {
    const desk = join(root, 'bots', 'desk')
    const work = join(desk, 'files')
    mkdirSync(join(work, 'received'), { recursive: true })
    mkdirSync(join(work, '.sidemate', 'versions'), { recursive: true })
    writeFileSync(join(work, 'received', 'a.md'), 'a')
    writeFileSync(join(work, '.sidemate', 'versions', 'v.md'), 'v')
    writeFileSync(join(desk, 'memory', '2026-12-07.md'), '- 写了通知')
    clearWorkspace(desk, root)
    clearWorkspace(work, root)
    assert.ok(existsSync(join(work, 'received', 'a.md')))
    assert.ok(existsSync(join(work, '.sidemate', 'versions', 'v.md')))
    assert.ok(existsSync(join(desk, 'memory', '2026-12-07.md')))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('bot 记一笔记忆、写每天的记录：不出成品卡；真的成品照常出', () => {
  const root = scratch()
  try {
    const desk = join(root, 'bots', 'desk')
    const before = rootFiles(desk)
    assert.equal(before.size, 0, '根上的 AGENTS.md、IDENTITY.md、MEMORY.md 不算')
    writeFileSync(join(desk, '通知.docx'), 'doc')
    const cards = outputCards({
      workspace: desk,
      artifacts: [
        { path: join(desk, 'MEMORY.md') },
        { path: join(desk, 'memory', '2026-12-07.md') },
        { path: join(desk, '通知.docx'), name: '通知.docx' },
      ],
    })
    assert.deepEqual(cards.map((one) => one.name), ['通知.docx'])
    assert.deepEqual(snapshotWorkspace(desk), ['通知.docx'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
