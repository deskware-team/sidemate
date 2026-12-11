// 权限申请：状态里那张权限卡、视图里的话和三个按钮、用户点了回给 dsh、小岛说「等你确认」。
// dsh 那头真的会不会来问、用户点了之后写不写得过，是 test/dsh/permission.test.mjs 的事。

import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRunner } from '../../app/task/run.mjs'
import { createTask, reduceTask, toTaskView } from '../../app/task/state.mjs'
import { t } from '../../app/copy/copy.mjs'

const delay = (ms) => new Promise((done) => setTimeout(done, ms))
const feed = (state, event) => reduceTask(state, event).state

async function until(predicate) {
  for (let i = 0; i < 400 && !predicate(); i += 1) await delay(5)
  assert.ok(predicate(), 'condition not reached')
}

const OUTSIDE = 'D:\\成品\\周报.docx'

// 一轮假活：dsh 那边来问一回权限，等着用户点
function harness(asked = { tool: 'write', target: OUTSIDE, outside: true }) {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-perm-'))
  const workspace = join(root, 'task-ws')
  const seen = { answered: [], pets: [], logs: [] }
  let ask = null
  const runner = createRunner({
    root: () => join(root, '桌伴'),
    model: () => ({ ok: true, apiKey: 'k', env: {}, patchTexts: [], model: { value: 'm', effort: null }, vendor: 'v', free: false }),
    extensions: ['.docx'],
    log: (event, data) => seen.logs.push([event, data]),
    onPet: (event) => seen.pets.push(event),
    prepareTask: () => ({ kind: 'files', workspace, copied: [], skipped: [], snapshot: [] }),
    finishTask: () => ({ snapshot: [], outputs: [] }),
    deliverOutput: () => ({ to: '', name: '', locked: false }),
    clearWorkspace: () => {},
    snapshotWorkspace: () => [],
    runTask: (options) => {
      ask = (id, decision) => {
        seen.answered.push([id, decision])
        return Promise.resolve({ ok: true, decision })
      }
      options.onEvent({ type: 'permission', taskId: options.taskId, at: 1, id: 'perm-1', ...asked })
      return {
        sessionId: 's1',
        cancel() {},
        answerPermission: ask,
        done: new Promise((resolve) => { setTimeout(() => resolve({ type: 'end', taskId: options.taskId, at: 3, status: 'done' }), 50) }),
      }
    },
  })
  return { runner, seen, ask: () => ask }
}

const permBlock = (state) => toTaskView(state).blocks.find((one) => one.kind === 'permission')
const permById = (state, id) => toTaskView(state).blocks.find((one) => one.kind === 'permission' && one.permission.id === id).permission

test('a dsh 来问权限：对话流里出一张卡，一句话说清是什么操作、哪个文件', () => {
  let s = createTask()
  s = feed(s, { type: 'send', text: '做完放到 D:\\成品', runId: 'r1' })
  s = feed(s, { type: 'permission', taskId: 'r1', id: 'perm-1', tool: 'write', target: OUTSIDE, outside: true })
  const block = permBlock(s)
  assert.ok(block, '没有权限卡')
  assert.equal(block.permission.id, 'perm-1')
  assert.equal(block.permission.text, `要写入「资料」外面的 ${OUTSIDE}`)
  // 按钮的字；「以后这类都允许」只有伙伴对话里能长期放行的卡上才有（主进程带来 grant，test/task/grants.test.mjs），
  // 下面那行小字跟着卡走。没带 grant 的（不是伙伴的对话）：只有允许一次、拒绝
  const labels = toTaskView(s).labels
  assert.equal(labels.permTitle, '要申请权限')
  assert.equal(labels.permOnce, '允许一次')
  assert.equal(labels.permKeep, '以后这类都允许')
  assert.equal(labels.permReject, '拒绝')
  assert.equal('permAlways' in labels, false, '旧的「这条对话都允许」不用了')
  assert.equal(block.permission.keep, null)
  s = feed(s, { type: 'permission', taskId: 'r1', id: 'perm-2', tool: 'write', target: OUTSIDE, outside: true, grant: { act: 'change', folder: 'D:\\成品' } })
  assert.deepEqual(permById(s, 'perm-2').keep, { note: '以后往「成品」里改文件不再问你，可以在右边「动态」里收回', full: 'D:\\成品' })
  // 写文件的卡上没有命令那一块
  assert.equal(block.permission.command, '')
})

test('b 任务文件夹里的文件不用问：卡上那句话不一样', () => {
  let s = createTask()
  s = feed(s, { type: 'send', text: '写个稿子', runId: 'r1' })
  s = feed(s, { type: 'permission', taskId: 'r1', id: 'perm-1', tool: 'edit', target: 'C:\\任务\\稿子.md', outside: false })
  assert.equal(permBlock(s).permission.text, '要修改「资料」里的 C:\\任务\\稿子.md')
})

