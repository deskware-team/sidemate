// 预览窗的路径按真实路径再核一遍（app/preview/real.mjs）：
// received 是指到别处的目录链接（mklink /J）、md 图片的子文件夹是指到别处的链接、文件本身是指到别处的链接时，
// 字面上在任务文件夹里也不放行；对话记录里那几份用户原文件（名单）照原来的精确匹配。
// 主进程的那几个口子都先核消息是不是预览窗自己发的（源码断言，shell.mjs 引 electron，node 里起不来）。

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { allowedReal, listViewable, mdImageReal } from '../../app/preview/real.mjs'

const SHELL = readFileSync(fileURLToPath(new URL('../../app/preview/shell.mjs', import.meta.url)), 'utf8')
const REAL = readFileSync(fileURLToPath(new URL('../../app/preview/real.mjs', import.meta.url)), 'utf8')

const roots = []
test.after(() => {
  for (const dir of roots) { try { rmSync(dir, { recursive: true, force: true }) } catch { /* Windows 上删不掉就留给系统清 */ } }
})

// 一个任务文件夹：根上一份、received 是指到别处的目录链接、images 是真的子文件夹、charts 是指到别处的目录链接
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-pv-real-'))
  roots.push(root)
  const task = join(root, '任务')
  const elsewhere = join(root, '别处')
  mkdirSync(join(task, 'images'), { recursive: true })
  mkdirSync(join(task, '.sidemate'), { recursive: true })
  mkdirSync(elsewhere, { recursive: true })
  writeFileSync(join(task, '报告.md'), '# 报告')
  writeFileSync(join(task, 'images', '图1.png'), 'png')
  writeFileSync(join(task, '.sidemate', '图.png'), 'png')
  writeFileSync(join(elsewhere, '秘密.txt'), 'secret')
  writeFileSync(join(elsewhere, '秘密.png'), 'png')
  writeFileSync(join(root, '原文件.docx'), 'docx')
  // 目录链接：Windows 上不用管理员也建得了
  symlinkSync(elsewhere, join(task, 'received'), 'junction')
  symlinkSync(elsewhere, join(task, 'charts'), 'junction')
  return { root, task, elsewhere }
}

test('任务文件夹根上的文件照常放行；received 是指到别处的目录链接时，里面的一律不放行', async () => {
  const { task } = setup()
  assert.equal(await allowedReal(task, join(task, '报告.md')), true)
  assert.equal(await allowedReal(task, join(task, 'received', '秘密.txt')), false)
  assert.equal(await allowedReal(task, join(task, 'received', '秘密.png')), false)
  // 不在了的文件：真实路径拿不到，不放行
  assert.equal(await allowedReal(task, join(task, '没有这份.md')), false)
  // 字面上就不在放行范围里的：照旧不放行
  assert.equal(await allowedReal(task, join(task, 'images', '图1.png')), false)
})

test('对话记录里的用户原文件：本来就在任务文件夹外面，照原来的精确匹配（不按真实路径核，在不在另外查）', async () => {
  const { root, task } = setup()
  const original = join(root, '原文件.docx')
  assert.equal(await allowedReal(task, original, [original]), true)
  assert.equal(await allowedReal(task, original.toUpperCase(), [original]), true)
  // 名单里没有：不放行
  assert.equal(await allowedReal(task, original, []), false)
  // 掉线的网络盘上的原文件：精确匹配就算，不去碰盘（在不在由 shell.mjs 的 gone 异步查）
  assert.equal(await allowedReal(task, '\\\\掉线的服务器\\共享\\范本.docx', ['\\\\掉线的服务器\\共享\\范本.docx']), true)
})

test('文件本身是指到别处的链接：不放行（建文件链接要权限，建不了就跳过）', async (ctx) => {
  const { task, elsewhere } = setup()
  try {
    symlinkSync(join(elsewhere, '秘密.txt'), join(task, '链接.txt'), 'file')
  } catch {
    ctx.skip('这台机器上建不了文件链接（要管理员或开发者模式）')
    return
  }
  assert.equal(await allowedReal(task, join(task, '链接.txt')), false)
})

test('md 里的图片：子文件夹里的真图放行（给真实路径），子文件夹是指到别处的链接、.sidemate 里的不放行', async () => {
  const { task } = setup()
  const hit = await mdImageReal(task, join(task, 'images', '图1.png'))
  assert.ok(hit.endsWith(join('images', '图1.png')), hit)
  assert.equal(await mdImageReal(task, join(task, 'charts', '秘密.png')), '')
  assert.equal(await mdImageReal(task, join(task, 'received', '秘密.png')), '')
  assert.equal(await mdImageReal(task, join(task, '.sidemate', '图.png')), '')
  assert.equal(await mdImageReal(task, join(task, 'images', '没有.png')), '')
  assert.equal(await mdImageReal(task, join(task, '报告.md')), '')
})

