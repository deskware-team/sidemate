// 预览窗的材料清单：对话收下以后 received\ 被清掉（app/workspace 的 clearWorkspace），conversation.json 还留着。
// 那之后材料改指用户原来的文件；原文件也没了的标 missing（「文件已移动或删除」），放行名单里也没有它。

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test, { after } from 'node:test'
import { listChecked, listFolder, originalsOf, originalsOfAsync, reachable } from '../../app/preview/list.mjs'
import { allowedPath } from '../../app/preview/model.mjs'

const roots = []

function scratch(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  roots.push(dir)
  return dir
}

after(() => {
  for (const dir of roots) { try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* Windows 上刚写完还占着：删不掉就留给系统清 */ } }
})

// 写一份对话记录（.sidemate\conversation.json 的 resume.copied）
function record(ws, copied) {
  mkdirSync(join(ws, '.sidemate'), { recursive: true })
  writeFileSync(join(ws, '.sidemate', 'conversation.json'), JSON.stringify({ resume: { copied } }))
}

// 一个任务文件夹：根上一份成品，received 里没有（收下以后的样子）
function settled() {
  const root = scratch('sidemate-preview-')
  const ws = join(root, '20261202010101')
  mkdirSync(join(ws, 'received'), { recursive: true })
  writeFileSync(join(ws, '周报.docx'), '成品')
  return { root, ws }
}

test('received 里还有副本的：照 received 那份列，不重复，也不进放行名单', () => {
  const { root, ws } = settled()
  const from = join(root, '用户文件夹', '范本.docx')
  const to = join(ws, 'received', '范本.docx')
  writeFileSync(to, '副本')
  record(ws, [{ from, to }])
  const got = listFolder(ws)
  assert.deepEqual(got.done.map((one) => one.name), ['周报.docx'])
  assert.equal(got.material.length, 1)
  assert.equal(got.material[0].name, '范本.docx')
  assert.equal(got.material[0].path, to)
  assert.equal(got.material[0].kind, 'word')
  assert.equal(got.material[0].material, true)
  assert.equal(got.material[0].missing, false)
  assert.ok(got.material[0].mtime > 0)
  assert.deepEqual(originalsOf(ws), [])
})

test('副本被清了、原文件还在的：材料指回原文件，放行名单里有它', () => {
  const { root, ws } = settled()
  const from = join(root, '用户文件夹', '范本.docx')
  mkdirSync(join(root, '用户文件夹'), { recursive: true })
  writeFileSync(from, '原件')
  record(ws, [{ from, to: join(ws, 'received', '范本.docx') }])
  const got = listFolder(ws)
  assert.deepEqual(got.material, [{ name: '范本.docx', path: from, kind: 'word', material: true, original: true, missing: false, mtime: 0, size: 0 }])
  assert.deepEqual(originalsOf(ws), [from])
})

