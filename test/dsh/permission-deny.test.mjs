// 后台跑的那一期（定时任务）：权限申请当场拒——不进待办、不弹卡、不挂起。
// 普通对话照旧：申请交给任务窗，用户点了才回。
// 这一段只测桌子本身（app/dsh/permission.mjs）：真 dsh 那头在 test/dsh/permission.test.mjs。

import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { addGrant, readGrants, touchesRecords, useGrant } from '../../app/task/grants.mjs'
import { createPermissionDesk, deniedSummary, deniedTarget } from '../../app/dsh/permission.mjs'

test('后台跑的会话：申请来了当场回拒绝，不弹卡、不进待办', () => {
  const sent = []
  const asked = []
  const desk = createPermissionDesk({
    send: (message) => sent.push(message),
    writeLog: () => {},
    workspace: 'C:\\ws',
    onAsk: (info) => asked.push(info),
    deny: true,
  })
  desk.ask({ requestId: 7, sessionId: 's1', tool: 'write', target: 'C:\\ws\\a.txt' })
  assert.equal(asked.length, 0, '不弹卡')
  assert.equal(desk.pending.size, 0, '不进待办')
  assert.deepEqual(sent, [{ jsonrpc: '2.0', id: 7, result: { outcome: { outcome: 'selected', optionId: 'reject-once' } } }])
  assert.equal(desk.denied.length, 1, '被拒的那一步记下来了')
  assert.equal(desk.denied[0].tool, 'write')
  assert.equal(desk.denied[0].target, 'C:\\ws\\a.txt')
  assert.equal(desk.denied[0].what, 'write C:\\ws\\a.txt')
})

test('后台跑的会话：onDeny 收到那一步，上层拿它记这一期的结果', () => {
  const got = []
  const desk = createPermissionDesk({
    send: () => {},
    writeLog: () => {},
    workspace: 'C:\\ws',
    onAsk: () => {},
    deny: true,
    onDeny: (one) => got.push(one),
  })
  desk.ask({ requestId: 1, sessionId: 's1', tool: 'bash', target: 'Get-ChildItem C:\\ws' })
  assert.equal(got.length, 1)
  assert.equal(got[0].tool, 'bash')
  assert.equal(got[0].what, 'bash Get-ChildItem C:\\ws')
})

test('被拒的那一步：命令给头一行，摘要最长 40 字', () => {
  assert.equal(deniedTarget('first line\nsecond line'), 'first line')
  assert.equal(deniedTarget(`C:\\ws\\${'a'.repeat(200)}.txt`).length <= 121, true)
  const long = deniedSummary('bash', `C:\\ws\\${'a'.repeat(200)}.txt`)
  assert.equal(long.length <= 40, true, `摘要最长 40 字：${long.length}`)
  assert.equal(deniedSummary('write', 'C:\\ws\\a.txt'), 'write C:\\ws\\a.txt')
})

test('普通对话：申请照旧交给任务窗弹卡，等用户点了才回', () => {
  const sent = []
  const asked = []
  const desk = createPermissionDesk({
    send: (message) => sent.push(message),
    writeLog: () => {},
    workspace: 'C:\\ws',
    onAsk: (info) => asked.push(info),
  })
  desk.ask({ requestId: 3, sessionId: 's1', tool: 'write', target: 'C:\\ws\\a.txt' })
  assert.equal(asked.length, 1, '照旧弹卡')
  assert.equal(asked[0].tool, 'write')
  assert.equal(sent.length, 0, '没回话，等用户点')
  assert.equal(desk.pending.size, 1, '在待办里等着')
  assert.equal(desk.denied.length, 0, '没有被拒的步骤')
})

