// 产出卡：模型交稿（present）的、这条对话里新写出来还没交过的写「文件生成」，交过以后又改了的写「文件变动」，
// 停下时已经写出来的写「没做完」。能直接跑的文件（安装包、脚本）不出卡。
// 产出卡上有「预览」「另存为」，右键菜单里有「在文件夹里显示」。没有「桌伴输出」那一层了。

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { createRunner } from '../../app/task/run.mjs'
import { createHistory } from '../../app/task/history.mjs'
import { restoreState } from '../../app/task/history-open.mjs'
import { reduceTask, toTaskView } from '../../app/task/state.mjs'
import { t } from '../../app/copy/copy.mjs'

const roots = []
const delay = (ms) => new Promise((done) => setTimeout(done, ms))

after(() => {
  for (const dir of roots) { try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* Windows 上进程刚收掉还占着文件：删不掉就留给系统清 */ } }
})

async function until(predicate) {
  for (let i = 0; i < 300 && !predicate(); i += 1) await delay(5)
  assert.ok(predicate(), 'condition not reached')
}

// 假壳：这一轮的事件由测试自己发
function harness() {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-cards-'))
  roots.push(root)
  const ws = join(root, 'ws')
  mkdirSync(ws, { recursive: true })
  const history = createHistory({ tasksDir: root, newsDir: join(root, 'news') })
  const seen = { runs: [], handles: [], saved: '', preview: '' }
  const runner = createRunner({
    root: () => join(root, '桌伴'),
    model: () => ({ ok: true, apiKey: 'k', env: {}, patchTexts: [], model: { value: 'm', effort: null }, vendor: 'v', free: false }),
    log: () => {},
    onPet: () => {},
    onRecent: () => {},
    saveAs: (path) => { seen.saved = path },
    openPreview: (path) => { seen.preview = path },
    history,
    prepareTask: async () => ({ kind: 'files', workspace: ws, copied: [], skipped: [], snapshot: [] }),
    copyMaterials: () => ({ copied: [], skipped: [] }),
    clearWorkspace: () => {},
    runTask: (options) => {
      seen.runs.push(options)
      let finish = null
      const handle = {
        sessionId: 's1',
        cancel() { this.cancelled = true },
        steer: () => Promise.resolve({ ok: true, mode: 'steer' }),
        done: new Promise((resolve) => { finish = resolve }),
        finish: (status = 'done') => finish({ type: 'end', taskId: options.taskId, at: 9, status }),
        // 测试自己发事件（present、artifact 那些）
        emit: (event) => options.onEvent(event),
      }
      seen.handles.push(handle)
      return handle
    },
  })
  return { runner, seen, root, ws, history }
}

// 交稿的那份文件：写在任务文件夹根目录里
function makeProduct(ws, name) {
  const path = join(ws, name)
  writeFileSync(path, '成品')
  return path
}

test('模型交稿了：卡上写「文件生成」，指的是交的那份', async () => {
  const h = harness()
  h.runner.act({ type: 'send', text: '写个周报' })
  await until(() => h.seen.runs.length === 1)
  const product = makeProduct(h.ws, '本周周报.docx')
  h.seen.handles[0].emit({ type: 'present', files: [{ path: product }] })
  h.seen.handles[0].finish()
  await until(() => h.runner.view().phase === 'done')
  const card = h.runner.view().blocks.find((one) => one.kind === 'card').card
  assert.equal(card.kind, 'made')
  assert.equal(card.path, product)
  assert.equal(card.name, '本周周报.docx')
  assert.equal(card.label, t('output.made'))
  assert.equal(card.line, '本周周报.docx')
})

test('没交稿，但这条对话里新写出来的文件：也算「文件生成」；交过以后下一轮又改了才写「文件变动」', async () => {
  const h = harness()
  h.runner.act({ type: 'send', text: '写个周报' })
  await until(() => h.seen.runs.length === 1)
  const product = makeProduct(h.ws, '随手记.md')
  h.seen.handles[0].emit({ type: 'artifact', path: product, name: '随手记.md' })
  h.seen.handles[0].finish()
  await until(() => h.runner.view().phase === 'done')
  const card = h.runner.view().blocks.find((one) => one.kind === 'card').card
  assert.equal(card.kind, 'made')
  assert.equal(card.path, product)
  assert.equal(card.label, t('output.made'))
  // 第二轮改了同一份：交过了，这回是「文件变动」
  h.runner.act({ type: 'send', text: '标题改一下' })
  await until(() => h.seen.runs.length === 2)
  writeFileSync(product, '改过的成品')
  h.seen.handles[1].emit({ type: 'artifact', path: product, name: '随手记.md' })
  h.seen.handles[1].finish()
  await until(() => h.runner.view().phase === 'done')
  const cards = h.runner.view().blocks.filter((one) => one.kind === 'card').map((one) => one.card)
  assert.deepEqual(cards.map((one) => [one.round, one.kind, one.label]), [[1, 'made', t('output.made')], [2, 'changed', t('output.changed')]])
})

