// 没收下的文件（超过大小、读不了的类型、没扩展名、拖进来的文件夹里的子文件夹）：
// 原来悄悄丢掉，用户和模型都不知道，模型还说「另一个没发过来」「共 15 份」。现在：
// - 对话里一行灰字说哪几份没收、为什么；
// - 给模型的话里带上同一句（桌伴提示），让它照实说；
// - 挂小签时就把收不下的标灰、写原因；气泡里那块灰着的也写原因；
// - 干活中插话带的文件一样。

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import test, { after } from 'node:test'
import { createRunner } from '../../app/task/run.mjs'
import { skippedLine } from '../../app/task/skipped.mjs'
import { dropFiles } from '../../app/task/drop.mjs'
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

const EXTS = ['.docx', '.xlsx', '.pdf', '.md', '.txt', '.png']

// 假壳：prepareTask / copyMaterials 照真的规矩回 skipped（哪几份被跳过、为什么）
function harness({ skipped = [], more = [], hold = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-skip-'))
  roots.push(root)
  const ws = join(root, 'ws')
  mkdirSync(join(ws, 'received'), { recursive: true })
  const seen = { runs: [], handles: [] }
  const skippedSet = new Set(skipped.map((one) => one.path))
  const moreSet = new Set(more.map((one) => one.path))
  const runner = createRunner({
    root: () => join(root, '桌伴'),
    model: () => ({ ok: true, apiKey: 'k', env: {}, patchTexts: [], model: { value: 'm', effort: null }, vendor: 'v' }),
    extensions: EXTS,
    log: () => {},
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
// 给模型的那句：桌伴提示 + 说清没收下的那几份要算上、照实说（list 就是对话里那行灰字）
const hint = (line) => `${t('deskHint')}${t('skippedHint', { list: line })}`

test('没收下的那几份：说一句是哪几份、为什么；拖进来的文件夹里的子文件夹说里面几份没带上；临时文件、系统文件不说', () => {
  const big = { path: 'C:\\edge\\大文件-200MB.pdf', reason: 'too-big' }
  const zip = { path: 'C:\\edge\\资料包.zip', reason: 'wrong-type' }
  const bare = { path: 'C:\\edge\\无扩展名', reason: 'wrong-type' }
  assert.equal(skippedLine([big, zip, bare]), '这几份没收下：大文件-200MB.pdf（超过 32 MB）、资料包.zip（这种文件读不了）、无扩展名（这种文件读不了）')
  assert.equal(skippedLine([{ path: 'C:\\a\\b.txt', reason: 'too-big', total: true }]), '这几份没收下：b.txt（加起来超过 128 MB）')
  assert.equal(skippedLine([{ path: 'C:\\a\\锁着.docx', reason: 'unreadable' }]), '这几份没收下：锁着.docx（打不开，可能正被别的程序占着）')
  const folder = [
    { path: 'C:\\部门资料\\2025归档', reason: 'subfolder', count: 2 },
    { path: 'C:\\部门资料\\desktop.ini', reason: 'wrong-type' },
    { path: 'C:\\部门资料\\~$周报.docx', reason: 'temp-file' },
    { path: 'C:\\部门资料\\.隐藏.txt', reason: 'wrong-type' },
  ]
  assert.equal(skippedLine(folder, { folder: true }), '子文件夹里的 2 份没带上')
  assert.equal(skippedLine([...folder, zip], { folder: true }), '这几份没收下：资料包.zip（这种文件读不了）；子文件夹里的 2 份没带上')
  // 空的子文件夹、什么都没跳过：不说
  assert.equal(skippedLine([{ path: 'C:\\a\\空', reason: 'subfolder', count: 0 }], { folder: true }), '')
  assert.equal(skippedLine([]), '')
  assert.equal(skippedLine(null), '')
})

test('拖进来就看得出收不下的：类型不认（没扩展名也算）、单份超过上限，记下原因；文件夹里的大文件也记', () => {
  const h = harness()
  const doc = h.write('周报.docx')
  const zip = h.write('资料包.zip')
  const bare = h.write('无扩展名')
  const big = h.write('大文件.pdf', 'x'.repeat(40))
  const got = dropFiles([doc, zip, bare, big], EXTS, 32)
  assert.deepEqual(got.files, [doc, zip, bare, big])
  assert.deepEqual(got.skip, { [zip]: 'type', [bare]: 'type', [big]: 'big' })
  // 没给认得的类型（老的调用方）：不猜类型
  assert.deepEqual(dropFiles([zip], [], 32).skip, {})
  const dir = join(h.root, '部门资料')
  mkdirSync(dir)
  writeFileSync(join(dir, '甲.md'), 'x')
  writeFileSync(join(dir, '乙.pdf'), 'x'.repeat(40))
  const inFolder = dropFiles([dir], EXTS, 32)
  assert.equal(inFolder.folder, dir)
  assert.deepEqual(inFolder.skip, { [join(dir, '乙.pdf')]: 'big' })
})

test('文件夹跟文件一起拖（12-09 测试 u2 P1-4）：文件夹不再悄悄丢掉，跟单拖一个文件夹一样收第一层认得的；收不下的（类型不认、子文件夹）输入框上方说一句', () => {
  const h = harness()
  const note = h.write('备注.txt')
  const dir = join(h.root, '旧报表')
  mkdirSync(join(dir, '更早'), { recursive: true })
  mkdirSync(join(dir, '空的'))
  writeFileSync(join(dir, '8月.xlsx'), 'x')
  writeFileSync(join(dir, '打包.zip'), 'x')
  writeFileSync(join(dir, 'desktop.ini'), 'x')
  writeFileSync(join(dir, '~$8月.xlsx'), 'x')
  writeFileSync(join(dir, '更早', '7月.xlsx'), 'x')
  writeFileSync(join(dir, '更早', '6月.xlsx'), 'x')
  const got = dropFiles([dir, note], EXTS, 32)
  assert.equal(got.folder, undefined, '不止一样东西：不是「在这个文件夹里干」')
  assert.deepEqual(got.files, [join(dir, '8月.xlsx'), note])
  // 收不下的记在 skip 里、不挂小签（系统文件、临时文件、空的子文件夹不说）
  assert.deepEqual(got.skip, { [join(dir, '打包.zip')]: 'type', [join(dir, '更早')]: 'subfolder:2' })
  h.runner.drop([dir, note])
  const v = h.runner.view()
  assert.deepEqual(v.tags.map((one) => one.name), ['8月.xlsx', '备注.txt'])
  assert.equal(v.banner.level, 'notice')
  assert.equal(v.banner.text, '这几份没收下：打包.zip（这种文件读不了）；子文件夹里的 2 份没带上')
  // 单拖一个文件夹也一样说；几个文件夹里一份都收不下的也说（原来什么都不说）
  const only = join(h.root, '压缩包')
  const other = join(h.root, '安装包')
  mkdirSync(only)
  mkdirSync(other)
  writeFileSync(join(only, '全部.zip'), 'x')
  writeFileSync(join(other, '装.rar'), 'x')
  const h2 = harness()
  h2.runner.drop([only])
  assert.equal(h2.runner.view().banner.text, '这几份没收下：全部.zip（这种文件读不了）')
  const h3 = harness()
  h3.runner.drop([only, other])
  assert.deepEqual(h3.runner.view().tags, [])
  assert.equal(h3.runner.view().banner.text, '这几份没收下：全部.zip（这种文件读不了）、装.rar（这种文件读不了）')
  // 发下一句：提示收起
  h.runner.act({ type: 'send', text: '汇总' })
  assert.equal(h.runner.view().banner, null)
})

test('小签：收不下的那几份挂上时就灰着，第二行写原因；收得下的照旧', () => {
  const h = harness()
  const doc = h.write('周报.docx')
  const zip = h.write('资料包.zip')
  h.runner.drop([doc, zip])
  const tags = h.runner.view().tags
  assert.equal(tags.length, 2)
  assert.equal(tags[0].off, false)
  assert.equal(tags[0].sub, '')
  assert.equal(tags[1].off, true)
  assert.equal(tags[1].sub, '这种文件读不了')
  // 页面照 off 灰掉
  const page = (name) => import('node:fs').then((fs) => fs.readFileSync(new URL(`../../app/task/${name}`, import.meta.url), 'utf8'))
  return Promise.all([page('tagrow.mjs'), page('task.css')]).then(([row, css]) => {
    assert.match(row, /tag\.off \? ' off' : ''/)
    assert.match(css, /\.tag\.off \{/)
  })
})

test('发出去以后：对话里一行灰字说哪几份没收；给模型的话前面带上同一句（桌伴提示）；气泡里那块灰着写原因', async () => {
  const h = harness({ skipped: [] })
  const doc = h.write('空文件.docx')
  const big = h.write('大文件-200MB.pdf')
  const h2 = harness({ skipped: [{ path: big, reason: 'too-big' }] })
  h2.runner.drop([doc, big])
  h2.runner.act({ type: 'send', text: '这两个文件分别有几页' })
  await until(() => h2.runner.view().phase === 'done')
  const line = '这几份没收下：大文件-200MB.pdf（超过 32 MB）'
  assert.deepEqual(notes(h2.runner.view()), [line])
  assert.equal(h2.seen.runs[0].prompt, `${hint(line)}\n这两个文件分别有几页`)
  // 给模型的话说清：没收下、不在任务文件夹里、要算上、不说没发过来、不去原来的位置拿
  assert.match(hint(line), /不在任务文件夹里/)
  assert.match(hint(line), /不要说用户没发过来/)
  assert.match(hint(line), /不要去原来的位置拿/)
  // 交给模型的文件里本来就没有它
  assert.deepEqual(h2.seen.runs[0].files.map((one) => one.name), ['空文件.docx'])
  const chips = h2.runner.view().blocks.find((one) => one.kind === 'user').files
  assert.equal(chips[1].missing, true)
  assert.equal(chips[1].note, '超过 32 MB，没收下')
  assert.equal(chips[0].note, '')
  // 什么都没跳过：不多说一句
  h.runner.drop([doc])
  h.runner.act({ type: 'send', text: '看看' })
  await until(() => h.runner.view().phase === 'done')
  assert.deepEqual(notes(h.runner.view()), [])
  assert.equal(h.seen.runs[0].prompt, '看看')
})

test('拖进来的是文件夹：子文件夹里的几份没带上，对话里说、也告诉模型', async () => {
  const h0 = harness()
  const dir = join(h0.root, '部门资料')
  mkdirSync(dir)
  writeFileSync(join(dir, '甲.md'), 'x')
  const h = harness({ skipped: [{ path: join(dir, '2025归档'), reason: 'subfolder', count: 2 }, { path: join(dir, 'desktop.ini'), reason: 'wrong-type' }] })
  h.runner.drop([dir])
  h.runner.act({ type: 'send', text: '把这个文件夹里的东西列个清单' })
  await until(() => h.runner.view().phase === 'done')
  assert.deepEqual(notes(h.runner.view()), ['子文件夹里的 2 份没带上'])
  assert.ok(h.seen.runs[0].prompt.startsWith(`${hint('子文件夹里的 2 份没带上')}\n`), h.seen.runs[0].prompt)
})

test('接着说时新挂上的、干活中插话带的：没收下的一样说、一样告诉模型（插话那句后面带上，不进气泡）', async () => {
  const h0 = harness()
  const zip = h0.write('资料包.zip')
  const exe = h0.write('安装程序.exe')
  const h = harness({ more: [{ path: zip, reason: 'wrong-type' }, { path: exe, reason: 'wrong-type' }], hold: true })
  h.runner.act({ type: 'send', text: '先聊两句' })
  await until(() => h.seen.runs.length === 1)
  // 干活中拖进来、跟插的那句一起发
  h.runner.drop([zip])
  h.runner.act({ type: 'steer', text: '看看这个里面有什么' })
  await until(() => h.seen.handles[0].steered.length === 1)
  const line = '这几份没收下：资料包.zip（这种文件读不了）'
  assert.equal(h.seen.handles[0].steered[0].text, `看看这个里面有什么\n${hint(line)}`)
  assert.ok(notes(h.runner.view()).includes(line))
  const steer = h.runner.view().blocks.find((one) => one.kind === 'steer')
  assert.equal(steer.text, '看看这个里面有什么')
  assert.equal(steer.files[0].note, '这种文件读不了，没收下')
  h.seen.handles[0].finish()
  await until(() => h.runner.view().phase === 'done')
  // 接着说时新挂上的
  h.runner.drop([exe])
  h.runner.act({ type: 'send', text: '再看看这个' })
  await until(() => h.seen.runs.length === 2)
  const line2 = '这几份没收下：安装程序.exe（这种文件读不了）'
  assert.equal(h.seen.runs[1].prompt, `${hint(line2)}\n再看看这个`)
  assert.ok(notes(h.runner.view()).includes(line2))
  h.seen.handles[1].finish()
})
