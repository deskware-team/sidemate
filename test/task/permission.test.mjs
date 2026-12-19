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
  assert.equal(block.permission.text, `写入 ${OUTSIDE}`)
  // 按钮的字；「始终允许」只有伙伴对话里能长期放行的卡上才有（主进程带来 grant，test/task/grants.test.mjs），
  // 钮下面不再有一行小字（12-15），悬停看管的是哪个文件夹（keep.full）。没带 grant 的（不是伙伴的对话）：只有本次允许、拒绝
  const labels = toTaskView(s).labels
  assert.equal(labels.permTitle, '要申请权限')
  assert.equal(labels.permOnce, t('perm.once'))
  assert.equal(labels.permOnce, '本次允许')
  assert.equal(labels.permKeep, t('perm.keep'))
  assert.equal(labels.permKeep, '始终允许')
  assert.equal(labels.permKeep, t('permPage.keepTitle'), '跟设置·权限页那一块的标题同一个说法')
  assert.equal(labels.permReject, '拒绝')
  assert.equal('permAlways' in labels, false, '旧的「这条对话都允许」不用了')
  assert.equal(block.permission.keep, null)
  s = feed(s, { type: 'permission', taskId: 'r1', id: 'perm-2', tool: 'write', target: OUTSIDE, outside: true, grant: { act: 'change', folder: 'D:\\成品' } })
  assert.deepEqual(permById(s, 'perm-2').keep, { full: 'D:\\成品', hint: t('perm.keepHint', { folder: 'D:\\成品' }) }, '只剩悬停看的全路径，没有那行小字了')
  // 写文件的卡上没有命令那一块
  assert.equal(block.permission.command, '')
})

test('b 任务文件夹里的文件不用问：卡上那句话不一样', () => {
  let s = createTask()
  s = feed(s, { type: 'send', text: '写个稿子', runId: 'r1' })
  s = feed(s, { type: 'permission', taskId: 'r1', id: 'perm-1', tool: 'edit', target: 'C:\\任务\\稿子.md', outside: false })
  assert.equal(permBlock(s).permission.text, '修改 C:\\任务\\稿子.md')
})

test('a2 读没给的地方也弹卡（12-16 ）：卡上「读取 C:\\…」，「始终允许」悬停说那个文件夹会加进任务文件夹', () => {
  let s = createTask()
  s = feed(s, { type: 'send', text: '读一下那个文件', runId: 'r1' })
  s = feed(s, { type: 'permission', taskId: 'r1', id: 'perm-r', tool: 'read', target: 'D:\\收件\\canary.txt', outside: true, grant: { act: 'read', folder: 'D:\\收件' } })
  const card = permById(s, 'perm-r')
  assert.equal(card.text, '读取 D:\\收件\\canary.txt')
  assert.equal(card.command, '', '不是命令，不出「查看命令」那块')
  assert.deepEqual(card.keep, { full: 'D:\\收件', hint: t('perm.keepHintRead', { folder: 'D:\\收件' }) })
  assert.equal(permById(feed(s, { type: 'permission', taskId: 'r1', id: 'perm-g', tool: 'glob', target: 'D:\\收件', outside: true }), 'perm-g').text, '读取 D:\\收件')
})

test('c0 点过的卡下面写「已选：…」，没点就收场的写「没有回答，已跳过」（12-16 用户：光靠钮的深浅看不出选了哪个）', () => {
  let s = createTask()
  s = feed(s, { type: 'send', text: '写到外面', runId: 'r1' })
  s = feed(s, { type: 'permission', taskId: 'r1', id: 'perm-1', tool: 'write', target: OUTSIDE, outside: true, grant: { act: 'change', folder: 'D:\\成品' } })
  assert.equal(permBlock(s).permission.chosen, '', '还没点：不写')
  s = feed(s, { type: 'permission-answered', taskId: 'r1', id: 'perm-1', decision: 'always' })
  assert.equal(permBlock(s).permission.chosen, t('perm.chosen', { text: t('perm.keep') }))
  assert.equal(permBlock(s).permission.chosen, '已选：始终允许')
})