test('停下时已经写出来的半成品：出一张「没做完」的卡；点「继续」做完了、模型没交稿，照样写「文件生成」', async () => {
  const h = harness()
  const before = makeProduct(h.ws, '上一轮就有的.md')
  h.runner.act({ type: 'send', text: '查 10 家新能源车企今年销量，做成对比表' })
  await until(() => h.seen.runs.length === 1)
  const half = makeProduct(h.ws, '2026年1-11月新能源车企销量对比.xlsx')
  h.runner.act({ type: 'stop' })
  h.seen.handles[0].finish('cancelled')
  await until(() => h.runner.view().phase === 'stopped')
  let cards = h.runner.view().blocks.filter((one) => one.kind === 'card').map((one) => one.card)
  // 开工前就在、这一轮没动过的不算
  assert.deepEqual(cards.map((one) => [one.path, one.kind, one.label]), [[half, 'partial', t('output.partial')]])
  assert.equal(t('output.partial'), '没做完')
  assert.notEqual(before, half)
  // 停下那一行只给「重试」（12-15 审），点「继续」照样能接着做（横幅那头的「继续」走的是同一个动作）
  const stopNote = h.runner.view().blocks.find((one) => one.kind === 'note' && one.text === t('St607'))
  assert.deepEqual(stopNote.buttons.map((one) => one.label), [t('output.retry')])
  // 继续：做完了，模型没调 present，dsh 报这一轮动过这份。点「继续」对话里不出「继续」气泡（hidden），卡挂在模型回的那句后面
  h.runner.act({ type: 'continue' })
  await until(() => h.seen.runs.length === 2)
  writeFileSync(half, '做完的表')
  h.seen.handles[1].emit({ type: 'reply', taskId: h.seen.runs[1].taskId, at: 2, text: '表做完了' })
  h.seen.handles[1].emit({ type: 'artifact', path: half, name: '2026年1-11月新能源车企销量对比.xlsx' })
  h.seen.handles[1].finish()
  await until(() => h.runner.view().phase === 'done')
  assert.equal(h.runner.view().blocks.some((one) => one.kind === 'user' && one.text === t('input.continueLabel')), false, '不出「继续」气泡')
  cards = h.runner.view().blocks.filter((one) => one.kind === 'card').map((one) => one.card)
  assert.deepEqual(cards.map((one) => [one.round, one.kind]), [[1, 'partial'], [2, 'made']])
  assert.equal(cards[1].label, t('output.made'))
})

test('什么都还没写就停了：不出卡', async () => {
  const h = harness()
  h.runner.act({ type: 'send', text: '做个表' })
  await until(() => h.seen.runs.length === 1)
  h.runner.act({ type: 'stop' })
  h.seen.handles[0].finish('cancelled')
  await until(() => h.runner.view().phase === 'stopped')
  assert.equal(h.runner.view().blocks.some((one) => one.kind === 'card'), false)
})

test('能直接跑的文件（.exe .msi .bat .cmd .ps1 .vbs .scr 这些）不出成品卡、不给预览：交稿了也不出，停下时的半成品也不出', async () => {
  const h = harness()
  h.runner.act({ type: 'send', text: '那再帮我装一个 Python 3.13' })
  await until(() => h.seen.runs.length === 1)
  const exe = makeProduct(h.ws, 'python-3.13.17-amd64.exe')
  const bat = makeProduct(h.ws, '安装.bat')
  const doc = makeProduct(h.ws, '安装说明.md')
  h.seen.handles[0].emit({ type: 'present', files: [{ path: exe }, { path: doc }] })
  h.seen.handles[0].emit({ type: 'artifact', path: bat, name: '安装.bat' })
  h.seen.handles[0].finish()
  await until(() => h.runner.view().phase === 'done')
  const cards = h.runner.view().blocks.filter((one) => one.kind === 'card').map((one) => one.card.name)
  assert.deepEqual(cards, ['安装说明.md'])
  for (const name of ['a.exe', 'a.MSI', 'a.bat', 'a.cmd', 'a.ps1', 'a.vbs', 'a.scr', 'a.js', 'a.hta', 'a.lnk', 'a.reg']) {
    const h2 = harness()
    h2.runner.act({ type: 'send', text: '做' })
    await until(() => h2.seen.runs.length === 1)
    h2.seen.handles[0].emit({ type: 'present', files: [{ path: makeProduct(h2.ws, name) }] })
    h2.seen.handles[0].finish()
    await until(() => h2.runner.view().phase === 'done')
    assert.equal(h2.runner.view().blocks.some((one) => one.kind === 'card'), false, name)
  }
  const h3 = harness()
  h3.runner.act({ type: 'send', text: '下载安装包' })
  await until(() => h3.seen.runs.length === 1)
  makeProduct(h3.ws, 'setup.msi')
  h3.runner.act({ type: 'stop' })
  h3.seen.handles[0].finish('cancelled')
  await until(() => h3.runner.view().phase === 'stopped')
  assert.equal(h3.runner.view().blocks.some((one) => one.kind === 'card'), false)
})

