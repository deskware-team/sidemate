// 给伙伴一个文件夹（app/bots/folders.mjs，0.5.1 照 OpenBot 的 Folders on this computer）

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { FOLDERS_FILE, FOLDERS_MAX, addFolder, createFolderAsks, folderRows, readFolders, removeFolder, syncFoldersNote } from '../../app/bots/folders.mjs'
import { sideView } from '../../app/task/side-view.mjs'
import { t } from '../../app/copy/copy.mjs'

const roots = []
after(() => { for (const dir of roots) rmSync(dir, { recursive: true, force: true }) })
function lab() {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-folders-'))
  roots.push(root)
  const bot = join(root, 'bots', 'desk')
  mkdirSync(join(bot, 'files'), { recursive: true })
  const ref = join(root, '..', `${root.split(/[\\/]/).pop()}-材料`)
  mkdirSync(ref, { recursive: true })
  roots.push(ref)
  return { root, bot, ref }
}

test('加一个：记进 .sidemate\\folders.json，伙伴文件夹根上写 FOLDERS.md（路径和只读的规矩都在）', () => {
  const { root, bot, ref } = lab()
  const got = addFolder(bot, ref, { root })
  assert.equal(got.ok, true)
  assert.deepEqual(readFolders(bot).map((one) => one.path), [ref])
  const note = readFileSync(join(bot, FOLDERS_FILE), 'utf8')
  assert.match(note, new RegExp(`^# ${t('folders.noteTitle')}`))
  assert.ok(note.includes(`- ${ref}`))
  assert.ok(note.includes('ask_folder'), '规矩里要说别的文件夹调 ask_folder 请用户选')
  assert.ok(existsSync(join(bot, '.sidemate', 'folders.json')))
  // 同一个再加：不重复
  addFolder(bot, ref.toUpperCase(), { root })
  assert.equal(readFolders(bot).length, 1)
})

test('不给加的：不是文件夹、伙伴自己的文件夹（含 files\\）、桌伴的数据根、超过上限', () => {
  const { root, bot, ref } = lab()
  const file = join(ref, 'a.txt')
  writeFileSync(file, 'x')
  assert.deepEqual(addFolder(bot, file, { root }), { ok: false, why: 'folders.notFolder' })
  assert.deepEqual(addFolder(bot, join(ref, '没有'), { root }), { ok: false, why: 'folders.notFolder' })
  assert.deepEqual(addFolder(bot, 'relative\\dir', { root }), { ok: false, why: 'folders.notFolder' })
  assert.deepEqual(addFolder(bot, join(bot, 'files'), { root }), { ok: false, why: 'folders.ownFolder' })
  assert.deepEqual(addFolder(bot, root, { root }), { ok: false, why: 'folders.ownFolder' })
  for (let i = 0; i < FOLDERS_MAX; i++) {
    const dir = join(ref, `d${i}`)
    mkdirSync(dir)
    assert.equal(addFolder(bot, dir, { root }).ok, true)
  }
  mkdirSync(join(ref, 'one-more'))
  assert.deepEqual(addFolder(bot, join(ref, 'one-more'), { root }), { ok: false, why: 'folders.tooMany' })
  for (const key of ['folders.notFolder', 'folders.ownFolder', 'folders.tooMany']) assert.ok(t(key) && t(key) !== key, key)
})

test('收回：从清单里去掉；一个都不剩 FOLDERS.md 也删掉', () => {
  const { root, bot, ref } = lab()
  addFolder(bot, ref, { root })
  assert.deepEqual(removeFolder(bot, ref.toLowerCase()), [])
  assert.equal(existsSync(join(bot, FOLDERS_FILE)), false)
  assert.deepEqual(folderRows(bot), [])
})

test('起来时对一遍：FOLDERS.md 被删了照 folders.json 写回；清单空了留下的 FOLDERS.md 删掉', () => {
  const { root, bot, ref } = lab()
  addFolder(bot, ref, { root })
  rmSync(join(bot, FOLDERS_FILE))
  syncFoldersNote(bot)
  assert.ok(readFileSync(join(bot, FOLDERS_FILE), 'utf8').includes(ref))
  writeFileSync(join(bot, '.sidemate', 'folders.json'), '[]')
  syncFoldersNote(bot)
  assert.equal(existsSync(join(bot, FOLDERS_FILE)), false)
})

test('ask_folder：马上回话（弹框是另一件事），一个伙伴同时只开一个框；没给 why 回错', async () => {
  const picks = []
  let release = () => {}
  const asks = createFolderAsks({ pick: (botId, args) => new Promise((resolve) => { picks.push({ botId, ...args }); release = resolve }) })
  assert.equal(asks.tools()[0].name, 'ask_folder')
  assert.deepEqual(asks.tools()[0].inputSchema.required, ['why'])
  assert.equal(asks.call('desk', 'ask_folder', {}).isError, true)
  const first = asks.call('desk', 'ask_folder', { why: '照去年的元旦通知写', hint: 'D:\\材料\\2026' })
  assert.equal(first.isError, undefined)
  assert.equal(first.text, t('folders.toolDone'))
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(picks, [{ botId: 'desk', why: '照去年的元旦通知写', hint: 'D:\\材料\\2026' }])
  assert.equal(asks.call('desk', 'ask_folder', { why: '再来' }).isError, true, '框还开着')
  assert.equal(asks.call('news', 'ask_folder', { why: '别的伙伴可以' }).isError, undefined)
  release()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(asks.call('desk', 'ask_folder', { why: '关掉以后能再开' }).isError, undefined)
  // hint 只认完整路径
  asks.call('x', 'ask_folder', { why: 'a', hint: '材料' })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(picks.at(-1).hint, '')
})

test('侧栏视图：资料页顶上那一块的字和文件夹行', () => {
  const view = sideView({ open: true, tab: 'files', folders: [{ path: 'D:\\材料\\2026', name: '2026' }, { bad: 1 }] })
  assert.deepEqual(view.folders, [{ path: 'D:\\材料\\2026', name: '2026' }])
  for (const key of ['folders', 'addFolder', 'removeFolder']) assert.ok(view.labels[key] && !view.labels[key].startsWith('side.'), key)
  assert.equal(view.labels.foldersHint, undefined, '只读那句小字去掉了')
  assert.deepEqual(sideView({ open: true, tab: 'files' }).folders, [])
})
