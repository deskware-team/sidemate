// 没拷进来的文件。12-15 审：不做输入限制——什么类型、多大、坏图大图、子文件夹都照拷（app/workspace），
// 拖进来时也不再标灰、不在输入框上方说。还会跳过的只剩真拷不了的：被别的程序占着（unreadable）、
// 拖进来以后原件没了 / 快捷方式（not-found / link）、.env（env-file）；~$ 临时文件跳过但不说。
// 跳过的那几份：
// - 对话里不再出「这几份没收下」那行灰字（只记日志）；
// - 给模型的话里带上那一句（桌伴提示），由模型自己照实跟用户说；
// - 气泡里那块灰着、写原因；
// - 干活中插话带的文件一样。

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import test, { after } from 'node:test'
import { createRunner } from '../../app/task/run.mjs'
import { skippedLine, chipNote } from '../../app/task/skipped.mjs'
import { dropFiles, folderOf } from '../../app/task/drop.mjs'
import { t } from '../../app/copy/copy.mjs'

const roots = []
const delay = (ms) => new Promise((done) => setTimeout(done, ms))
after(() => {
  for (const dir of roots) { try { rmSync(dir, { recursive: true, force: true }) } catch { /* 删不掉留给系统 */ } }
})

async function until(predicate) {
  for (let i = 0; i < 300 && !predicate(); i += 1) await delay(5)
  assert.ok(predicate(), 'condition not reached')
}