test('能直接跑的类型只有一份名单：引预览那边的 EXECUTABLE_EXTENSIONS，再并上它没有的 msix、appx', async () => {
  const { EXECUTABLE_EXTENSIONS } = await import('../../app/preview/model.mjs')
  const { runnable } = await import('../../app/task/outputs.mjs')
  for (const ext of [...EXECUTABLE_EXTENSIONS, 'msix', 'appx']) assert.equal(runnable(`C:\\ws\\a.${ext.toUpperCase()}`), true, ext)
  for (const name of ['周报.docx', '表.xlsx', '图.png', '说明.md', '无扩展名', '.hidden']) assert.equal(runnable(`C:\\ws\\${name}`), false, name)
  const src = (await import('node:fs')).readFileSync(new URL('../../app/task/outputs.mjs', import.meta.url), 'utf8')
  assert.match(src, /from '\.\.\/preview\/model\.mjs'/)
  assert.equal(/'\.bat'/.test(src), false, '不再自己写一份名单')
})

// 同名覆盖（深测办公组 P2-5）：改了 4 次，5 张卡都叫同一个名字，点哪张都是最后那版
async function round(h, n, text, content, { present = true } = {}) {
  h.runner.act({ type: 'send', text })
  await until(() => h.seen.runs.length === n)
  const path = makeProduct(h.ws, '第三季度工作汇报.pptx')
  writeFileSync(path, content)
  h.seen.handles[n - 1].emit(present ? { type: 'present', files: [{ path }] } : { type: 'artifact', path, name: '第三季度工作汇报.pptx' })
  h.seen.handles[n - 1].finish()
  await until(() => h.runner.view().phase === 'done' && h.runner.view().bottom.cards.length === n)
  return path
}
const cardsOf = (h) => h.runner.view().blocks.filter((one) => one.kind === 'card').map((one) => one.card)

test('同名覆盖：旧卡片指着当时那一版（拷在 .sidemate\\versions\\<轮次>\\ 里），最新那张还指着任务文件夹根上那份；预览、另存为拿到的都是当时那版', async () => {
  const h = harness()
  const root = await round(h, 1, '做个汇报 PPT', '长的那版')
  await round(h, 2, '改成蓝色', '蓝色那版', { present: false })
  await round(h, 3, '压到 3 页', '3 页那版')
  const cards = cardsOf(h)
  assert.deepEqual(cards.map((one) => one.round), [1, 2, 3])
  assert.equal(cards[2].path, root)
  assert.equal(cards[1].path, join(h.ws, '.sidemate', 'versions', '2', '第三季度工作汇报.pptx'))
  assert.equal(cards[0].path, join(h.ws, '.sidemate', 'versions', '1', '第三季度工作汇报.pptx'))
  assert.deepEqual(cards.map((one) => readFileSync(one.path, 'utf8')), ['长的那版', '蓝色那版', '3 页那版'])
  // 名字照旧，卡上看着一样
  assert.deepEqual(cards.map((one) => one.name), ['第三季度工作汇报.pptx', '第三季度工作汇报.pptx', '第三季度工作汇报.pptx'])
  // 另存为、预览：拿到的是当时那版
  h.runner.act({ type: 'save-as', path: cards[0].path })
  assert.equal(h.seen.saved, cards[0].path)
  h.runner.act({ type: 'preview', path: cards[1].path })
  assert.equal(h.seen.preview, cards[1].path)
  // 拷下的那版被清掉了（收拾临时文件）：旧卡退回根上那份，不指着不在的文件
  rmSync(join(h.ws, '.sidemate', 'versions', '1'), { recursive: true, force: true })
  assert.equal(cardsOf(h)[0].path, root)
})

