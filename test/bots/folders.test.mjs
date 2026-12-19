// 给伙伴一个文件夹（app/bots/folders.mjs，0.5.1 照 OpenBot 的 Folders on this computer）

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { FOLDERS_FILE, FOLDERS_MAX, addFolder, checkFolders, createFolderAsks, folderRows, readFolderOuts, readFolders, removeFolder, syncFoldersNote } from '../../app/bots/folders.mjs'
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

test('范围太大不给加：盘根、系统目录、整个用户目录', () => {
  const { root, bot } = lab()
  for (const one of ['C:\\', 'D:\\', 'C:\\Windows', 'C:\\Program Files', 'C:\\ProgramData', 'C:\\Users']) {
    assert.deepEqual(addFolder(bot, one, { root }), { ok: false, why: 'common.tooBroad' }, one)
  }
  assert.deepEqual(readFolders(bot), [])
})

test('收回：从清单里去掉；一个都不剩 FOLDERS.md 也删掉', () => {
  const { root, bot, ref } = lab()
  addFolder(bot, ref, { root })
  assert.deepEqual(removeFolder(bot, ref.toLowerCase()), [])
  assert.equal(existsSync(join(bot, FOLDERS_FILE)), false)
  assert.deepEqual(folderRows(bot), [])
})

test('撤销记进排除名单（.sidemate\\folders-out.json）：重新加回就去掉；收回不在清单里的不记', () => {
  const { root, bot, ref } = lab()
  const rec = join(ref, '录音稿')
  mkdirSync(rec)
  addFolder(bot, rec, { root })
  removeFolder(bot, rec.toLowerCase())
  // 收回了：记进排除名单——检索范围（默认的文档、桌面、下载）盖着它的，读、命令、找文件三道闸要拿它扣掉
  assert.deepEqual(readFolderOuts(bot).map((one) => one.path), [rec])
  assert.ok(existsSync(join(bot, '.sidemate', 'folders-out.json')))
  // 收回一个不在清单里的：名单不动
  removeFolder(bot, join(ref, '没给过'))
  assert.deepEqual(readFolderOuts(bot).map((one) => one.path), [rec])
  // 重新加回：从名单里去掉（不然范围盖着它，照样扣），空了文件也删掉
  addFolder(bot, rec, { root })
  assert.deepEqual(readFolderOuts(bot), [])
  assert.equal(existsSync(join(bot, '.sidemate', 'folders-out.json')), false)
  assert.deepEqual(readFolders(bot).map((one) => one.path), [rec], '加回来还在清单里')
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

test('文件夹被删了：只在状态变的时候记一行，连着读三遍也只记一行', () => {
  const { root, bot, ref } = lab()
  const added = addFolder(bot, ref, { root })
  assert.equal(added.ok, true, JSON.stringify(added))
  // 「在不在」用注入的 exists 模拟，不真删目录：全量并发跑时 Windows 上 rmSync 不报错、2 秒后目录却还在
  // （12-16 Codex P1-3、x18 后又复现，still:true），这条测的是「只在状态变的时候记一行」，不是 Windows 删目录
  let gone = true
  const exists = (path) => (path === ref ? !gone : existsSync(path))
  const lines = []
  const log = (event, data = {}) => lines.push({ event, ...data })
  // 连着读三遍：只记一行
  checkFolders(bot, { log, exists })
  checkFolders(bot, { log, exists })
  checkFolders(bot, { log, exists })
  assert.equal(lines.length, 1, JSON.stringify({ lines, added, listed: readFolders(bot), ref, root }))
  assert.equal(lines[0].event, 'folder-failed')
  assert.equal(lines[0].path, ref)
  assert.equal(lines[0].bot, 'desk')
  // 回来了又没了：再记一行
  gone = false
  checkFolders(bot, { log, exists })
  assert.equal(lines.length, 1, JSON.stringify(lines))
  gone = true
  checkFolders(bot, { log, exists })
  assert.equal(lines.length, 2, JSON.stringify(lines))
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