test('异步那一套（预览窗用）跟同步的结果一样：清单、名单；文件带着大小（左栏刷新时看改没改）', async () => {
  const { root, ws } = settled()
  const from = join(root, '用户文件夹', '范本.docx')
  mkdirSync(join(root, '用户文件夹'), { recursive: true })
  writeFileSync(from, '原件')
  writeFileSync(join(ws, '周报.docx'), '周报内容')
  record(ws, [{ from, to: join(ws, 'received', '范本.docx') }])
  const sync = listFolder(ws)
  const checked = await listChecked(ws)
  assert.deepEqual(checked, sync)
  assert.deepEqual(await originalsOfAsync(ws), originalsOf(ws))
  assert.equal(checked.done.find((one) => one.name === '周报.docx').size, Buffer.byteLength('周报内容'))
  assert.deepEqual(await originalsOfAsync(''), [])
  // 预览窗那边不做同步的文件系统调用：listChecked、originalsOfAsync 只用 node:fs/promises
  const src = readFileSync(fileURLToPath(new URL('../../app/preview/list.mjs', import.meta.url)), 'utf8').replace(/\r\n/g, '\n')
  const body = (head) => {
    const start = src.indexOf(head)
    assert.ok(start >= 0, head)
    return src.slice(start, src.indexOf('\n}\n', start))
  }
  for (const head of ['async function filesInAsync', 'async function movedOfAsync', 'export async function originalsOfAsync', 'export async function listChecked']) {
    assert.equal(/Sync\(|filesIn\(|movedOf\(/.test(body(head)), false, head)
  }
})

test('原文件也没了的：任务窗那边（listFolder）不去碰原文件；预览窗（listChecked）异步查出来标 missing', async () => {
  const { root, ws } = settled()
  const from = join(root, '用户文件夹', '旧材料.pdf')
  record(ws, [{ from, to: join(ws, 'received', '旧材料.pdf') }])
  assert.deepEqual(listFolder(ws).material.map((one) => [one.name, one.missing]), [['旧材料.pdf', false]])
  const got = await listChecked(ws)
  assert.deepEqual(got.material.map((one) => ({ name: one.name, path: one.path, kind: one.kind, material: one.material, missing: one.missing })), [
    { name: '旧材料.pdf', path: from, kind: 'pdf', material: true, missing: true },
  ])
  // 名单里照样有它（读之前 reachable 会挡），不在的文件放行了也读不到东西
  assert.deepEqual(originalsOf(ws), [from])
})

test('记录是伪造的：原文件不是材料类型（.exe、id_rsa）、副本不在这个任务的 received 里，都不认：不列、不放行', () => {
  const { root, ws } = settled()
  const elsewhere = join(root, '别的任务', 'received')
  mkdirSync(elsewhere, { recursive: true })
  record(ws, [
    { from: 'C:\\Windows\\System32\\cmd.exe', to: join(ws, 'received', 'cmd.exe') },
    { from: join(root, '.ssh', 'id_rsa'), to: join(ws, 'received', 'id_rsa') },
    { from: join(root, '用户文件夹', '合同.pdf'), to: join(elsewhere, '合同.pdf') },
    { from: join(root, '用户文件夹', '合同2.pdf'), to: join(ws, 'received', '..', '合同2.pdf') },
  ])
  assert.deepEqual(listFolder(ws).material, [])
  assert.deepEqual(originalsOf(ws), [])
  assert.equal(allowedPath(ws, 'C:\\Windows\\System32\\cmd.exe', originalsOf(ws)), false)
})

test('reachable：在的回 true，不在的回 false', async () => {
  const { ws } = settled()
  assert.equal(await reachable(join(ws, '周报.docx')), true)
  assert.equal(await reachable(join(ws, '没有这个.docx')), false)
})

test('记录不在 / 坏了 / 形状不对的：当没有，不抛错', () => {
  const { ws } = settled()
  assert.deepEqual(listFolder(ws).material, [])
  assert.deepEqual(originalsOf(ws), [])
  mkdirSync(join(ws, '.sidemate'), { recursive: true })
  writeFileSync(join(ws, '.sidemate', 'conversation.json'), '不是 JSON')
  assert.deepEqual(listFolder(ws).material, [])
  writeFileSync(join(ws, '.sidemate', 'conversation.json'), JSON.stringify({ resume: { copied: '形状不对' } }))
  assert.deepEqual(listFolder(ws).material, [])
  writeFileSync(join(ws, '.sidemate', 'conversation.json'), JSON.stringify({ resume: { copied: [{ from: 'C:/x.pdf' }, { to: 'C:/y.pdf' }, null] } }))
  assert.deepEqual(listFolder(ws).material, [])
})

test('同一个原文件记了两遍：只列一行（名单里也只有一条）', () => {
  const { root, ws } = settled()
  const from = join(root, '用户文件夹', '范本.docx')
  mkdirSync(join(root, '用户文件夹'), { recursive: true })
  writeFileSync(from, '原件')
  record(ws, [
    { from, to: join(ws, 'received', '范本.docx') },
    { from: from.toUpperCase(), to: join(ws, 'received', '范本-2.docx') },
  ])
  assert.equal(listFolder(ws).material.length, 1)
  assert.deepEqual(originalsOf(ws), [from])
})

test('放行名单就是记录里的原文件（在不在读之前再查）；同目录别的文件不放行', () => {
  const { root, ws } = settled()
  const from = join(root, '用户文件夹', '范本.docx')
  const gone = join(root, '用户文件夹', '旧材料.pdf')
  mkdirSync(join(root, '用户文件夹'), { recursive: true })
  writeFileSync(from, '原件')
  record(ws, [
    { from, to: join(ws, 'received', '范本.docx') },
    { from: gone, to: join(ws, 'received', '旧材料.pdf') },
  ])
  const extra = originalsOf(ws)
  assert.equal(allowedPath(ws, from, extra), true)
  assert.equal(allowedPath(ws, gone, extra), true)
  assert.equal(allowedPath(ws, join(root, '用户文件夹', '别的.docx'), extra), false)
})

test('空文件夹参数：两组都空，名单也空', () => {
  assert.deepEqual(listFolder(''), { done: [], material: [] })
  assert.deepEqual(originalsOf(''), [])
  assert.deepEqual(originalsOf(null), [])
})

// 20261202-014 补的验收：一个任务文件夹、两条 copied（一条 to 删了、from 还在；一条 to 和 from 都删了），
// 清单、放行名单、坏掉的记录一串看下来
test('两条 copied 一份还在一份全没了：清单列两份、后一份 missing；放行只认记录里的 from；记录坏掉不拦着成品', async () => {
  const { root, ws } = settled()
  const home = join(root, '用户文件夹')
  const from = join(home, '范本.docx')
  const gone = join(home, '旧材料.pdf')
  mkdirSync(home, { recursive: true })
  writeFileSync(from, '原件')
  record(ws, [
    { from, to: join(ws, 'received', '范本.docx') },
    { from: gone, to: join(ws, 'received', '旧材料.pdf') },
  ])

  // 清单：两份材料都列出来，后一份（to 和 from 都删了的）标 missing，成品不受影响
  const got = await listChecked(ws)
  assert.deepEqual(got.material.map((one) => ({ name: one.name, path: one.path, missing: one.missing })), [
    { name: '范本.docx', path: from, missing: false },
    { name: '旧材料.pdf', path: gone, missing: true },
  ])
  assert.deepEqual(got.done.map((one) => one.name), ['周报.docx'])

  // 放行：记录里还在的那条 from 放行；同目录里别的文件、..\ 穿越的、没了的 from 都不放行
  const extra = originalsOf(ws)
  assert.equal(allowedPath(ws, from, extra), true)
  const other = join(home, '别的.docx')
  writeFileSync(other, '同目录里别的文件')
  assert.equal(allowedPath(ws, other, extra), false)
  assert.equal(allowedPath(ws, `${from}\\..\\别的.docx`, extra), false)
  assert.equal(allowedPath(ws, `${ws}\\received\\..\\范本.docx`, extra), false)

  // conversation.json 坏掉：listFolder 不抛错，成品那一组还列着那一条，材料当没有
  writeFileSync(join(ws, '.sidemate', 'conversation.json'), '不是 JSON')
  const broke = listFolder(ws)
  assert.deepEqual(broke.done.map((one) => one.name), ['周报.docx'])
  assert.deepEqual(broke.material, [])
  assert.deepEqual(originalsOf(ws), [])
})