test('重启以后（12-09 测试）：每张卡挂回出它的那一轮、开的还是当时那一版，被后来同名新版盖过的标「历史版本」；接着再改一轮，老卡也不变成新内容', async () => {
  const h = harness()
  const root = await round(h, 1, '做个汇报 PPT', '长的那版')
  await round(h, 2, '改成蓝色', '蓝色那版', { present: false })
  await round(h, 3, '压到 3 页', '3 页那版')
  // 重启：从对话记录重开（每张卡记了哪一版、挂在第几句话后面）
  const record = h.history.get(h.ws)
  assert.deepEqual(record.cards.map((one) => [one.after, one.keep ? 'keep' : '']), [[1, 'keep'], [2, 'keep'], [3, 'keep']])
  let s = restoreState(record)
  const lines = (state) => toTaskView(state, { exists: existsSync }).blocks
    .filter((one) => one.kind === 'user' || one.kind === 'card')
    .map((one) => (one.kind === 'user' ? one.text : `${readFileSync(one.card.path, 'utf8')}${one.card.older ? '·历史版本' : ''}`))
  assert.deepEqual(lines(s), ['做个汇报 PPT', '长的那版·历史版本', '改成蓝色', '蓝色那版·历史版本', '压到 3 页', '3 页那版'])
  const old = toTaskView(s, { exists: existsSync }).bottom.cards.find((one) => one.round === 1)
  assert.deepEqual(old.older, { text: t('output.older'), tip: t('output.olderTip') })
  // 重启后再改一轮、同一个文件：留下的老卡还开当时那一版，不变成新内容
  s = reduceTask(s, { type: 'send', text: '把文号填上', runId: 'r9' }).state
  writeFileSync(root, '填了文号那版')
  s = reduceTask(s, { type: 'output', taskId: 'r9', name: '第三季度工作汇报.pptx', to: root }).state
  assert.deepEqual(lines(s), ['做个汇报 PPT', '长的那版·历史版本', '改成蓝色', '蓝色那版·历史版本', '压到 3 页', '3 页那版·历史版本', '把文号填上', '填了文号那版'])
  // 老记录（只有 files、没记每张卡）：照旧排在最后那轮后面，不炸
  const legacy = restoreState({ ...record, cards: undefined })
  assert.deepEqual(legacy.cards.map((one) => one.round), [3])
})

test('停下时的半成品也留一版：接着做完覆盖了，「没做完」那张还是当时那半份', async () => {
  const h = harness()
  h.runner.act({ type: 'send', text: '做对比表' })
  await until(() => h.seen.runs.length === 1)
  const half = makeProduct(h.ws, '销量对比.xlsx')
  writeFileSync(half, '半份')
  h.runner.act({ type: 'stop' })
  h.seen.handles[0].finish('cancelled')
  await until(() => h.runner.view().phase === 'stopped')
  h.runner.act({ type: 'continue' })
  await until(() => h.seen.runs.length === 2)
  writeFileSync(half, '整份')
  // 点「继续」不出「继续」气泡：这一轮的卡挂在模型回的那句后面
  h.seen.handles[1].emit({ type: 'reply', taskId: h.seen.runs[1].taskId, at: 2, text: '做完了' })
  h.seen.handles[1].emit({ type: 'artifact', path: half, name: '销量对比.xlsx' })
  h.seen.handles[1].finish()
  await until(() => h.runner.view().phase === 'done')
  const cards = cardsOf(h)
  assert.deepEqual(cards.map((one) => one.kind), ['partial', 'made'])
  assert.equal(readFileSync(cards[0].path, 'utf8'), '半份')
  assert.equal(cards[1].path, half)
})

test('太大的不拷（旧卡还指着根上那份）；.sidemate\\versions 被换成指到别处的目录联接时不往外拷', async () => {
  const { KEEP_MAX } = await import('../../app/task/outputs.mjs')
  assert.equal(KEEP_MAX, 32 * 1024 * 1024)
  const h = harness()
  h.runner.act({ type: 'send', text: '做个大文件' })
  await until(() => h.seen.runs.length === 1)
  const big = join(h.ws, '大.pdf')
  writeFileSync(big, Buffer.alloc(KEEP_MAX + 1))
  h.seen.handles[0].emit({ type: 'present', files: [{ path: big }] })
  h.seen.handles[0].finish()
  await until(() => h.runner.view().phase === 'done')
  assert.equal(existsSync(join(h.ws, '.sidemate', 'versions', '1', '大.pdf')), false)
  // 目录联接：模型能写 .sidemate，可能把 versions 换成指到外面的目录
  const outside = join(h.root, '外面')
  mkdirSync(outside, { recursive: true })
  mkdirSync(join(h.ws, '.sidemate'), { recursive: true })
  rmSync(join(h.ws, '.sidemate', 'versions'), { recursive: true, force: true })
  try { symlinkSync(outside, join(h.ws, '.sidemate', 'versions'), 'junction') } catch { return }
  h.runner.act({ type: 'send', text: '再做一份' })
  await until(() => h.seen.runs.length === 2)
  const doc = makeProduct(h.ws, '说明.md')
  h.seen.handles[1].emit({ type: 'present', files: [{ path: doc }] })
  h.seen.handles[1].finish()
  await until(() => h.runner.view().phase === 'done')
  assert.deepEqual(readdirSync(outside), [], '一个字都没往外面拷')
  assert.equal(cardsOf(h).at(-1).path, doc)
})