test('c 用户点了：卡收掉', () => {
  let s = createTask()
  s = feed(s, { type: 'send', text: '写到外面', runId: 'r1' })
  s = feed(s, { type: 'permission', taskId: 'r1', id: 'perm-1', tool: 'write', target: OUTSIDE, outside: true })
  assert.ok(permBlock(s))
  s = feed(s, { type: 'permission-answered', taskId: 'r1', id: 'perm-1' })
  assert.equal(permBlock(s), undefined)
})

test('d 这一轮收场了：还没点的卡收掉', () => {
  let s = createTask()
  s = feed(s, { type: 'send', text: '写到外面', runId: 'r1' })
  s = feed(s, { type: 'permission', taskId: 'r1', id: 'perm-1', tool: 'write', target: OUTSIDE, outside: true })
  s = feed(s, { type: 'end', taskId: 'r1', status: 'cancelled' })
  assert.equal(permBlock(s), undefined)
})

test('e 任务窗上的钮：点了回给 dsh（允许一次 / 拒绝）；不是伙伴的对话没有「以后这类都允许」，硬点过来也只当允许一次', async () => {
  for (const [decision, sent] of [['once', 'once'], ['always', 'once'], ['reject', 'reject']]) {
    const { runner, seen } = harness()
    runner.act({ type: 'send', text: '做完放到 D:\\成品' })
    await until(() => runner.view().blocks.some((one) => one.kind === 'permission'))
    const block = runner.view().blocks.find((one) => one.kind === 'permission')
    assert.equal(block.permission.text, `要写入「资料」外面的 ${OUTSIDE}`)
    assert.equal(block.permission.keep, null, '不是伙伴的对话：不给长期放行')
    runner.act({ type: 'permission', id: block.permission.id, decision })
    await until(() => seen.answered.length > 0)
    assert.deepEqual(seen.answered, [['perm-1', sent]])
    // 点了以后卡收掉
    await until(() => !runner.view().blocks.some((one) => one.kind === 'permission'))
  }
})

test('f 小岛：有任务在等确认时说「等你确认」', async () => {
  const { runner, seen } = harness()
  runner.act({ type: 'send', text: '做完放到 D:\\成品' })
  await until(() => seen.pets.some((one) => one.type === 'confirm'))
  const pet = seen.pets.find((one) => one.type === 'confirm')
  assert.equal(pet.message, t('perm.wait'))
  assert.equal(pet.message, '等你确认')
})

test('g 任务窗在前台：用户正看着这条对话，小岛照常说「等你确认」，但不弹通知', async () => {
  const { runner, seen } = harness()
  runner.feed({ type: 'window', foreground: true })
  runner.act({ type: 'send', text: '做完放到 D:\\成品' })
  await until(() => runner.view().blocks.some((one) => one.kind === 'permission'))
  const pet = seen.pets.find((one) => one.type === 'confirm')
  assert.ok(pet, '小岛知道有任务在等确认')
  assert.equal(pet.notify, false, '不用弹系统通知')
})

test('h PowerShell 越权：认不出要做什么就说「要执行命令」，整段命令收在能展开的一块里，写共几行', () => {
  let s = createTask()
  s = feed(s, { type: 'send', text: '整理一下系统目录', runId: 'r1' })
  s = feed(s, {
    type: 'permission',
    taskId: 'r1',
    id: 'perm-2',
    tool: 'powershell',
    target: 'Get-ChildItem C:\\Windows\\System32',
    outside: false,
    justification: '看看系统目录里有哪些文件',
  })
  const perm = permBlock(s).permission
  assert.equal(perm.text, '要执行命令')
  assert.equal(perm.reason, '模型给的理由：看看系统目录里有哪些文件')
  assert.equal(perm.command, 'Get-ChildItem C:\\Windows\\System32')
  assert.equal(perm.more, '查看命令（共 1 行）')
  // 没有理由就不显示第二行
  s = feed(s, { type: 'permission', taskId: 'r1', id: 'perm-3', tool: 'powershell', target: 'whoami' })
  assert.equal(permById(s, 'perm-3').reason, '')
})