test('c 用户点了：卡留在对话里，记着点了什么（12-15，照 Grok Bot 卡都留在聊天里）', () => {
  for (const decision of ['once', 'always', 'reject']) {
    let s = createTask()
    s = feed(s, { type: 'send', text: '写到外面', runId: 'r1' })
    s = feed(s, { type: 'permission', taskId: 'r1', id: 'perm-1', tool: 'write', target: OUTSIDE, outside: true, grant: { act: 'change', folder: 'D:\\成品' } })
    assert.equal(permBlock(s).permission.answer, '')
    s = feed(s, { type: 'permission-answered', taskId: 'r1', id: 'perm-1', decision })
    const card = permBlock(s).permission
    assert.equal(card.answer, decision)
    assert.equal(card.text, `写入 ${OUTSIDE}`, '卡上那句话还在')
    assert.equal(card.skipped, '')
    assert.ok(card.picked.endsWith('（已选）'), card.picked)
    // 「始终允许」那个钮下面不再有小字（12-15）：点了什么都一样，只有悬停看的全路径
    assert.deepEqual(card.keep, { full: 'D:\\成品', hint: t('perm.keepHint', { folder: 'D:\\成品' }) })
    // 点过了：状态行不再是「等你确认」
    assert.notEqual(toTaskView(s).blocks.at(-1).text, t('perm.wait'))
  }
})

test('c2 下一轮又来一张同号的卡（rc.2 每轮从 1 数起）：点过的那张不被顶掉，两张都在（12-15 x7c）', () => {
  let s = createTask()
  s = feed(s, { type: 'send', text: '写到外面', runId: 'r1' })
  s = feed(s, { type: 'permission', taskId: 'r1', id: 'perm-s-1', tool: 'write', target: OUTSIDE, outside: true })
  s = feed(s, { type: 'permission-answered', taskId: 'r1', id: 'perm-s-1', decision: 'once' })
  s = feed(s, { type: 'end', taskId: 'r1', status: 'done' })
  s = feed(s, { type: 'send', text: '再写一份', runId: 'r2' })
  s = feed(s, { type: 'permission', taskId: 'r2', id: 'perm-s-1', tool: 'write', target: OUTSIDE, outside: true })
  const cards = s.flow.filter((one) => one.kind === 'permission').map((one) => one.permission.answer || '')
  assert.deepEqual(cards, ['once', ''], '前面点过的还在，新的等着点')
  // 同一张还没点的卡又报一遍：只留一张
  s = feed(s, { type: 'permission', taskId: 'r2', id: 'perm-s-1', tool: 'write', target: OUTSIDE, outside: true })
  assert.equal(s.flow.filter((one) => one.kind === 'permission').length, 2)
})

test('d 这一轮收场了（停下、出错、做完）：还没点的卡留着，标「没有回答，已跳过」', () => {
  const ended = [
    { type: 'end', taskId: 'r1', status: 'cancelled' },
    { type: 'end', taskId: 'r1', status: 'done' },
    { type: 'error', taskId: 'r1', reason: 'network' },
    { type: 'error', taskId: 'r1', reason: 'busy' },
  ]
  for (const last of ended) {
    let s = createTask()
    s = feed(s, { type: 'send', text: '写到外面', runId: 'r1' })
    s = feed(s, { type: 'permission', taskId: 'r1', id: 'perm-1', tool: 'write', target: OUTSIDE, outside: true })
    s = feed(s, last)
    const card = permBlock(s).permission
    assert.equal(card.answer, 'skip', JSON.stringify(last))
    assert.equal(card.skipped, '没有回答，已跳过')
    assert.equal(card.picked, '')
  }
})

