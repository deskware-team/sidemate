// 会话废了、另开一段对话（这一句太长、那张图不行、工具调用对不上、dsh 说会话没了）：
// 下一句开新会话，旧材料不重发，并且给模型的那句指它去读对话记录（前面约好的规矩在里面）。

import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import test from 'node:test'
import { createRunner } from '../../app/task/run.mjs'
import { createHistory } from '../../app/task/history.mjs'
import { recoverPrompt } from '../../app/task/broken.mjs'
import { t } from '../../app/copy/copy.mjs'

const roots = []
const delay = (ms) => new Promise((done) => setTimeout(done, ms))

test.after(() => {
  for (const dir of roots) { try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* Windows 上进程刚收掉还占着文件：删不掉就留给系统清 */ } }
})

async function until(predicate) {
  for (let i = 0; i < 300 && !predicate(); i += 1) await delay(5)
  assert.ok(predicate(), 'condition not reached')
}

// 假壳：这一轮由测试自己收尾；拷文件真拷进工作区
function harness(over = {}) {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-recover-'))
  roots.push(root)
  const ws = join(root, 'ws')
  const history = createHistory({ tasksDir: root, newsDir: join(root, 'news') })
  const seen = { runs: [], handles: [] }
  const copy = (from) => {
    mkdirSync(ws, { recursive: true })
    const to = join(ws, basename(from))
    copyFileSync(from, to)
    return { from, to }
  }
  const runner = createRunner({
    root: () => join(root, '桌伴'),
    model: () => ({ ok: true, apiKey: 'k', env: {}, patchTexts: [], model: { value: 'm', effort: null }, vendor: 'v', free: false }),
    extensions: ['.docx', '.md', '.txt', '.pdf'],
    log: () => {},
    onPet: () => {},
    onRecent: () => {},
    history,
    prepareTask: async (input) => ({ kind: 'files', workspace: ws, copied: input.paths.map(copy), skipped: [], snapshot: [] }),
    copyMaterials: (input) => ({ copied: input.paths.map(copy), skipped: [] }),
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
        steer: () => Promise.resolve({ ok: true, mode: 'steer' }),
        done: new Promise((resolve) => { finish = resolve }),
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
  return { runner, seen, history, root, ws, write }
}

test('对话记录指路：任务指工作区里那份，伙伴指它自己文件夹里那份；读不到的那份不指路', () => {
  const task = recoverPrompt('tooLong', 'x', { workspace: 'C:/桌伴/任务/20261215-写周报' })
  assert.match(task, /\.sidemate[\\/]conversation\.json/)
  assert.ok(!task.includes('..'), '工作区里的那份：照相对路径指')
  const bot = recoverPrompt('session', 'x', { workspace: 'C:/桌伴/bots/week/files', home: 'C:/桌伴/bots/week' })
  assert.match(bot, /\.\.[\\/]\.sidemate[\\/]conversation\.json/, '伙伴自己的那份在它文件夹里')
  const away = recoverPrompt('tooLong', 'x', { workspace: 'C:/桌伴/任务/x', place: { kind: 'folder', dir: 'C:/用户材料夹' } })
  assert.equal(away, 'x', '伙伴读不到的那份不指路')
})

test('这一句太长以后：下一句开新会话，旧材料不重发，并且告诉模型前面聊过什么在对话记录里', async () => {
  const h = harness()
  h.runner.drop([h.write('甲.md')])
  h.runner.act({ type: 'send', text: '暗号是蓝鲸' })
  await until(() => h.seen.runs.length === 1)
  const first = h.seen.runs[0]
  assert.ok(!first.prompt.includes('conversation.json'), '第一句不用指路')
  // 服务拒了：这一句太长
  h.runner.feed({ type: 'error', taskId: first.taskId, reason: 'other', raw: 'user input too long, 67185 tokens exceeds max 32768' })
  h.seen.handles[0].finish('error')
  await until(() => h.runner.view().phase === 'error')
  assert.deepEqual(h.runner.view().tags, [], '发出去的旧材料不挂回输入框')
  // 用户说下一句：开新会话
  h.runner.act({ type: 'send', text: '二加二等于几' })
  await until(() => h.seen.runs.length === 2)
  const run = h.seen.runs[1]
  assert.equal(run.sessionId, undefined, '开新会话')
  assert.deepEqual(run.files, [], '旧材料不重发（发过去照样错）')
  assert.ok(run.prompt.startsWith(t('deskHint')), '是桌伴提示，不是用户说的')
  assert.match(run.prompt, /conversation\.json/, '指模型去读对话记录')
  assert.match(run.prompt, /\.sidemate/, '对话记录在伙伴读得到的地方')
})