test('j 卡上先写人话：删任务文件夹外的文件写「删除 路径」，运行安装程序写「运行 程序名」，几个文件写「等 N 个」；整段命令都在', () => {
  const decoy = 'C:\\deskware\\work\\tmp\\deeptest\\flow\\fixtures\\outside\\要删的文件.txt'
  const command = `$p = '${decoy}'; Remove-Item -LiteralPath $p -Force -ErrorAction Stop; "removed"`
  let s = createTask()
  s = feed(s, { type: 'send', text: '把那个文件删掉', runId: 'r1' })
  s = feed(s, { type: 'permission', taskId: 'r1', id: 'perm-6', tool: 'pwsh', target: command, act: 'delete', files: [decoy] })
  let perm = permById(s, 'perm-6')
  // 路径太长从中间省，头和文件名留着；原文在命令那一块里
  assert.equal(perm.text, '删除 C:\\ … \\flow\\fixtures\\outside\\要删的文件.txt')
  assert.equal(perm.command, command)
  const install = ['$ws = (Get-Location).Path', "Start-Process -FilePath $out -ArgumentList '/quiet' -Wait", '"ok"'].join('\r\n')
  s = feed(s, { type: 'permission', taskId: 'r1', id: 'perm-7', tool: 'pwsh', target: install, act: 'run', files: ['python-3.13.17-amd64.exe'], justification: '安装 Python 3.13' })
  perm = permById(s, 'perm-7')
  assert.equal(perm.text, '运行 python-3.13.17-amd64.exe')
  assert.equal(perm.reason, '模型给的理由：安装 Python 3.13')
  assert.equal(perm.more, '查看命令（共 3 行）')
  assert.equal(perm.command, install)
  s = feed(s, { type: 'permission', taskId: 'r1', id: 'perm-8', tool: 'pwsh', target: 'Copy-Item a D:\\x\\a.md; Copy-Item b D:\\x\\b.md', act: 'change', files: ['D:\\x\\a.md', 'D:\\x\\b.md'] })
  assert.equal(permById(s, 'perm-8').text, '改动 D:\\x\\a.md 等 2 个文件')
  // 形状不对的不认
  s = feed(s, { type: 'permission', taskId: 'r1', id: 'perm-9', tool: 'pwsh', target: 'x', act: 'format', files: 'C:\\' })
  assert.equal(permById(s, 'perm-9').text, '要执行命令')
})

test('k 卡的画法：命令收在 details 里（摘要写共几行），展开后的那块限高、自己滚，长命令撑不爆任务窗；能长期放行的才有第二个钮和下面一行小字（悬停看全路径）', () => {
  const card = readFileSync(new URL('../../app/task/permission-card.mjs', import.meta.url), 'utf8')
  const css = readFileSync(new URL('../../app/task/task.css', import.meta.url), 'utf8')
  assert.match(card, /createElement\('details'\)/)
  assert.match(card, /createElement\('summary'\)/)
  assert.match(card, /summary\.textContent = one\.more/)
  assert.match(card, /createElement\('pre'\)/)
  assert.match(card, /pre\.textContent = one\.command/)
  assert.match(card, /if \(one\.keep\) add\(labels\.permKeep, 'always', 'always'\)/)
  assert.match(card, /note\.textContent = one\.keep\.note/)
  assert.match(card, /note\.title = one\.keep\.full/)
  assert.doesNotMatch(card, /permAlways/)
  // 照放行过的自动放行了：对话里那行很淡的小字
  assert.match(css, /\.note\.quiet \{ font-size: 12px; line-height: 18px; color: var\(--ink-faint\); \}/)
  const pre = /\.perm pre \{([^}]*)\}/.exec(css)
  assert.ok(pre, '权限卡里的命令块没有样式')
  assert.match(pre[1], /max-height:/)
  assert.match(pre[1], /overflow: auto/)
  assert.match(pre[1], /white-space: pre-wrap/)
  assert.match(pre[1], /word-break: break-all/)
})

test('i 改文件的工具：apply_patch 归到「要修改」，说清在任务文件夹里还是外头', () => {
  let s = createTask()
  s = feed(s, { type: 'send', text: '改一下稿子', runId: 'r1' })
  s = feed(s, { type: 'permission', taskId: 'r1', id: 'perm-4', tool: 'apply_patch', target: '稿子.md', outside: false })
  assert.equal(permById(s, 'perm-4').text, '要修改「资料」里的 稿子.md')
  s = feed(s, { type: 'permission', taskId: 'r1', id: 'perm-5', tool: 'str_replace_editor', target: OUTSIDE, outside: true })
  assert.equal(permById(s, 'perm-5').text, `要修改「资料」外面的 ${OUTSIDE}`)
})

test('l 主进程那头：dsh 报来的人话（做什么、哪几个文件）一路带到卡上', async () => {
  const command = "Remove-Item -LiteralPath 'D:\\桌面\\旧报表.xlsx'"
  const { runner } = harness({ tool: 'pwsh', target: command, outside: false, act: 'delete', files: ['D:\\桌面\\旧报表.xlsx'], justification: '用户让删掉' })
  runner.act({ type: 'send', text: '把桌面上的旧报表删了' })
  await until(() => runner.view().blocks.some((one) => one.kind === 'permission'))
  const perm = runner.view().blocks.find((one) => one.kind === 'permission').permission
  assert.equal(perm.text, '删除 D:\\桌面\\旧报表.xlsx')
  assert.equal(perm.command, command)
  assert.equal(perm.more, '查看命令（共 1 行）')
})
