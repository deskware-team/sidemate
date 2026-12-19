// 拖进来的文件：改过的重新拷、没收下的下次再试、文件夹里的子文件夹整棵拷进 received\<子文件夹名>\（12-15 起不再只收第一层）、
// 老格式（.doc .wps）也收下并让模型自己转成新格式。
// 这里用真的工作区那套（app/workspace/index.mjs），假的地方只有「被别的程序占着」这一份。

import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import test, { after } from 'node:test'
import { createRunner } from '../../app/task/run.mjs'
import { createHistory } from '../../app/task/history.mjs'
import { copyMaterials, prepareTask } from '../../app/workspace/index.mjs'
import { t } from '../../app/copy/copy.mjs'

const roots = []
const delay = (ms) => new Promise((done) => setTimeout(done, ms))
after(() => {
  for (const dir of roots) { try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* 删不掉留给系统清 */ } }
})

async function until(predicate) {
  for (let i = 0; i < 300 && !predicate(); i += 1) await delay(5)
  assert.ok(predicate(), 'condition not reached')
}

// 假壳：真的拷文件（app/workspace/index.mjs 那套规矩）；「被别的程序占着」的那几份收不了
function harness() {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-files-'))
  roots.push(root)
  const home = join(root, '桌伴')
  const history = createHistory({ tasksDir: join(home, 'tasks'), newsDir: join(root, 'news') })
  const seen = { runs: [], handles: [], copies: [] }
  const locked = new Set()
  // 真的拷不了：跟 Word 占着文档时一样（app/workspace/index.mjs 里也是这么记成 unreadable 的）
  const lockedOut = (paths) => {
    const out = []
    for (const path of paths) {
      if (!locked.has(resolve(path))) continue
      const error = new Error('EBUSY: resource busy or locked')
      error.code = 'EBUSY'
      out.push({ path, reason: 'unreadable' })
    }
    return out
  }
  const runner = createRunner({
    root: () => home,
    model: () => ({ ok: true, apiKey: 'k', env: {}, patchTexts: [], model: { value: 'm', effort: null }, vendor: 'v', free: false }),
    log: () => {},
    onPet: () => {},
    onRecent: () => {},
    history,
    prepareTask: async (input) => {
      const paths = (input.paths || []).filter((path) => !locked.has(resolve(path)))
      const prepared = await prepareTask({ ...input, paths, root: home })
      prepared.skipped = [...prepared.skipped, ...lockedOut(input.paths || [])]
      return prepared
    },
    copyMaterials: (input) => {
      seen.copies.push((input.paths || []).slice())
      const paths = (input.paths || []).filter((path) => !locked.has(resolve(path)))
      const more = paths.length ? copyMaterials({ ...input, paths }) : { copied: [], skipped: [] }
      return { copied: more.copied, skipped: [...more.skipped, ...lockedOut(input.paths || [])] }
    },
    snapshotWorkspace: () => [],
    finishTask: () => ({ snapshot: [], outputs: [] }),
    deliverOutput: (input) => ({ to: input.name, name: input.name, locked: false }),
    clearWorkspace: () => {},
    runTask: (options) => {
      seen.runs.push(options)
      let finish = null
      const handle = {
        sessionId: 's1',
        cancel() { this.cancelled = true },
        steer: (text, files) => Promise.resolve({ ok: true, mode: 'steer' }),
        done: new Promise((resolve_) => { finish = resolve_ }),
        finish: (status = 'done') => finish({ type: 'end', taskId: options.taskId, at: 9, status }),
      }
      seen.handles.push(handle)
      return handle
    },
  })
  const write = (name, text = 'x') => {
    const file = join(root, name)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text, 'utf8')
    return file
  }
  // 这一轮收尾，等它真做完
  const done = async () => {
    const before = seen.runs.length
    seen.handles[before - 1].finish()
    await until(() => runner.view().phase === 'done')
  }
  const received = (name) => join(seen.runs[0].workspace, 'received', name)
  return {
    runner, seen, root, history, write, done, received,
    lock: (path) => locked.add(resolve(path)),
    unlock: (path) => locked.delete(resolve(path)),
  }
}

