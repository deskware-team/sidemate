// 升级前（beta.1、0.4）留下的老卡：记录里只有 files、没有 cards。升级后第一次写记录时定格（位置 + 老位置里最后一版），
// 重开时挂在升级前最后一轮、改过的那份照样能开当时那一版，不跟新卡比路径去重（12-10 升级测试 P2-1）

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { conversationFile, createHistory } from '../../app/task/history.mjs'
import { restoreState } from '../../app/task/history-open.mjs'
import { toTaskView } from '../../app/task/state.mjs'

test('beta.1 的老卡：升级后接着改同一份、再做一份新的，重开时老卡还在原来那一轮、改过的那份开当时那一版', () => {
  const lab = mkdtempSync(join(tmpdir(), 'history-legacy-'))
  try {
    const tasks = join(lab, 'tasks')
    const task = join(tasks, '20261208120000')
    mkdirSync(join(task, '.sidemate'), { recursive: true })
    // beta.1 留下的：两轮对话，做了两份文件；老位置里留着第 1、2 轮的版本
    const notice = join(task, '团建通知.docx')
    const plan = join(task, '工作要点.docx')
    writeFileSync(notice, 'v3')
    writeFileSync(plan, 'p1')
    for (const [round, file, body] of [[1, '团建通知.docx', 'v1'], [2, '团建通知.docx', 'v2'], [2, '工作要点.docx', 'p1']]) {
      mkdirSync(join(task, '.sidemate', 'versions', String(round)), { recursive: true })
      writeFileSync(join(task, '.sidemate', 'versions', String(round), file), body)
    }
    writeFileSync(conversationFile(task), JSON.stringify({
      id: task, title: '团建', kind: 'task', startedAt: 1, updatedAt: 2,
      messages: [
        { role: 'me', text: '写团建通知', at: 1 }, { role: 'it', text: '写好了', at: 2 },
        { role: 'me', text: '再列工作要点', at: 3 }, { role: 'it', text: '列好了', at: 4 },
      ],
      files: [{ name: '团建通知.docx', path: notice }, { name: '工作要点.docx', path: plan }],
    }))
    const history = createHistory({ tasksDir: tasks, newsDir: join(lab, 'news') })
    // 升级后：改团建通知（同一个路径出新卡），又做一份新的
    history.say(task, 'me', '团建改到周六')
    history.say(task, 'it', '改好了')
    history.addFile(task, { name: '团建通知.docx', path: notice, keep: '', kind: 'changed' })
    history.say(task, 'me', '再写个会议安排')
    history.say(task, 'it', '写好了')
    const meeting = join(task, '会议安排.docx')
    writeFileSync(meeting, 'm1')
    history.addFile(task, { name: '会议安排.docx', path: meeting })
    const state = restoreState(history.get(task))
    const cards = state.cards.map((one) => [one.name, one.round, one.keep || ''])
    // 老卡两张都在，挂在升级前最后一轮（第 2 轮）；改过的那份带着老位置里最后一版（第 2 轮那份）
    assert.deepEqual(cards.filter((one) => one[1] === 2).map((one) => one[0]).sort(), ['团建通知.docx', '工作要点.docx'].sort())
    assert.equal(cards.find((one) => one[0] === '团建通知.docx' && one[1] === 2)[2], join(task, '.sidemate', 'versions', '2', '团建通知.docx'))
    // 新卡各在自己那一轮
    assert.deepEqual(cards.filter((one) => one[1] === 3).map((one) => one[0]), ['团建通知.docx'])
    assert.deepEqual(cards.filter((one) => one[1] === 4).map((one) => one[0]), ['会议安排.docx'])
    // 画出来：第 2 轮那张团建通知是「历史版本」，开的是当时那一版
    const view = toTaskView(state, { exists: () => true })
    const old = view.blocks.filter((one) => one.kind === 'card').map((one) => one.card).find((one) => one.name === '团建通知.docx' && one.older)
    assert.ok(old, '老卡标历史版本')
    assert.equal(old.path, join(task, '.sidemate', 'versions', '2', '团建通知.docx'))
  } finally {
    rmSync(lab, { recursive: true, force: true })
  }
})