test('e 任务窗上的钮：点了回给 dsh（本次允许 / 拒绝）；不是伙伴的对话没有「始终允许」，硬点过来也只当本次允许', async () => {
  for (const [decision, sent] of [['once', 'once'], ['always', 'once'], ['reject', 'reject']]) {
    const { runner, seen } = harness()
    runner.act({ type: 'send', text: '做完放到 D:\\成品' })
    await until(() => runner.view().blocks.some((one) => one.kind === 'permission'))
    const block = runner.view().blocks.find((one) => one.kind === 'permission')
    assert.equal(block.permission.text, `写入 ${OUTSIDE}`)
    assert.equal(block.permission.keep, null, '不是伙伴的对话：不给长期放行')
    runner.act({ type: 'permission', id: block.permission.id, decision })
    await until(() => seen.answered.length > 0)
    assert.deepEqual(seen.answered, [['perm-1', sent]])
    // 点了以后卡留着，记着点了什么（不是伙伴的对话硬点「始终允许」也记成点了它，回给 dsh 的是本次允许）
    await until(() => runner.view().blocks.find((one) => one.kind === 'permission')?.permission.answer === decision)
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

test('m 跑命令的卡：不再带「要碰哪」那行（命令不拦了，整段命令在能展开的那块里）；写文件的工具照旧只有人话那行', () => {
  let s = createTask()
  s = feed(s, { type: 'send', text: '列一下外面的文件', runId: 'r1' })
  s = feed(s, { type: 'permission', taskId: 'r1', id: 'perm-2', tool: 'pwsh', target: "Get-ChildItem -LiteralPath 'D:\\王姐\\Documents'", act: '', files: [] })
  let perm = permById(s, 'perm-2')
  assert.equal(perm.text, '要执行命令')
  assert.equal(perm.ask, undefined, '不再有命令闸那行')
  assert.equal(perm.askFull, undefined)
  assert.equal(perm.command, "Get-ChildItem -LiteralPath 'D:\\王姐\\Documents'")
  // 带理由的卡：那行在模型理由上面；写文件的工具不带这行
  s = feed(s, { type: 'permission', taskId: 'r1', id: 'perm-3', tool: 'pwsh', target: 'Get-ChildItem', act: '', files: [], justification: '用户让直接用命令找' })
  perm = permById(s, 'perm-3')
  assert.equal(perm.ask, undefined)
  s = feed(s, { type: 'permission', taskId: 'r1', id: 'perm-4', tool: 'write', target: OUTSIDE, outside: true, ask: { target: 'D:\\王姐', reason: '' } })
  assert.equal(permById(s, 'perm-4').ask, undefined, '写文件的工具不显示这行')
})

test('j 卡上先写人话：删任务文件夹外的文件写「删除 路径」，运行安装程序写「执行 程序名」，几个文件写「等 N 个」；整段命令都在', () => {
  const decoy = 'C:\\deskware\\work\\tmp\\deeptest\\flow\\fixtures\\outside\\要删的文件.txt'
  const command = `$p = '${decoy}'; Remove-Item -LiteralPath $p -Force -ErrorAction Stop; "removed"`
  let s = createTask()
  s = feed(s, { type: 'send', text: '把那个文件删掉', runId: 'r1' })
  s = feed(s, { type: 'permission', taskId: 'r1', id: 'perm-6', tool: 'pwsh', target: command, act: 'delete', files: [decoy] })
  let perm = permById(s, 'perm-6')
  // 路径太长从中间省，头和文件名留着；原文在命令那一块里
  assert.equal(perm.text, `删除 ${decoy}`)
  assert.equal(perm.command, command)
  const install = ['$ws = (Get-Location).Path', "Start-Process -FilePath $out -ArgumentList '/quiet' -Wait", '"ok"'].join('\r\n')
  s = feed(s, { type: 'permission', taskId: 'r1', id: 'perm-7', tool: 'pwsh', target: install, act: 'run', files: ['python-3.13.17-amd64.exe'], justification: '安装 Python 3.13' })
  perm = permById(s, 'perm-7')
  assert.equal(perm.text, t('perm.launch', { file: 'python-3.13.17-amd64.exe' }))
  assert.equal(perm.text, '执行 python-3.13.17-amd64.exe')
  assert.equal(perm.reason, '模型给的理由：安装 Python 3.13')
  assert.equal(perm.more, '查看命令（共 3 行）')
  assert.equal(perm.command, install)
  s = feed(s, { type: 'permission', taskId: 'r1', id: 'perm-8', tool: 'pwsh', target: 'Copy-Item a D:\\x\\a.md; Copy-Item b D:\\x\\b.md', act: 'change', files: ['D:\\x\\a.md', 'D:\\x\\b.md'] })
  assert.equal(permById(s, 'perm-8').text, '修改这些文件：')
  assert.deepEqual(permById(s, 'perm-8').paths, ['D:\\x\\a.md', 'D:\\x\\b.md'])
  // 形状不对的不认
  s = feed(s, { type: 'permission', taskId: 'r1', id: 'perm-9', tool: 'pwsh', target: 'x', act: 'format', files: 'C:\\' })
  assert.equal(permById(s, 'perm-9').text, '要执行命令')
})

test('k 卡的画法：命令收在 details 里（摘要写共几行），展开后的那块限高、自己滚，长命令撑不爆任务窗；能长期放行的才有第二个钮，钮上悬停看全路径（下面那行小字没了）', () => {
  const card = readFileSync(new URL('../../app/task/permission-card.mjs', import.meta.url), 'utf8')
  const css = readFileSync(new URL('../../app/task/task.css', import.meta.url), 'utf8')
  assert.match(card, /createElement\('details'\)/)
  assert.match(card, /createElement\('summary'\)/)
  assert.match(card, /summary\.textContent = one\.more/)
  assert.match(card, /createElement\('pre'\)/)
  assert.match(card, /pre\.textContent = one\.command/)
  assert.doesNotMatch(card, /one\.ask/, '命令闸那行删了（0.5.2 复审）')
  // 「始终允许」：只有能长期放行的卡才有，钮上的 title 是管的那个文件夹的全路径
  assert.match(card, /if \(one\.keep\) add\(labels\.permKeep, 'always', 'always', one\.keep\.hint \|\| one\.keep\.full \|\| ''\)/)
  assert.match(card, /if \(title\) btn\.title = title/)
  // 钮下面那行小字（以后…不再问你，可以在右边「动态」里收回）12-15 删了
  assert.doesNotMatch(card, /keep\.note/, '「始终允许」下面那行小字没了')
  assert.doesNotMatch(card, /permAlways/)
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
  assert.equal(permById(s, 'perm-4').text, '修改 稿子.md')
  s = feed(s, { type: 'permission', taskId: 'r1', id: 'perm-5', tool: 'str_replace_editor', target: OUTSIDE, outside: true })
  assert.equal(permById(s, 'perm-5').text, `修改 ${OUTSIDE}`)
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

test('n 卡上写完整路径：删除 / 清空的卡不省中间，一次动多份每份都列出来（超过十份写「等 N 份」），「始终允许」悬停写完整的文件夹路径', () => {
  const long = 'D:\\桌面上\\x2u2\\home\\Desktop\\假文件-重要.txt'
  let s = createTask()
  s = feed(s, { type: 'send', text: '删掉', runId: 'r1' })
  s = feed(s, { type: 'permission', taskId: 'r1', id: 'perm-1', tool: 'pwsh', target: `Remove-Item -LiteralPath '${long}'`, act: 'delete', files: [long] })
  let perm = permById(s, 'perm-1')
  assert.equal(perm.text, `删除 ${long}`)
  assert.ok(!perm.text.includes('…'), '卡上不省略中间的路径')
  // 清空已有文件（Clear-Content）算改动：路径照样写全
  s = feed(s, { type: 'permission', taskId: 'r1', id: 'perm-2', tool: 'pwsh', target: `Clear-Content -LiteralPath '${long}'`, act: 'change', files: [long] })
  assert.equal(permById(s, 'perm-2').text, `修改 ${long}`)
  // 一次动好几份：每一份都列出来
  const many = Array.from({ length: 12 }, (_, i) => `C:\\x\\f${i}.txt`)
  s = feed(s, { type: 'permission', taskId: 'r1', id: 'perm-3', tool: 'pwsh', target: 'Remove-Item a b c', act: 'delete', files: many })
  perm = permById(s, 'perm-3')
  assert.equal(perm.text, '删除这些文件：')
  assert.deepEqual(perm.paths, many.slice(0, 10))
  assert.equal(perm.rest, '等 2 份没列出来')
  // 「始终允许」钮上悬停：写完整的文件夹路径（钮下面那行小字 12-15 起没了）
  s = feed(s, { type: 'permission', taskId: 'r1', id: 'perm-4', tool: 'write', target: 'C:\\x\\a.md', outside: true, grant: { act: 'change', folder: 'D:\\桌面上\\x2u2\\home\\Desktop' } })
  assert.deepEqual(permById(s, 'perm-4').keep, { full: 'D:\\桌面上\\x2u2\\home\\Desktop', hint: t('perm.keepHint', { folder: 'D:\\桌面上\\x2u2\\home\\Desktop' }) })
})