test('子目录里的文件也算成品：成品不只在根目录', async () => {
  const h = harness()
  h.runner.act({ type: 'send', text: '写个周报' })
  await until(() => h.seen.runs.length === 1)
  const inside = join(h.ws, '子目录', '中间.txt')
  mkdirSync(join(h.ws, '子目录'), { recursive: true })
  writeFileSync(inside, '中间')
  h.seen.handles[0].emit({ type: 'artifact', path: inside, name: '中间.txt' })
  h.seen.handles[0].finish()
  await until(() => h.runner.view().phase === 'done')
  const card = h.runner.view().blocks.find((one) => one.kind === 'card').card
  assert.equal(card.kind, 'made')
  assert.equal(card.path, inside)
})

test('用户给的副本和过程目录里的文件不算「文件变动」', async () => {
  const h = harness()
  h.runner.act({ type: 'send', text: '写个周报' })
  await until(() => h.seen.runs.length === 1)
  const given = join(h.ws, 'received', '范本.docx')
  const process = join(h.ws, '.sidemate', '脚本.py')
  mkdirSync(join(h.ws, 'received'), { recursive: true })
  mkdirSync(join(h.ws, '.sidemate'), { recursive: true })
  writeFileSync(given, '范本')
  writeFileSync(process, '脚本')
  h.seen.handles[0].emit({ type: 'artifact', path: given, name: '范本.docx' })
  h.seen.handles[0].emit({ type: 'artifact', path: process, name: '脚本.py' })
  h.seen.handles[0].finish()
  await until(() => h.runner.view().phase === 'done')
  assert.equal(h.runner.view().blocks.some((one) => one.kind === 'card'), false)
})

test('交稿的那份不再另出一张「文件变动」卡', async () => {
  const h = harness()
  h.runner.act({ type: 'send', text: '写个周报' })
  await until(() => h.seen.runs.length === 1)
  const product = makeProduct(h.ws, '本周周报.docx')
  h.seen.handles[0].emit({ type: 'present', files: [{ path: product }] })
  h.seen.handles[0].emit({ type: 'artifact', path: product, name: '本周周报.docx' })
  h.seen.handles[0].finish()
  await until(() => h.runner.view().phase === 'done')
  const cards = h.runner.view().blocks.filter((one) => one.kind === 'card')
  assert.equal(cards.length, 1)
  assert.equal(cards[0].card.kind, 'made')
})

test('这一轮什么都没动：不出卡', async () => {
  const h = harness()
  h.runner.act({ type: 'send', text: '聊两句' })
  await until(() => h.seen.runs.length === 1)
  h.seen.handles[0].finish()
  await until(() => h.runner.view().phase === 'done')
  assert.equal(h.runner.view().blocks.some((one) => one.kind === 'card'), false)
})

test('产出卡上有「预览」和「另存为」，右键菜单里有「在文件夹里显示」', () => {
  assert.equal(t('output.saveAs'), '另存为')
  assert.equal(t('output.preview'), '预览')
  assert.equal(t('output.reveal'), '在文件夹里显示')
  assert.equal(t('output.open'), '打开')
  assert.equal(t('output.saveAsMenu'), '另存为…')
})

test('整个 app 里不再有「桌伴输出」这一层', async () => {
  const { readdirSync, readFileSync } = await import('node:fs')
  const seen = []
  const walk = (dir) => {
    for (const name of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, name.name)
      if (name.isDirectory()) walk(path)
      else if (/\.(mjs|js|cjs|yml)$/.test(name.name)) seen.push(path)
    }
  }
  walk(new URL('../../app', import.meta.url).pathname.replace(/^\//, ''))
  for (const path of seen) {
    assert.equal(readFileSync(path, 'utf8').includes('桌伴输出'), false, path)
  }
})
