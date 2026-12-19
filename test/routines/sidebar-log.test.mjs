// 侧栏里暂停 / 删除 / 打开 / 马上跑一期定时任务：记一行日志（app/task/run.mjs 的 routine-on / routine-delete / routine-run）

import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRunner } from '../../app/task/run.mjs'
import { createHistory } from '../../app/task/history.mjs'
import { botsDir, ensureBotsHome, getBot, listBots } from '../../app/bots/index.mjs'

test('侧栏里把定时任务停了、开了、删了：都记一行日志', () => {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-routinelog-'))
  ensureBotsHome(root)
  const seen = []
  try {
    const runner = createRunner({
      root: () => root,
      model: () => ({ ok: true }),
      history: createHistory({ tasksDir: join(root, 'tasks'), newsDir: join(root, 'news'), botsDir: botsDir(root) }),
      bots: {
        list: () => listBots(root), get: (id) => getBot(root, id), current: () => 'desk', setCurrent: () => {},
        side: () => ({ made: [], given: [], routines: [] }),
        setRoutine: () => {}, removeRoutine: () => {},
      },
      log: (event, data) => seen.push([event, data]),
      runTask: () => ({ cancel() {}, done: Promise.resolve({ status: 'done' }) }),
    })
    runner.act({ type: 'routine-on', id: 'r1', on: false })
    runner.act({ type: 'routine-on', id: 'r1', on: true })
    runner.act({ type: 'routine-delete', id: 'r1' })
    assert.deepEqual(seen.filter(([event]) => event === 'routine-on').map(([, data]) => [data.bot, data.id, data.on]),
      [['desk', 'r1', false], ['desk', 'r1', true]], '停了、开了各记一行')
    assert.deepEqual(seen.filter(([event]) => event === 'routine-delete').map(([, data]) => [data.bot, data.id]),
      [['desk', 'r1']], '删了记一行')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('侧栏里点「试一次」：调 runRoutineNow 马上按这条跑一期，记一行日志', () => {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-routinelog-'))
  ensureBotsHome(root)
  const seen = []
  const ran = []
  try {
    const runner = createRunner({
      root: () => root,
      model: () => ({ ok: true }),
      history: createHistory({ tasksDir: join(root, 'tasks'), newsDir: join(root, 'news'), botsDir: botsDir(root) }),
      bots: {
        list: () => listBots(root), get: (id) => getBot(root, id), current: () => 'desk', setCurrent: () => {},
        side: () => ({ made: [], given: [], routines: [] }),
        setRoutine: () => {}, removeRoutine: () => {},
        runRoutineNow: (botId, id) => { ran.push([botId, id]); return true },
      },
      log: (event, data) => seen.push([event, data]),
      runTask: () => ({ cancel() {}, done: Promise.resolve({ status: 'done' }) }),
    })
    runner.act({ type: 'routine-run', id: 'r1' })
    assert.deepEqual(ran, [['desk', 'r1']], '调了 runRoutineNow，只认现在看着的这个伙伴')
    assert.deepEqual(seen.filter(([event]) => event === 'routine-run').map(([, data]) => [data.bot, data.id]),
      [['desk', 'r1']], '点「试一次」记一行日志')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