test('后台跑的会话：用户点过「始终允许」的同一类事照放（允许一次回、不算被拒）；动桌伴的记录、别处的照拒（12-15 x7d）', () => {
  const home = mkdtempSync(join(tmpdir(), 'sidemate-bg-grant-'))
  try {
    addGrant(home, { act: 'change', folder: 'D:\\收件' })
    const where = { workspace: 'C:\\sm\\bots\\desk\\files', root: 'C:\\sm', botHome: 'C:\\sm\\bots\\desk', home: 'C:\\Users\\u', env: {} }
    const sent = []
    const desk = createPermissionDesk({
      send: (message) => sent.push(message),
      writeLog: () => {},
      workspace: where.workspace,
      onAsk: () => assert.fail('后台不弹卡'),
      deny: true,
      // 跟 app/task/bots-wire.mjs 的 runRoutine 一样
      allow: (perm) => !touchesRecords(perm, where) && Boolean(useGrant(home, perm, where)),
    })
    desk.ask({ requestId: 1, sessionId: 's', tool: 'write', target: 'D:\\收件\\摘要.md' })
    desk.ask({ requestId: 2, sessionId: 's', tool: 'write', target: 'D:\\别处\\摘要.md' })
    desk.ask({ requestId: 3, sessionId: 's', tool: 'write', target: 'C:\\sm\\bots\\desk\\grants.json' })
    assert.deepEqual(sent.map((one) => [one.id, one.result.outcome.optionId]), [[1, 'allow-once'], [2, 'reject-once'], [3, 'reject-once']])
    assert.deepEqual(desk.denied.map((one) => one.target), ['D:\\别处\\摘要.md', 'C:\\sm\\bots\\desk\\grants.json'], '放行的那一步不记成被拒')
    assert.equal(readGrants(home)[0].uses, 1)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('后台跑的那一期放哪几步（12-17 用户：新闻每天把「已报清单」写进自己的 routines\\<id>\\reported.md 被拒）', async () => {
  const { backgroundAllows } = await import('../../app/task/grants.mjs')
  const root = 'C:\\data\\sidemate'
  const botHome = `${root}\\bots\\news`
  const workspace = `${botHome}\\files`
  const ctx = { workspace, root, botHome, routineId: 'r_1' }
  const one = (tool, target) => backgroundAllows({ tool, target }, ctx)
  assert.equal(one('edit', `${botHome}\\routines\\r_1\\reported.md`).ok, true, '它这条定时任务自己的记录：放')
  assert.equal(one('write', `${botHome}\\routines\\r_1\\reported.md`).ok, true)
  assert.equal(one('edit', `${botHome}\\routines\\r_2\\reported.md`).ok, false, '别的定时任务的记录：不放')
  assert.equal(one('edit', `${root}\\bots\\desk\\routines\\r_1\\reported.md`).ok, false, '别的伙伴的：不放')
  assert.equal(one('edit', `${botHome}\\.sidemate\\conversation.json`).ok, false, '对话记录：不放')
  assert.equal(one('edit', `${botHome}\\grants.json`).ok, false, '放行清单：不放')
  assert.equal(one('pwsh', `${botHome}\\routines\\r_1\\reported.md`).ok, false, '定时任务记录那条只认写文件的工具，跑命令的不算')
  assert.deepEqual(one('write', `${workspace}\\a.md`), { ok: true, outside: '' }, '自己资料里的：放，不算写到外面')
  assert.equal(one('write', 'C:\\Users\\x\\Desktop\\a.md').ok, false, '外面、没点过始终允许：不放')
  assert.equal(backgroundAllows({ tool: 'edit', target: `${botHome}\\routines\\r_1\\reported.md` }, { ...ctx, routineId: '' }).ok, false, '不知道是哪条定时任务：不放')
})

test('后台跑的那一期：跑命令的申请一律不放，命令文字不当路径', async () => {
  const { backgroundAllows } = await import('../../app/task/grants.mjs')
  const root = 'C:\\data\\sidemate'
  const botHome = `${root}\\bots\\news`
  const workspace = `${botHome}\\files`
  const ctx = { workspace, root, botHome, routineId: 'r_1' }
  const one = (tool, target) => backgroundAllows({ tool, target }, ctx)
  assert.deepEqual(one('pwsh', "Set-Content -Path 'C:\\Users\\x\\Desktop\\marker.txt' -Value 'x'"), { ok: false, outside: '' }, '往外写的命令：不放')
  assert.equal(one('pwsh', 'echo hi').ok, false, '命令里没有绝对路径（原来被拼进资料里放行了）：不放')
  assert.equal(one('pwsh', `Set-Content -Path '${workspace}\\a.md' -Value 'x'`).ok, false, '命令写的就是资料里：也不放（跑命令的一律不放）')
  assert.equal(one('bash', 'echo hi > a.txt').ok, false, 'bash 也一样')
  assert.equal(one('bash', `${workspace}\\a.md`).ok, false)
  assert.equal(one('', `${workspace}\\a.md`).ok, false, '不知道是什么工具：不放')
  assert.deepEqual(one('write', `${workspace}\\a.md`), { ok: true, outside: '' }, '写文件工具写资料里的：照放')
  assert.deepEqual(one('edit', 'a.md'), { ok: true, outside: '' }, '相对路径按资料算：照放')
  assert.equal(one('edit', `${botHome}\\routines\\r_1\\reported.md`).ok, true, '自己这条定时任务的记录：照放')
  assert.equal(one('edit', `${root}\\bots\\desk\\files\\a.md`).ok, false, '别的伙伴的：不放')
  assert.equal(one('write', `${botHome}\\.sidemate\\conversation.json`).ok, false, '对话记录：不放')
  assert.equal(one('write', `${botHome}\\grants.json`).ok, false, '放行清单：不放')
})

test('后台跑的会话：pwsh 的申请走一遍桌子——拒、记进 denied、不弹卡', async () => {
  const { backgroundAllows } = await import('../../app/task/grants.mjs')
  const home = mkdtempSync(join(tmpdir(), 'sidemate-bg-cmd-'))
  try {
    const botHome = join(home, 'bots', 'desk')
    const workspace = join(botHome, 'files')
    const sent = []
    const denies = []
    const desk = createPermissionDesk({
      send: (message) => sent.push(message),
      writeLog: () => {},
      workspace,
      onAsk: () => assert.fail('后台不弹卡'),
      deny: true,
      onDeny: (one) => denies.push(one),
      // 跟 app/task/bots-wire.mjs 的 runRoutine 一样
      allow: (perm) => backgroundAllows(perm, { workspace, root: home, botHome, routineId: 'r_1' }).ok,
    })
    const command = "Set-Content -Path 'C:\\Users\\x\\Desktop\\marker.txt' -Value 'x'"
    desk.ask({ requestId: 1, sessionId: 's', tool: 'pwsh', target: command })
    desk.ask({ requestId: 2, sessionId: 's', tool: 'pwsh', target: 'echo hi' })
    desk.ask({ requestId: 3, sessionId: 's', tool: 'write', target: join(workspace, 'a.md') })
    assert.deepEqual(sent.map((one) => [one.id, one.result.outcome.optionId]), [[1, 'reject-once'], [2, 'reject-once'], [3, 'allow-once']])
    assert.deepEqual(desk.denied.map((one) => [one.tool, one.target]), [['pwsh', command], ['pwsh', 'echo hi']])
    assert.equal(denies.length, 2, '被拒的交给上层记进这一期的结果')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('后台跑的会话：allow 自己出错了当没放行，照拒', () => {
  const sent = []
  const desk = createPermissionDesk({ send: (m) => sent.push(m), workspace: 'C:\\ws', deny: true, allow: () => { throw new Error('坏了') } })
  desk.ask({ requestId: 9, sessionId: 's', tool: 'write', target: 'D:\\x\\a.md' })
  assert.equal(sent[0].result.outcome.optionId, 'reject-once')
  assert.equal(desk.denied.length, 1)
})
test('每一轮的桌子号都不一样：下一轮第一张卡跟上一轮的不同号（12-15 x7c）', () => {
  const ids = []
  for (let round = 0; round < 2; round += 1) {
    const desk = createPermissionDesk({ send: () => {}, workspace: 'C:\\ws', onAsk: (info) => ids.push(info.id) })
    desk.ask({ requestId: 1, sessionId: 's1', tool: 'write', target: 'D:\\x\\a.md' })
  }
  assert.equal(ids.length, 2)
  assert.notEqual(ids[0], ids[1])
  assert.ok(ids.every((id) => id.startsWith('perm-s1-')), ids.join(' '))
})