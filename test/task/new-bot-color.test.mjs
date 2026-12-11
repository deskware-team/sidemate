// 「＋」新建伙伴带颜色（12-10）：弹层里选的颜色跟名字一起交给 createBot；没带、不像颜色的不传，createBot 挑用得最少的。
// 真的 bot 文件夹、真的 createBot，runTask 用不到（只建不说话）。

import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRunner } from '../../app/task/run.mjs'
import { createHistory } from '../../app/task/history.mjs'
import { botsDir, createBot, ensureBotsHome, getBot, listBots } from '../../app/bots/index.mjs'
import { COLORS, pickColor } from '../../app/bots/colors.mjs'

function world() {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-new-bot-color-'))
  ensureBotsHome(root)
  let current = 'desk'
  const created = []
  const runner = createRunner({
    root: () => root,
    history: createHistory({ tasksDir: join(root, 'tasks'), newsDir: join(root, 'news'), botsDir: botsDir(root) }),
    bots: { list: () => listBots(root), get: (id) => getBot(root, id), current: () => current, setCurrent: (id) => { current = id }, create: (fields) => { created.push(fields); return createBot(root, fields) } },
    runTask: () => { throw new Error('只建伙伴，不该开工') },
  })
  return { root, runner, created }
}

test('新建伙伴：弹层里选的颜色跟名字一起给 createBot，建好的就是这个颜色、左边那排跟着', () => {
  const w = world()
  try {
    w.runner.act({ type: 'new-bot', name: '周报', color: COLORS.mei })
    assert.deepEqual(w.created, [{ name: '周报', color: COLORS.mei }])
    const me = w.runner.view().top.bots.find((one) => one.name === '周报')
    assert.equal(me.color, COLORS.mei)
    assert.equal(me.current, true, '建好就切过去')
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('新建伙伴：没带颜色、不是 #RRGGBB 的不往下传，createBot 照旧挑用得最少的（跟弹层默认选中的是同一个）', () => {
  const w = world()
  try {
    // 弹层默认选中的：照左边那排现在的颜色挑
    const pick = pickColor(w.runner.view().top.bots.map((one) => one.color))
    w.runner.act({ type: 'new-bot', name: '汇报' })
    w.runner.act({ type: 'new-bot', name: '纪要', color: 'red; background: url(x)' })
    assert.deepEqual(w.created, [{ name: '汇报' }, { name: '纪要' }])
    const rows = w.runner.view().top.bots
    assert.equal(rows.find((one) => one.name === '汇报').color, pick)
    assert.notEqual(rows.find((one) => one.name === '纪要').color, pick, '再建一个挑的是下一个用得最少的')
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})