test('同一路径改了内容再拖：工作区里那份换成新的，名字不变', async () => {
  const h = harness()
  const file = h.write('周报.docx', '第一版')
  h.runner.drop([file])
  h.runner.act({ type: 'send', text: '整理一下' })
  await until(() => h.seen.runs.length === 1)
  const copy = h.received('周报.docx')
  assert.equal(readFileSync(copy, 'utf8'), '第一版')
  await h.done()
  // 原件改过了（内容长度也变了：大小、修改时间都跟拷进去那会儿不一样）
  writeFileSync(file, '第二版，改过了', 'utf8')
  h.runner.drop([file])
  h.runner.act({ type: 'send', text: '再看一遍' })
  await until(() => h.seen.runs.length === 2)
  assert.equal(readFileSync(copy, 'utf8'), '第二版，改过了', '工作区里那份是新的')
  assert.equal(existsSync(h.received('周报-2.docx')), false, '名字不变，不变成「周报-2」')
  // 模型拿到的是工作区里那份（新的）
  assert.deepEqual(h.seen.runs[1].files.map((one) => one.path), [copy])
  await h.done()
})

test('没改过的再拖：不重拷', async () => {
  const h = harness()
  const file = h.write('周报.docx', '第一版')
  h.runner.drop([file])
  h.runner.act({ type: 'send', text: '整理一下' })
  await until(() => h.seen.runs.length === 1)
  await h.done()
  h.runner.drop([file])
  h.runner.act({ type: 'send', text: '再看一遍' })
  await until(() => h.seen.runs.length === 2)
  assert.deepEqual(h.seen.copies, [], '没改过的不再拷一遍')
  assert.equal(readFileSync(h.received('周报.docx'), 'utf8'), '第一版')
  await h.done()
})

test('没改过的再拖：这一句照样指给模型（伙伴不再说「没收到」）', async () => {
  const h = harness()
  const file = h.write('周报.docx', '第一版')
  h.runner.drop([file])
  h.runner.act({ type: 'send', text: '整理一下' })
  await until(() => h.seen.runs.length === 1)
  await h.done()
  // 同一份文件再拖一次（没改过）：不重拷，可这一句要把它指给模型
  h.runner.drop([file])
  h.runner.act({ type: 'send', text: '我又发你一遍这份' })
  await until(() => h.seen.runs.length === 2)
  assert.deepEqual(h.seen.copies, [], '没改过的还是不用拷')
  assert.deepEqual(h.seen.runs[1].files.map((one) => one.path), [h.received('周报.docx')], '工作区里那份照样给了模型')
  assert.ok(h.seen.runs[1].prompt.includes(t('sameHint', { list: 'received/周报.docx' })), h.seen.runs[1].prompt)
  await h.done()
})

test('第一次拷不了（被别的程序占着）：这次没收下，下次再拖照样试，收下了', async () => {
  const h = harness()
  const file = h.write('锁着.docx', '打不开')
  h.lock(file)
  h.runner.drop([file])
  h.runner.act({ type: 'send', text: '整理一下' })
  await until(() => h.seen.runs.length === 1)
  // 没收下：模型的话里说清为什么
  assert.match(h.seen.runs[0].prompt, /没收下/)
  assert.deepEqual(h.seen.runs[0].files, [], '没拷进来，模型那边没有这份')
  assert.equal(existsSync(h.received('锁着.docx')), false)
  await h.done()
  // 下一句不相干的话：不把它自动附上去
  h.runner.act({ type: 'send', text: '说点别的' })
  await until(() => h.seen.runs.length === 2)
  assert.deepEqual(h.seen.runs[1].files, [], '没收下的不跟着这句不相干的话走')
  await h.done()
  // 重开这条对话：那份不再挂在上面（不自动附进下一句不相干的话里）
  const record = h.history.get(h.history.list({})[0].id)
  assert.equal(record.resume.files.includes(file), false, '对话记录里不再挂着它')
  // 用户再拖一次：这次拷得动了，收下
  h.unlock(file)
  h.runner.drop([file])
  h.runner.act({ type: 'send', text: '再试一次' })
  await until(() => h.seen.runs.length === 3)
  assert.deepEqual(h.seen.runs[2].files.map((one) => one.path), [h.received('锁着.docx')])
  assert.equal(readFileSync(h.received('锁着.docx'), 'utf8'), '打不开')
  await h.done()
})