// 假壳：prepareTask / copyMaterials 照真的规矩回 skipped（哪几份被跳过、为什么）
function harness({ skipped = [], more = [], hold = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-skip-'))
  roots.push(root)
  const ws = join(root, 'ws')
  mkdirSync(join(ws, 'received'), { recursive: true })
  const seen = { runs: [], handles: [], logs: [] }
  const skippedSet = new Set(skipped.map((one) => one.path))
  const moreSet = new Set(more.map((one) => one.path))
  const runner = createRunner({
    root: () => join(root, '桌伴'),
    model: () => ({ ok: true, apiKey: 'k', env: {}, patchTexts: [], model: { value: 'm', effort: null }, vendor: 'v' }),
    log: (event, data) => seen.logs.push({ event, ...data }),
    onPet: () => {},
    prepareTask: async ({ paths }) => ({
      kind: 'files', workspace: ws,
      copied: paths.filter((from) => !skippedSet.has(from)).map((from) => ({ from, to: join(ws, 'received', basename(from)) })),
      skipped, snapshot: [],
    }),
    copyMaterials: ({ paths }) => ({
      copied: paths.filter((from) => !moreSet.has(from)).map((from) => ({ from, to: join(ws, 'received', basename(from)) })),
      skipped: more.filter((one) => paths.includes(one.path)),
    }),
    clearWorkspace: () => {},
    runTask: (options) => {
      seen.runs.push(options)
      let finish = null
      const handle = {
        sessionId: 's1',
        steered: [],
        cancel() {},
        steer(text, files) { this.steered.push({ text, files }); return Promise.resolve({ ok: true, mode: 'steer' }) },
        done: new Promise((resolve) => { finish = resolve }),
        finish: () => finish({ type: 'end', taskId: options.taskId, at: 9, status: 'done' }),
      }
      seen.handles.push(handle)
      if (!hold) setTimeout(() => handle.finish(), 5)
      return handle
    },
  })
  const write = (name, text = 'x') => { const path = join(root, name); writeFileSync(path, text); return path }
  return { runner, seen, root, ws, write }
}

const notes = (view) => view.flow.filter((one) => one.kind === 'note').map((one) => one.text)
// 给模型的那句：桌伴提示 + 说清没拷进来的那几份要算上、照实说（list 是 skippedLine 那一句）
const hint = (line) => `${t('deskHint')}${t('skippedHint', { list: line })}`
const why = (key) => t(`St412.${key}`)

test('没拷进来的那几份：说一句是哪几份、为什么（被占着、原件没了、快捷方式、.env）；临时文件、文件夹里的系统文件和点开头的不说', () => {
  const locked = { path: 'C:\\a\\锁着.docx', reason: 'unreadable' }
  const gone = { path: 'C:\\a\\删了.pdf', reason: 'not-found' }
  const link = { path: 'C:\\a\\快捷方式.lnk', reason: 'link' }
  const env = { path: 'C:\\a\\.env', reason: 'env-file' }
  assert.equal(skippedLine([locked]), t('St412', { list: t('St412.item', { name: '锁着.docx', why: why('locked') }) }))
  assert.equal(skippedLine([locked]), '这几份没收下：锁着.docx（打不开，可能正被别的程序占着）')
  assert.equal(
    skippedLine([locked, gone, link, env]),
    `这几份没收下：锁着.docx（${why('locked')}）、删了.pdf（${why('gone')}）、快捷方式.lnk（${why('gone')}）、.env（${why('type')}）`,
  )
  assert.equal(skippedLine([{ path: 'C:\\a\\~$周报.docx', reason: 'temp-file' }]), '')
  // 拖进来的是文件夹：系统文件、点开头的不说
  const folder = [
    { path: 'C:\\部门资料\\desktop.ini', reason: 'unreadable' },
    { path: 'C:\\部门资料\\~$周报.docx', reason: 'temp-file' },
    { path: 'C:\\部门资料\\.env', reason: 'env-file' },
    { path: 'C:\\部门资料\\锁着.xlsx', reason: 'unreadable' },
  ]
  assert.equal(skippedLine(folder, { folder: true }), `这几份没收下：锁着.xlsx（${why('locked')}）`)
  assert.equal(skippedLine([]), '')
  assert.equal(skippedLine(null), '')
})

test('不再拦的（类型不认、太大、加起来太大、子文件夹、图太大、图打不开）：没有说法，老记录里的这几种也不说', () => {
  const old = [
    { path: 'C:\\edge\\大文件-200MB.pdf', reason: 'too-big' },
    { path: 'C:\\edge\\b.txt', reason: 'too-big', total: true },
    { path: 'C:\\edge\\资料包.zip', reason: 'wrong-type' },
    { path: 'C:\\部门资料\\2025归档', reason: 'subfolder', count: 2 },
    { path: 'C:\\a\\大图.png', reason: 'image-too-big' },
    { path: 'C:\\a\\坏图.jpg', reason: 'image-broken' },
  ]
  assert.equal(skippedLine(old), '')
  assert.equal(skippedLine(old, { folder: true }), '')
  for (const key of ['big', 'much', 'imageBig', 'imageBroken', 'folders']) assert.equal(chipNote(key), '', key)
  // 还在的几种照旧写「为什么，没收下」
  assert.equal(chipNote('locked'), t('St412.chip', { why: why('locked') }))
  assert.equal(chipNote('gone'), '找不到原文件，没收下')
})

test('拖进来什么都收：类型不认、没扩展名、很大的都在 files 里，skip 是空的；文件夹第一层的文件和子文件夹都收', () => {
  const h = harness()
  const doc = h.write('周报.docx')
  const zip = h.write('资料包.zip')
  const bare = h.write('无扩展名')
  const big = h.write('大文件.pdf', 'x'.repeat(40))
  const got = dropFiles([doc, zip, bare, big])
  assert.deepEqual(got.files, [doc, zip, bare, big])
  assert.deepEqual(got.skip, {})
  const dir = join(h.root, '部门资料')
  mkdirSync(join(dir, '2025归档'), { recursive: true })
  writeFileSync(join(dir, '甲.md'), 'x')
  writeFileSync(join(dir, '乙.pdf'), 'x'.repeat(40))
  writeFileSync(join(dir, '打包.zip'), 'x')
  writeFileSync(join(dir, '2025归档', '丙.docx'), 'x')
  const inFolder = dropFiles([dir])
  assert.equal(inFolder.folder, dir)
  assert.deepEqual(inFolder.files, [join(dir, '2025归档'), join(dir, '甲.md'), join(dir, '乙.pdf'), join(dir, '打包.zip')].sort((a, b) => a.localeCompare(b, 'zh')))
  assert.deepEqual(inFolder.skip, {})
  // folderOf(dir) 只收一个参数，回 { files }（不再有 left）
  assert.deepEqual(folderOf(dir), { files: inFolder.files })
  assert.equal(folderOf.length, 1)
  assert.equal(dropFiles.length, 1)
})

test('文件夹跟文件一起拖（12-09 测试 u2 P1-4）：文件夹整个收下（拷的时候整棵拷），输入框上方什么都不说', () => {
  const h = harness()
  const note = h.write('备注.txt')
  const dir = join(h.root, '旧报表')
  mkdirSync(join(dir, '更早'), { recursive: true })
  writeFileSync(join(dir, '8月.xlsx'), 'x')
  writeFileSync(join(dir, '打包.zip'), 'x')
  writeFileSync(join(dir, '更早', '7月.xlsx'), 'x')
  const got = dropFiles([dir, note])
  assert.equal(got.folder, undefined, '不止一样东西：不是「在这个文件夹里干」')
  assert.deepEqual(got.files, [dir, note])
  assert.deepEqual(got.skip, {})
  h.runner.drop([dir, note])
  const v = h.runner.view()
  assert.deepEqual(v.tags.map((one) => one.name), ['旧报表', '备注.txt'])
  assert.ok(v.tags.every((one) => one.off === false))
  assert.equal(v.banner, null)
  // 单拖一个文件夹、几个文件夹一起拖：里面是什么类型都不说
  const only = join(h.root, '压缩包')
  const other = join(h.root, '安装包')
  mkdirSync(only)
  mkdirSync(other)
  writeFileSync(join(only, '全部.zip'), 'x')
  writeFileSync(join(other, '装.rar'), 'x')
  const h2 = harness()
  h2.runner.drop([only])
  assert.equal(h2.runner.view().banner, null)
  const h3 = harness()
  h3.runner.drop([only, other])
  assert.deepEqual(h3.runner.view().tags.map((one) => one.name), ['压缩包', '安装包'])
  assert.equal(h3.runner.view().banner, null)
})

test('小签：什么类型挂上都不灰、第二行不写原因', () => {
  const h = harness()
  const doc = h.write('周报.docx')
  const zip = h.write('资料包.zip')
  const exe = h.write('安装程序.exe')
  h.runner.drop([doc, zip, exe])
  const tags = h.runner.view().tags
  assert.equal(tags.length, 3)
  for (const tag of tags) {
    assert.equal(tag.off, false, tag.name)
    assert.equal(tag.sub, '', tag.name)
  }
})

test('发出去以后：对话里不出灰字（只记日志）；给模型的话前面带上那一句（桌伴提示）；气泡里那块灰着写原因', async () => {
  const h = harness({ skipped: [] })
  const doc = h.write('空文件.docx')
  const locked = h.write('锁着.pdf')
  const h2 = harness({ skipped: [{ path: locked, reason: 'unreadable' }] })
  h2.runner.drop([doc, locked])
  h2.runner.act({ type: 'send', text: '这两个文件分别有几页' })
  await until(() => h2.runner.view().phase === 'done')
  const line = `这几份没收下：锁着.pdf（${why('locked')}）`
  assert.deepEqual(notes(h2.runner.view()), [])
  assert.ok(h2.seen.logs.some((one) => one.event === 'skipped' && one.count === 1), JSON.stringify(h2.seen.logs.map((one) => one.event)))
  assert.equal(h2.seen.runs[0].prompt, `${hint(line)}\n这两个文件分别有几页`)
  // 给模型的话说清：不在任务文件夹里、要算上、不说没发过来、不去原来的位置拿
  assert.match(hint(line), /不在任务文件夹里/)
  assert.match(hint(line), /不要说用户没发过来/)
  assert.match(hint(line), /不要去原来的位置拿/)
  // 交给模型的文件里本来就没有它
  assert.deepEqual(h2.seen.runs[0].files.map((one) => one.name), ['空文件.docx'])
  const chips = h2.runner.view().blocks.find((one) => one.kind === 'user').files
  assert.equal(chips[1].missing, true)
  assert.equal(chips[1].note, `${why('locked')}，没收下`)
  assert.equal(chips[0].note, '')
  // 什么都没跳过：不多说一句
  h.runner.drop([doc])
  h.runner.act({ type: 'send', text: '看看' })
  await until(() => h.runner.view().phase === 'done')
  assert.deepEqual(notes(h.runner.view()), [])
  assert.equal(h.seen.runs[0].prompt, '看看')
})

test('拖进来的是文件夹：子文件夹整棵拷、不再说「子文件夹里的几份没带上」；里面拷不了的只告诉模型（点开头的、系统文件不说）', async () => {
  const h0 = harness()
  const dir = join(h0.root, '部门资料')
  mkdirSync(join(dir, '2025归档'), { recursive: true })
  writeFileSync(join(dir, '甲.md'), 'x')
  writeFileSync(join(dir, '2025归档', '乙.md'), 'x')
  const h = harness({ skipped: [{ path: join(dir, '锁着.xlsx'), reason: 'unreadable' }, { path: join(dir, '.env'), reason: 'env-file' }, { path: join(dir, 'desktop.ini'), reason: 'unreadable' }] })
  h.runner.drop([dir])
  h.runner.act({ type: 'send', text: '把这个文件夹里的东西列个清单' })
  await until(() => h.runner.view().phase === 'done')
  assert.deepEqual(notes(h.runner.view()), [])
  const line = `这几份没收下：锁着.xlsx（${why('locked')}）`
  assert.ok(h.seen.runs[0].prompt.startsWith(`${hint(line)}\n`), h.seen.runs[0].prompt)
  assert.doesNotMatch(h.seen.runs[0].prompt, /子文件夹/)
})

test('接着说时新挂上的、干活中插话带的：拷不进来的一样告诉模型（插话那句后面带上，不进气泡），对话里不出灰字', async () => {
  const h0 = harness()
  // 被占着的（unreadable）下一句会自己再试一次，这里用拷完就算数的两种：原件没了、.env
  const gone = h0.write('周报.docx')
  const env = h0.write('.env')
  const h = harness({ more: [{ path: gone, reason: 'not-found' }, { path: env, reason: 'env-file' }], hold: true })
  h.runner.act({ type: 'send', text: '先聊两句' })
  await until(() => h.seen.runs.length === 1)
  // 干活中拖进来、跟插的那句一起发
  h.runner.drop([gone])
  h.runner.act({ type: 'steer', text: '看看这个里面有什么' })
  await until(() => h.seen.handles[0].steered.length === 1)
  const line = `这几份没收下：周报.docx（${why('gone')}）`
  assert.equal(h.seen.handles[0].steered[0].text, `看看这个里面有什么\n${hint(line)}`)
  assert.deepEqual(notes(h.runner.view()), [])
  const steer = h.runner.view().blocks.find((one) => one.kind === 'steer')
  assert.equal(steer.text, '看看这个里面有什么')
  assert.equal(steer.files[0].note, `${why('gone')}，没收下`)
  h.seen.handles[0].finish()
  await until(() => h.runner.view().phase === 'done')
  // 接着说时新挂上的
  h.runner.drop([env])
  h.runner.act({ type: 'send', text: '再看看这个' })
  await until(() => h.seen.runs.length === 2)
  const line2 = `这几份没收下：.env（${why('type')}）`
  assert.equal(h.seen.runs[1].prompt, `${hint(line2)}\n再看看这个`)
  assert.deepEqual(notes(h.runner.view()), [])
  h.seen.handles[1].finish()
})