test('真实路径用异步的 realpath（同步的碰上掉线的网络盘会卡住主进程）', () => {
  assert.match(REAL, /import \{ realpath \} from 'node:fs\/promises'/)
  assert.equal(/realpathSync|existsSync|statSync/.test(REAL), false)
  assert.equal(/realpathSync/.test(SHELL), false)
  // shell.mjs 的 allowed 走这一套
  assert.match(SHELL, /async function allowed\(path\) \{\s*return allowedReal\(current\.taskFolder, path, await originalsOfAsync\(current\.taskFolder\)\)/)
  // 用到 allowed 的地方都等它
  for (const fn of ['morePages', 'showFile', 'openWithSystem', 'revealWithSystem', 'saveAs', 'moreSheet']) {
    const body = SHELL.slice(SHELL.indexOf(`function ${fn}(`))
    assert.match(body.slice(0, 260), /if \(!\(await allowed\(path\)\)/, fn)
  }
  // 主进程这边一个同步的文件系统调用都没有（左栏开着时隔几秒就刷一次）
  assert.equal(/\b\w+Sync\(/.test(SHELL.replace(/appendFileSync\(dataPaths\(\)\.taskLog/, '')), false)
  // 左栏不列看不了的（真实路径在外面的）：shell 用 real.mjs 的 listViewable
  assert.match(SHELL, /function listFiles\(\) \{\s*return listViewable\(current\.taskFolder\)/)
  assert.match(REAL, /allowedReal\(folder, one\.path, extra\)/)
})

test('左栏清单（listViewable）：received 链接到别处的不列；指回的原文件不在了照样列、标 missing', async () => {
  const { root, task } = setup()
  writeFileSync(join(task, '报告.docx'), 'docx')
  // 对话记录：一份材料副本清掉了、原文件也不在了（原文件是 .pdf，副本记在本任务的 received 里）
  const gone = join(root, '不在了', '扫描件.pdf')
  writeFileSync(join(task, '.sidemate', 'conversation.json'), JSON.stringify({ resume: { copied: [{ from: gone, to: join(task, 'received', '扫描件.pdf') }] } }))
  const groups = await listViewable(task)
  assert.deepEqual(groups.done.map((one) => one.name).sort(), ['报告.docx', '报告.md'])
  // received 是指到别处的目录链接：里面的秘密.txt、秘密.png 不列；指回的原文件列着、标了 missing
  assert.deepEqual(groups.material.map((one) => [one.name, one.missing]), [['扫描件.pdf', true]])
})

test('按文件夹打开预览窗：从左栏那份清单挑（异步），挑不到可看的就跟没东西一样，记一笔不开窗', () => {
  const open = SHELL.slice(SHELL.indexOf('export async function openPreviewFolder('))
  assert.match(open, /pick = pickViewable\(await listViewable\(target\)\)/)
  assert.match(open, /if \(!pick\) \{\s*log\('preview-empty', \{ folder: target \}\)\s*return/)
  assert.match(open, /openPreview\(pick\.path, target\)/)
  // 不再用同步的 listFolder（注释里提一句不算）
  assert.equal(/listFolder\(|import[^\n]*listFolder/.test(SHELL), false)
})

test('主进程的口子只认预览窗自己发来的消息', () => {
  for (const channel of ['list', 'show', 'pages', 'sheet', 'open', 'reveal', 'save-as', 'image']) {
    assert.match(SHELL, new RegExp(`ipcMain\\.handle\\('preview:${channel}', \\(event[^)]*\\) => \\(mine\\(event\\) \\?`), channel)
  }
  assert.match(SHELL, /ipcMain\.on\('preview:link', \(event, url\) => \{ if \(mine\(event\)\)/)
  // 关闭：单开的窗关窗；嵌在任务窗侧栏那个位置的那一份（12-08 定稿 ⑪）叫任务窗收掉
  assert.match(SHELL, /ipcMain\.on\('preview:close', \(event\) => \{ if \(fromWin\(event\)\) win\.close\(\); else if \(fromView\(event\)\) viewClose\?\.\(\) \}\)/)
  // 嵌在任务窗侧栏里的那一份（0.5）也只认它自己：发送方是那块视图的页面
  assert.match(SHELL, /const fromView = \(event\) => Boolean\(view\) && !view\.webContents\.isDestroyed\(\) && event\?\.sender === view\.webContents/)
  assert.match(SHELL, /const fromWin = \(event\) => Boolean\(win\) && !win\.isDestroyed\(\) && event\?\.sender === win\.webContents/)
  // 没有漏网的：每个 preview: 通道都带 mine
  const channels = [...SHELL.matchAll(/ipcMain\.(?:handle|on)\('preview:[^']+',[^\n]*/g)].map((m) => m[0])
  assert.equal(channels.length, 12)
  for (const one of channels) assert.match(one, /mine\(event\)|fromWin\(event\)|fromView\(event\)/, one)
})

// bot 文件夹（bots\<编号>\）根上它自己的规矩、名片、记忆：锁给 bot 的，左栏不列、点名要看也不给；
// 0.4 的任务文件夹里同名的照旧（那是用户的成品）
test('bot 自己的 AGENTS.md、IDENTITY.md、MEMORY.md、BOOTSTRAP.md：预览窗不列、不给看', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-pv-own-'))
  roots.push(root)
  const bot = join(root, 'bots', 'desk')
  mkdirSync(join(bot, 'received'), { recursive: true })
  for (const name of ['AGENTS.md', 'IDENTITY.md', 'MEMORY.md', 'BOOTSTRAP.md', '周报.docx']) writeFileSync(join(bot, name), 'x')
  writeFileSync(join(bot, 'received', '材料.docx'), 'x')
  const groups = await listViewable(bot)
  assert.deepEqual(groups.done.map((one) => one.name), ['周报.docx'], '只列成品')
  assert.deepEqual(groups.material.map((one) => one.name), ['材料.docx'])
  for (const name of ['AGENTS.md', 'IDENTITY.md', 'MEMORY.md', 'BOOTSTRAP.md']) assert.equal(await allowedReal(bot, join(bot, name)), false, name)
  assert.equal(await allowedReal(bot, join(bot, '周报.docx')), true)
  // 0.4 的任务文件夹：同名的是用户的成品，照旧列、照旧给看
  const task = join(root, 'tasks', '周报')
  mkdirSync(task, { recursive: true })
  writeFileSync(join(task, 'MEMORY.md'), 'x')
  assert.deepEqual((await listViewable(task)).done.map((one) => one.name), ['MEMORY.md'])
  assert.equal(await allowedReal(task, join(task, 'MEMORY.md')), true)
})
