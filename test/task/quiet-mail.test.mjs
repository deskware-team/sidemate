// 送信来的那一轮（quiet）：模型可能没什么好说的（HEARTBEAT_OK），这一轮就不出声。
// 流式先吐出的是半截（「HE」「HEART」），按整句判断拦不住：那个半截已经画成气泡、
// 还写进了对话记录，重启后还在（12-15 复测 P1-1）。
// 这里测三件事：quiet 的那一轮，半截和整句都不画气泡、不进对话记录；
// 出了别的话照常画；不 quiet 的那一轮（用户自己说的话）照旧画。

import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRunner } from '../../app/task/run.mjs'
import { createHistory } from '../../app/task/history.mjs'
import { copyMaterials, prepareBot } from '../../app/workspace/index.mjs'
import { botsDir, ensureBotsHome, getBot, listBots } from '../../app/bots/index.mjs'

const delay = (ms) => new Promise((done) => setTimeout(done, ms))

// 假壳：真的 bot 文件夹、真的对话记录，只有 runTask 是假的。
// says 是这一轮模型回的话：一件一件来（照流式那样，先半截再整段）。
function world(says = []) {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-quiet-'))
  ensureBotsHome(root)
  let current = 'desk'
  const seen = { runs: [] }
  const runner = createRunner({
    root: () => root,
    model: () => ({ ok: true, apiKey: 'k', env: {}, patchTexts: [], model: { value: 'deepseek/x', effort: null }, vendor: 'v', limits: { maxOutput: 256_000, headroom: 65_536 } }),
    extensions: ['.md', '.txt'],
    history: createHistory({ tasksDir: join(root, 'tasks'), newsDir: join(root, 'news'), botsDir: botsDir(root) }),
    prepareTask: () => { throw new Error('bot 不该建任务文件夹') },
    prepareBot: (input) => prepareBot({ ...input, root }),
    clearWorkspace: () => {},
    copyMaterials,
    bots: { list: () => listBots(root), get: (id) => getBot(root, id), current: () => current, setCurrent: (id) => { current = id }, create: () => { throw new Error('不用建') }, removable: () => false, remove: () => false },
    log: () => {},
    onView: () => {},
    runTask: (options) => {
      seen.runs.push(options)
      let finish = null
      const done = new Promise((resolve) => { finish = resolve })
      const go = async () => {
        for (const one of says) {
          options.onEvent({ type: 'reply', taskId: options.taskId, at: 2, text: one })
          await delay(5)
        }
        finish({ type: 'end', taskId: options.taskId, at: 9, status: 'done' })
      }
      void go()
      return { sessionId: `dsh-${seen.runs.length}`, cancel() {}, done }
    },
  })
  return { root, seen, runner }
}

async function settle(runner) {
  for (let i = 0; i < 400 && runner.view().phase === 'working'; i += 1) await delay(5)
  for (let i = 0; i < 400 && runner.view().phase !== 'done'; i += 1) await delay(5)
  assert.equal(runner.view().phase, 'done')
}

const LETTER = '【定时任务「AI 新闻早报」做完了 · 2026-12-15】（信里没说要用户做什么）'

function recordOf(root, id = 'news') {
  return JSON.parse(readFileSync(join(root, 'bots', id, '.sidemate', 'conversation.json'), 'utf8'))
}

test('quiet 的那一轮：流式先吐的半截和整句 HEARTBEAT_OK 都不画气泡、不进对话记录', async () => {
  const w = world(['HE', 'HEART', 'HEARTBEAT_OK'])
  try {
    const answer = await w.runner.deliverTo('news', LETTER, { from: '定时任务 AI 新闻早报', said: '', quiet: true })
    assert.equal(answer.error, undefined)
    w.runner.act({ type: 'bot', id: 'news' })
    const view = w.runner.view()
    assert.ok(view.blocks.some((one) => one.kind === 'user'), '信照常在')
    assert.ok(!view.blocks.some((one) => one.kind === 'reply'), '不画气泡')
    const record = recordOf(w.root)
    assert.ok(!record.messages.some((one) => one.role === 'it'), '不进对话记录')
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('quiet 的那一轮：出了不是「没什么好说的」的话照常画出来', async () => {
  const w = world(['HE', 'Hello，收到'])
  try {
    await w.runner.deliverTo('news', LETTER, { from: '定时任务 AI 新闻早报', said: '', quiet: true })
    w.runner.act({ type: 'bot', id: 'news' })
    const view = w.runner.view()
    const said = view.blocks.filter((one) => one.kind === 'reply').map((one) => String(one.text))
    assert.deepEqual(said, ['Hello，收到'], '画出来的是那句有用的话')
    const record = recordOf(w.root)
    assert.ok(record.messages.some((one) => one.role === 'it' && /Hello/.test(String(one.text))), '进对话记录')
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('不 quiet 的那一轮（用户自己说的话）：模型回什么都照旧画出来', async () => {
  const w = world(['HEARTBEAT_OK'])
  try {
    w.runner.act({ type: 'send', text: '在吗' })
    await settle(w.runner)
    w.runner.act({ type: 'bot', id: 'desk' })
    const view = w.runner.view()
    assert.ok(view.blocks.some((one) => one.kind === 'reply' && /HEARTBEAT_OK/.test(String(one.text))), '照旧画出来')
    const record = recordOf(w.root, 'desk')
    assert.ok(record.messages.some((one) => one.role === 'it' && /HEARTBEAT_OK/.test(String(one.text))), '照旧进对话记录')
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})