test('文件夹跟文件一起拖：文件夹整棵拷进 received\\<文件夹名>\\（子文件夹也在），模型都拿得到', async () => {
  const h = harness()
  const note = h.write('备注.txt', '备注')
  const dir = join(h.root, '旧报表')
  mkdirSync(join(dir, '更早'), { recursive: true })
  writeFileSync(join(dir, '8月.xlsx'), '8', 'utf8')
  writeFileSync(join(dir, '打包.zip'), 'z', 'utf8')
  writeFileSync(join(dir, '更早', '7月.xlsx'), '7', 'utf8')
  h.runner.drop([dir, note])
  h.runner.act({ type: 'send', text: '汇总' })
  await until(() => h.seen.runs.length === 1)
  assert.equal(readFileSync(h.received(join('旧报表', '8月.xlsx')), 'utf8'), '8')
  assert.equal(readFileSync(h.received(join('旧报表', '打包.zip')), 'utf8'), 'z')
  assert.equal(readFileSync(h.received(join('旧报表', '更早', '7月.xlsx')), 'utf8'), '7')
  assert.equal(readFileSync(h.received('备注.txt'), 'utf8'), '备注')
  // 交给模型的：拷进来的那个文件夹本身（它用自己的工具往里看），不是里面一份份列
  assert.deepEqual(h.seen.runs[0].files.map((one) => one.path).sort(), [h.received('旧报表'), h.received('备注.txt')].sort())
  assert.equal(h.seen.runs[0].prompt.includes('没收下'), false, h.seen.runs[0].prompt)
  await h.done()
})

test('拖进来的文件夹里有子文件夹：整棵拷进 received\\<子文件夹名>\\，模型都拿得到；不再说「子文件夹没带进来」', async () => {
  const h = harness()
  const dir = join(h.root, '部门资料')
  mkdirSync(join(dir, '2025归档', '更早'), { recursive: true })
  mkdirSync(join(dir, '附件'), { recursive: true })
  writeFileSync(join(dir, '2025归档', '旧.md'), '旧', 'utf8')
  writeFileSync(join(dir, '2025归档', '更早', '更旧.md'), '更旧', 'utf8')
  writeFileSync(join(dir, '附件', '图.png'), 'x', 'utf8')
  writeFileSync(join(dir, '甲.md'), 'x', 'utf8')
  h.runner.drop([dir])
  h.runner.act({ type: 'send', text: '列个清单' })
  await until(() => h.seen.runs.length === 1)
  // 拷进来以后不能又被当成「小签里去掉了的」删掉（子文件夹里的文件原件路径不在拖进来的那一层里）
  assert.ok(existsSync(h.received(join('2025归档', '旧.md'))), 'received\\2025归档\\旧.md 应该在（子文件夹整棵照拷）')
  assert.equal(readFileSync(h.received(join('2025归档', '旧.md')), 'utf8'), '旧')
  assert.equal(readFileSync(h.received(join('2025归档', '更早', '更旧.md')), 'utf8'), '更旧')
  assert.ok(existsSync(h.received(join('附件', '图.png'))))
  assert.ok(existsSync(h.received('甲.md')))
  // 交给模型的：第一层的文件和子文件夹本身（子文件夹它用自己的工具往里看）
  assert.deepEqual(h.seen.runs[0].files.map((one) => one.path).sort(), [h.received('2025归档'), h.received('附件'), h.received('甲.md')].sort())
  const prompt = h.seen.runs[0].prompt
  assert.equal(prompt.includes('子文件夹'), false, prompt)
  assert.equal(prompt.includes('没收下'), false, prompt)
  // 接着说下一句：拷过的子文件夹不再拷一遍（不出「2025归档-2」）
  await h.done()
  h.runner.act({ type: 'send', text: '再看看' })
  await until(() => h.seen.runs.length === 2)
  assert.equal(existsSync(h.received('2025归档-2')), false)
  assert.equal(existsSync(h.received('附件-2')), false)
  await h.done()
})

test('.doc .wps 也收下：给模型的话里让它先转成新格式再读', async () => {
  const h = harness()
  const doc = h.write('周报.doc', '老格式')
  const wps = h.write('表格.wps', '老格式')
  h.runner.drop([doc, wps])
  h.runner.act({ type: 'send', text: '看看这两份' })
  await until(() => h.seen.runs.length === 1)
  assert.deepEqual(h.seen.runs[0].files.map((one) => one.name).sort(), ['周报.doc', '表格.wps'])
  assert.ok(h.seen.runs[0].prompt.includes(t('oldFormatHint')), h.seen.runs[0].prompt)
  assert.equal(readFileSync(h.received('周报.doc'), 'utf8'), '老格式')
  await h.done()
})
