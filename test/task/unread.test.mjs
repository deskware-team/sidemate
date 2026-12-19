// 未读红点存盘：后台做完了、还没回来看的那几条，重启以后红点还在。
// 存盘里只有这段对话的历史 id 和伙伴 id（不存内容）；起来时读回来、对上就还它一个红点。

import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRunner } from '../../app/task/run.mjs'
import { createHistory } from '../../app/task/history.mjs'
import { botsDir, createBot, ensureBotsHome, getBot, listBots } from '../../app/bots/index.mjs'
import { copyMaterials, prepareBot } from '../../app/workspace/index.mjs'

const delay = (ms) => new Promise((done) => setTimeout(done, ms))
async function waitFor(fn) {
  for (let i = 0; i < 400 && !fn(); i += 1) await delay(5)
  return fn()
}

// 一个任务窗（主进程那头）：runTask 是假的，回一句、收工
function world(root) {
  const runs = []
  const runner = createRunner({
    root: () => root,
    model: () => ({ ok: true, apiKey: 'k', env: {}, patchTexts: [], model: { value: 'deepseek/x', effort: null }, vendor: 'v' }),
    history: createHistory({ tasksDir: join(root, 'tasks'), newsDir: join(root, 'news'), botsDir: botsDir(root) }),
    prepareTask: () => { throw new Error('bot 不该建任务文件夹') },
    prepareBot: (input) => prepareBot({ ...input, root }),
    clearWorkspace: () => {},
    copyMaterials,
    bots: { list: () => listBots(root), get: (id) => getBot(root, id), current: () => 'desk', setCurrent: () => {} },
    log: () => {},
    runTask: (options) => {
      let finish = null
      const run = { say: (event) => options.onEvent({ taskId: options.taskId, ...event }), finish: (status = 'done') => finish({ type: 'end', taskId: options.taskId, at: 9, status }) }
      runs.push(run)
      return { sessionId: 'dsh-1', cancel: () => run.finish('cancelled'), done: new Promise((done) => { finish = done }) }
    },
  })
  return { runner, runs }
}

test('未读红点：存盘以后新起一个任务窗，红点还在', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-unread-'))
  try {
    ensureBotsHome(root)
    const bot = createBot(root, { name: '周报' })
    const first = world(root)
    // 切到周报，说一句：这一轮在后台做完了（任务窗没在前台），算未读
    first.runner.act({ type: 'bot', id: bot.id })
    first.runner.act({ type: 'send', text: '写个通知' })
    assert.ok(await waitFor(() => first.runs.length === 1), '这一轮起了')
    first.runs[0].say({ type: 'reply', text: '好' })
    first.runs[0].finish()
    assert.ok(await waitFor(() => first.runner.view().phase === 'done'))
    // 存下来了：只有历史 id 和伙伴 id，不存内容
    const file = join(root, 'data', 'unread.json')
    assert.ok(existsSync(file), '未读存盘了')
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    assert.ok(saved.ids.some((one) => one.bot === bot.id), '记着这个伙伴')
    assert.ok(!JSON.stringify(saved).includes('写个通知'), '不存内容')

    // 重启：换个任务窗（同一个数据根），红点还在
    const second = world(root)
    const row = second.runner.view().top.bots.find((one) => one.id === bot.id)
    assert.equal(row.status, 'unread', '重启以后红点还在')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('未读红点：看过就没有了（存盘也跟着清）', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-unread-'))
  try {
    ensureBotsHome(root)
    const bot = createBot(root, { name: '周报' })
    const first = world(root)
    first.runner.act({ type: 'bot', id: bot.id })
    first.runner.act({ type: 'send', text: '写个通知' })
    assert.ok(await waitFor(() => first.runs.length === 1), '这一轮起了')
    first.runs[0].say({ type: 'reply', text: '好' })
    first.runs[0].finish()
    assert.ok(await waitFor(() => first.runner.view().phase === 'done'))
    // 切走再切回来：算看过了
    first.runner.act({ type: 'bot', id: 'desk' })
    first.runner.act({ type: 'bot', id: bot.id })
    const file = join(root, 'data', 'unread.json')
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    assert.ok(!saved.ids.some((one) => one.bot === bot.id), '看过了就不记了')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
