// 伙伴的长期放行（12-10 定，照 OpenClaw）：权限卡上「以后这类都允许」记一条「同一类事、同一个文件夹 / 程序」，
// 记在伙伴目录的 grants.json；以后同类的申请不弹卡、自动当允许一次回、uses + 1、对话里一行淡字；侧栏「动态」里能收回。
// 纯函数直接测；会话那头用真的伙伴文件夹 + 假 runTask（dsh 那头回什么是 test/dsh/permission*.test.mjs 的事）。

import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GRANTS_FILE, ONCE_FILE, ONCE_MAX, addGrant, forgetOnce, grantScope, grantWhat, keepOnce, noteAnswer, noteOnce, readGrants, readOnce, revokeGrant, touchesRecords, useGrant } from '../../app/task/grants.mjs'
import { permissionAct } from '../../app/settings/permissions.mjs'
import { sideView } from '../../app/task/side-view.mjs'
import { createRunner } from '../../app/task/run.mjs'
import { createHistory } from '../../app/task/history.mjs'
import { copyMaterials, prepareBot } from '../../app/workspace/index.mjs'
import { botDir, botsDir, ensureBotsHome, getBot, listBots } from '../../app/bots/index.mjs'
import { t } from '../../app/copy/copy.mjs'

const delay = (ms) => new Promise((done) => setTimeout(done, ms))
async function until(predicate) {
  for (let i = 0; i < 400 && !predicate(); i += 1) await delay(5)
  assert.ok(predicate(), 'condition not reached')
}

// 一台假的电脑：系统目录、用户目录、桌伴的数据根都写死，结果不看跑测试的这台机器
const ENV = { SystemRoot: 'C:\\Windows', ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)', ProgramData: 'C:\\ProgramData' }
const WHERE = { workspace: 'C:\\sm\\bots\\desk\\files', root: 'C:\\sm', home: 'C:\\Users\\u', env: ENV }
const write = (target) => ({ tool: 'write', target, outside: true })
const pwsh = (target, act, files, program) => ({ tool: 'pwsh', target, act, files, ...(program ? { program } : {}) })

test('能不能长期放行：写文件的工具往外写给文件夹；命令只认简单的一句改文件 / 起程序；删东西、认不出的不给', () => {
  assert.deepEqual(grantScope(write('D:\\成品\\周报.docx'), WHERE), { act: 'change', folder: 'D:\\成品' })
  assert.deepEqual(grantScope({ tool: 'edit', target: '..\\..\\..\\..\\成品\\a.md', outside: true }, { ...WHERE, workspace: 'D:\\ws\\a\\b\\c' }), { act: 'change', folder: 'D:\\成品' }, '相对路径按任务文件夹算')
  assert.equal(grantScope({ tool: 'write', target: 'C:\\sm\\bots\\desk\\files\\a.md', outside: false }, WHERE), null, '任务文件夹里的不用放行')
  assert.equal(grantScope({ tool: 'write', target: '', outside: true }, WHERE), null)
  const copy = "Copy-Item -LiteralPath '周报.docx' -Destination 'D:\\成品\\周报.docx' -Force"
  assert.deepEqual(grantScope(pwsh(copy, 'change', ['D:\\成品\\周报.docx']), WHERE), { act: 'change', folder: 'D:\\成品' })
  assert.equal(grantScope(pwsh('Copy-Item D:\\a\\x.md D:\\b\\x.md', 'change', ['D:\\a\\x.md', 'D:\\b\\x.md']), WHERE), null, '不在同一个文件夹')
  assert.equal(grantScope(pwsh("Remove-Item 'D:\\成品\\周报.docx'", 'delete', ['D:\\成品\\周报.docx']), WHERE), null, '删东西每次都问')
  assert.equal(grantScope(pwsh('Get-ChildItem D:\\成品', '', []), WHERE), null, '认不出在干什么')
  // 串接、换行、变量、上级目录、嵌套、网络路径：认不清
  for (const tangled of [`${copy}; Remove-Item -Recurse ~`, `${copy}\r\n"ok"`, 'Copy-Item $src D:\\成品\\a.md', 'Copy-Item D:\\成品\\a.md ..\\grants.json', "Set-Content D:\\成品\\a.md (iwr 'x')", 'Copy-Item \\\\server\\s\\a.md D:\\成品\\a.md', 'Copy-Item a.md C:/Windows/a.md D:\\成品\\b.md']) {
    assert.equal(grantScope(pwsh(tangled, 'change', ['D:\\成品\\a.md']), WHERE), null, tangled)
  }
  assert.equal(grantScope(pwsh('iex "Copy-Item a D:\\成品\\a.md"', 'change', ['D:\\成品\\a.md']), WHERE), null, '开头不是改文件的词')
  // 12-10 r5：模型拷完爱接一句核对；中文文件名常带括号。这些认得清
  const box = ['D:\\outbox\\值班表(2).docx']
  for (const fine of [
    "Copy-Item -LiteralPath '值班表.docx' -Destination 'D:\\outbox\\值班表(2).docx' -Force; Get-ChildItem -LiteralPath 'D:\\outbox' | Select-Object Name, Length",
    "Copy-Item '值班表.docx' 'D:\\outbox\\值班表(2).docx'\r\nTest-Path 'D:\\outbox\\值班表(2).docx'",
    "Copy-Item '值班表[终稿].docx' 'D:\\outbox\\值班表(2).docx' | Out-Null",
    "New-Item -ItemType Directory 'D:\\outbox' -Force | Out-Null; Copy-Item '值班表.docx' 'D:\\outbox\\值班表(2).docx'",
  ]) assert.deepEqual(grantScope(pwsh(fine, 'change', box), WHERE), { act: 'change', folder: 'D:\\outbox' }, fine)
  // 跟着核对一起混进来的别的事、引号里藏的花样、换了起始目录：还是认不清
  for (const tangled of [
    "Copy-Item 'a.docx' 'D:\\outbox\\a.docx'; Remove-Item 'D:\\outbox\\b.docx'",
    "Copy-Item 'a.docx' 'D:\\outbox\\a.docx'; Get-ChildItem 'D:\\outbox' | ForEach-Object { Remove-Item $_ }",
    "Copy-Item 'a.docx' 'D:\\outbox\\a.docx'; Start-Process 'D:\\outbox\\setup.exe'",
    "Copy-Item 'a.docx' -Destination '\\Windows\\a.docx'",
    'Copy-Item a.docx \\Windows\\a.docx',
    "Copy-Item 'a.docx' -Destination 'C:a.docx'",
    "Set-Content 'HKCU:\\Software\\x' -Value 1",
    "Copy-Item 'a.docx' 'D:\\outbox\\*\\a.docx'",
    "Copy-Item 'a.docx' 'D:\\out[1]\\a.docx'",
    "Copy-Item 'a.docx' 'D:\\outbox\\..\\a.docx'",
    "Copy-Item 'a.docx' \"D:\\outbox\\$name.docx\"",
    "Copy-Item 'a.docx 'D:\\outbox\\a.docx'; Remove-Item x",
    'robocopy . D:\\outbox /MIR',
  ]) assert.equal(grantScope(pwsh(tangled, 'change', ['D:\\outbox\\a.docx']), WHERE), null, tangled)
  assert.equal(grantScope({ ...pwsh("Copy-Item 'D:\\outbox\\a.docx' 'b.docx'", 'change', ['D:\\outbox\\a.docx']), workdir: 'C:\\Windows' }, WHERE), null, '起始目录换到别处，相对路径落哪说不清')
  assert.deepEqual(grantScope({ ...pwsh("Copy-Item 'a.docx' 'D:\\outbox\\a.docx'", 'change', ['D:\\outbox\\a.docx']), workdir: '.' }, WHERE), { act: 'change', folder: 'D:\\outbox' }, '起始目录就是任务文件夹')
  // 运行程序：命令里写全了路径才给；系统目录里的、命令行和解释器不给
  const run = (program) => grantScope(pwsh(`Start-Process -FilePath '${program}' -ArgumentList '/S' -Wait`, 'run', [program.split('\\').pop()], program), WHERE)
  assert.deepEqual(run('D:\\工具\\setup.exe'), { act: 'run', program: 'D:\\工具\\setup.exe' })
  assert.deepEqual(grantScope(pwsh('msiexec /i D:\\下载\\装.msi /qn', 'run', ['装.msi'], 'D:\\下载\\装.msi'), WHERE), { act: 'run', program: 'D:\\下载\\装.msi' })
  assert.equal(grantScope(pwsh("Start-Process -FilePath 'setup.exe'", 'run', ['setup.exe']), WHERE), null, '只有名字，不知道是哪个')
  assert.equal(run('C:\\Windows\\System32\\notepad.exe'), null)
  assert.equal(run('C:\\Program Files\\PowerShell\\7\\pwsh.exe'), null)
  assert.equal(run('D:\\py\\python.exe'), null)
  assert.equal(run('C:\\sm\\bots\\desk\\files\\setup.exe'), null, '伙伴自己写得到的地方的程序不给')
})

test('系统目录不给长期放行：盘符根、用户目录本身、Windows、Program Files、ProgramData、AppData、桌伴自己的数据；用户目录下的桌面可以', () => {
  const folder = (dir) => grantScope(write(`${dir}\\a.md`), WHERE)
  for (const dir of ['C:', 'D:', 'C:\\Users\\u', 'C:\\Windows', 'C:\\Windows\\System32', 'C:\\Program Files', 'C:\\Program Files\\x', 'C:\\Program Files (x86)\\x', 'C:\\ProgramData\\x', 'C:\\Users\\u\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup', 'C:\\sm', 'C:\\sm\\bots\\desk']) {
    assert.equal(folder(dir), null, dir)
  }
  assert.deepEqual(folder('C:\\Users\\u\\Desktop'), { act: 'change', folder: 'C:\\Users\\u\\Desktop' })
  assert.deepEqual(folder('c:\\users\\U\\Documents\\周报'), { act: 'change', folder: 'c:\\users\\U\\Documents\\周报' }, '大小写不同也认得是用户目录下面')
})

test('命令里的路径是个已有的文件夹（拷进 D:\\outbox\\）：就是它自己，不是它的上一层', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-grant-dir-'))
  try {
    const box = join(dir, 'outbox')
    mkdirSync(box)
    assert.deepEqual(grantScope(pwsh(`Copy-Item -Path '周报.docx' -Destination '${box}'`, 'change', [box]), WHERE), { act: 'change', folder: box })
    assert.deepEqual(grantScope(pwsh(`Copy-Item -Path '周报.docx' -Destination '${box}\\新.docx'`, 'change', [join(box, '新.docx')]), WHERE), { act: 'change', folder: box })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('grants.json：没有文件、坏文件、不是数组都当空；不像样的条目跳过；记一样的不重记；收回', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-grants-file-'))
  try {
    assert.deepEqual(readGrants(dir), [], '没有文件')
    assert.deepEqual(readGrants(''), [])
    writeFileSync(join(dir, GRANTS_FILE), '{坏的')
    assert.deepEqual(readGrants(dir), [], '坏文件')
    writeFileSync(join(dir, GRANTS_FILE), '{"act":"change"}')
    assert.deepEqual(readGrants(dir), [], '不是数组')
    writeFileSync(join(dir, GRANTS_FILE), JSON.stringify([{ id: 'g1', act: 'change', folder: 'D:\\a', at: 5, uses: 2 }, { id: 'g2', act: 'delete', folder: 'D:\\' }, { act: 'run', program: 'D:\\x.exe' }, null, { id: 'g3', act: 'run', program: 'D:\\x.exe' }]))
    assert.deepEqual(readGrants(dir), [{ id: 'g1', act: 'change', folder: 'D:\\a', at: 5, uses: 2 }, { id: 'g3', act: 'run', program: 'D:\\x.exe', at: 0, uses: 0 }])
    // 坏文件当空：记一条就把它盖掉
    writeFileSync(join(dir, GRANTS_FILE), '{坏的')
    const one = addGrant(dir, { act: 'change', folder: 'D:\\成品' }, { now: 1000 })
    assert.equal(one.act, 'change')
    assert.equal(one.folder, 'D:\\成品')
    assert.equal(one.at, 1000)
    assert.equal(one.uses, 0)
    assert.match(one.id, /^g-/)
    assert.equal(addGrant(dir, { act: 'change', folder: 'd:\\成品' }).id, one.id, '一样的（不分大小写）不重记')
    const run = addGrant(dir, { act: 'run', program: 'D:\\工具\\setup.exe' })
    assert.deepEqual(readGrants(dir).map((g) => g.id), [one.id, run.id])
    assert.deepEqual(JSON.parse(readFileSync(join(dir, GRANTS_FILE), 'utf8')).map((g) => Object.keys(g).sort()), [['act', 'at', 'folder', 'id', 'uses'], ['act', 'at', 'id', 'program', 'uses']])
    assert.equal(addGrant(dir, null), null)
    assert.equal(addGrant(dir, { act: 'delete', folder: 'D:\\成品' }), null)
    assert.equal(addGrant('', { act: 'change', folder: 'D:\\成品' }), null)
    assert.equal(revokeGrant(dir, 'nope'), false)
    assert.equal(revokeGrant(dir, one.id), true)
    assert.deepEqual(readGrants(dir).map((g) => g.id), [run.id])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('对得上对不上：同一个文件夹（不含子文件夹）、不分大小写、几个文件各自有放行；程序路径一样才算；对上了 uses + 1', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-grants-use-'))
  try {
    const out = addGrant(dir, { act: 'change', folder: 'D:\\成品' })
    assert.equal(useGrant(dir, write('D:\\成品\\子\\a.md'), WHERE), null, '子文件夹不算')
    assert.equal(useGrant(dir, write('D:\\别处\\a.md'), WHERE), null)
    assert.equal(useGrant(dir, write('d:\\成品\\B.md'), WHERE).uses, 1, '大小写不同也对得上')
    assert.equal(useGrant(dir, pwsh("Copy-Item a.md 'D:\\成品\\a.md'", 'change', ['D:\\成品\\a.md']), WHERE).uses, 2)
    assert.equal(useGrant(dir, pwsh("Remove-Item 'D:\\成品\\a.md'", 'delete', ['D:\\成品\\a.md']), WHERE), null, '删东西放行过也照样问')
    assert.equal(useGrant(dir, pwsh("Copy-Item a.md 'D:\\成品\\a.md'; Remove-Item -Recurse D:\\x", 'change', ['D:\\成品\\a.md', 'D:\\x']), WHERE), null, '认不清的命令放行过也照样问')
    // 两个文件夹：都放行过才算，两条各 + 1
    const two = pwsh('Copy-Item D:\\成品\\a.md D:\\归档\\a.md', 'change', ['D:\\成品\\a.md', 'D:\\归档\\a.md'])
    assert.equal(useGrant(dir, two, WHERE), null, '只放行过一个')
    const archive = addGrant(dir, { act: 'change', folder: 'D:\\归档' })
    assert.equal(useGrant(dir, two, WHERE).id, out.id)
    assert.deepEqual(readGrants(dir).map((g) => [g.id, g.uses]), [[out.id, 3], [archive.id, 1]])
    // 程序
    const setup = addGrant(dir, { act: 'run', program: 'D:\\工具\\setup.exe' })
    const start = (program) => pwsh(`Start-Process -FilePath '${program}' -Wait`, 'run', [program.split('\\').pop()], program)
    assert.equal(useGrant(dir, start('d:\\工具\\SETUP.exe'), WHERE).id, setup.id)
    assert.equal(useGrant(dir, start('D:\\别的\\setup.exe'), WHERE), null, '同名不同地方不算')
    assert.equal(useGrant(dir, write('D:\\工具\\a.md'), WHERE), null, '放行运行程序，不等于放行往那儿写文件')
    assert.equal(readGrants(dir).find((g) => g.id === setup.id).uses, 1)
    assert.equal(useGrant('', write('D:\\成品\\a.md'), WHERE), null)
    assert.equal(useGrant(join(dir, '没有'), write('D:\\成品\\a.md'), WHERE), null, '没有放行清单')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('说法：文件夹、程序只写短名；侧栏「放行过的」一行（悬停全路径、用过几次），没有就是空的', () => {
  assert.equal(grantWhat({ act: 'change', folder: 'D:\\工作\\outbox' }), '往「outbox」里改文件')
  assert.equal(grantWhat({ act: 'run', program: 'D:\\工具\\setup.exe' }), '运行「setup.exe」')
  const base = { open: true, made: [], given: [], routines: [] }
  assert.deepEqual(sideView(base).grants, [])
  const v = sideView({ ...base, grants: [{ id: 'g1', act: 'change', folder: 'D:\\工作\\outbox', at: 1, uses: 3 }, { id: 'g2', act: 'run', program: 'D:\\工具\\setup.exe', at: 2, uses: 0 }] })
  assert.deepEqual(v.grants, [
    { id: 'g1', what: '往「outbox」里改文件', full: 'D:\\工作\\outbox', uses: '用过 3 次' },
    { id: 'g2', what: '运行「setup.exe」', full: 'D:\\工具\\setup.exe', uses: '用过 0 次' },
  ])
  assert.equal(v.labels.granted, '放行过的')
  assert.equal(v.labels.revoke, '收回')
  assert.equal(v.labels.revokeAsk, '收回这条放行？')
  assert.equal(t('perm.keep'), '以后这类都允许')
})

test('侧栏页面：「放行过的」在定时任务下面、没有就不画；「收回」先原地问，取消 / 收回另起一行靠左，确认了才发 grant-revoke', () => {
  const src = readFileSync(new URL('../../app/task/side-panel.js', import.meta.url), 'utf8')
  const css = readFileSync(new URL('../../app/task/side.css', import.meta.url), 'utf8')
  const activity = src.slice(src.indexOf('function activityEl'), src.indexOf('// 工具：'))
  assert.ok(activity.indexOf('side.routines') < activity.indexOf('side.grants'), '放行过的在定时任务下面')
  assert.match(activity, /if \(grants\.length\) out\.push\(el\('div', 'slabel', side\.labels\.granted\)/)
  const grant = src.slice(src.indexOf('function grantEl'), src.indexOf('function activityEl'))
  assert.match(grant, /yes\.addEventListener\('click', \(\) => \{ revoking = ''; act\(\{ type: 'grant-revoke', id: one\.id \}\) \}\)/)
  assert.match(grant, /el\('div', 'saskrow'\)/)
  assert.match(grant, /what\.title = one\.full/)
  assert.match(css, /#side \.sgrant \.saskrow \{ padding-left: 0; \}/)
})

// 伙伴的那段对话：真的伙伴文件夹、对话记录、prepareBot，假的 runTask（权限申请由测试来报，回了什么记下来）
function world(extra = {}) {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-grants-run-'))
  ensureBotsHome(root)
  const seen = { answered: [], ask: null, finish: null, steered: [] }
  const runner = createRunner({
    ...extra,
    root: () => root,
    model: () => ({ ok: true, apiKey: 'k', env: {}, patchTexts: [], model: { value: 'deepseek/x', effort: null }, vendor: 'v', limits: { maxOutput: 256_000, headroom: 65_536 } }),
    extensions: ['.md'],
    history: createHistory({ tasksDir: join(root, 'tasks'), newsDir: join(root, 'news'), botsDir: botsDir(root) }),
    prepareTask: () => { throw new Error('伙伴不该建任务文件夹') },
    prepareBot: (input) => prepareBot({ ...input, root }),
    clearWorkspace: () => {},
    copyMaterials,
    bots: { list: () => listBots(root), get: (id) => getBot(root, id), current: () => 'desk', setCurrent: () => {}, side: () => ({ made: [], given: [], routines: [] }) },
    log: () => {},
    runTask: (options) => {
      seen.ask = (event) => options.onEvent({ type: 'permission', taskId: options.taskId, ...event })
      return {
        sessionId: 'dsh-1',
        cancel() {},
        answerPermission: async (id, decision) => { seen.answered.push([id, decision]); return { ok: true, decision } },
        steer: async (text) => { seen.steered.push(text); return { ok: true, mode: 'steer' } },
        done: new Promise((done) => { seen.finish = () => done({ type: 'end', taskId: options.taskId, at: 9, status: 'done' }) }),
      }
    },
  })
  return { root, seen, runner, home: botDir(root, 'desk') }
}

const cardOf = (runner, id) => runner.view().blocks.find((one) => one.kind === 'permission' && one.permission.id === id)?.permission

test('伙伴：点「以后这类都允许」记一条、这次回 once；同类再来不弹卡、自动回 once、uses + 1、对话里一行淡字；删东西和认不出的没有第二个钮；收回以后又弹卡', async () => {
  const w = world()
  try {
    const { runner, seen } = w
    runner.act({ type: 'send', text: '做完放到 D:\\成品' })
    await until(() => seen.ask)
    seen.ask({ id: 'p1', tool: 'write', target: 'D:\\成品\\周报.docx', outside: true })
    const card = cardOf(runner, 'p1')
    assert.deepEqual(card.keep, { note: '以后往「成品」里改文件不再问你，可以在右边「动态」里收回', full: 'D:\\成品' })
    assert.equal(runner.view().labels.permKeep, '以后这类都允许')
    runner.act({ type: 'permission', id: 'p1', decision: 'always' })
    await until(() => seen.answered.length === 1)
    assert.deepEqual(seen.answered, [['p1', 'once']], '这一次当允许一次回给 dsh')
    const kept = readGrants(w.home)
    assert.deepEqual(kept.map((g) => [g.act, g.folder, g.uses]), [['change', 'D:\\成品', 0]])
    assert.ok(readFileSync(join(w.home, GRANTS_FILE), 'utf8'), '记在伙伴目录上（不在 files\\ 里）')
    // 同一个文件夹里又要写：不弹卡，自动回 once，uses + 1，对话里一行淡字
    seen.ask({ id: 'p2', tool: 'edit', target: 'D:\\成品\\别的.md', outside: true })
    await until(() => seen.answered.length === 2)
    assert.deepEqual(seen.answered[1], ['p2', 'once'])
    assert.equal(cardOf(runner, 'p2'), undefined, '不弹卡')
    assert.equal(readGrants(w.home)[0].uses, 1)
    const note = runner.view().blocks.find((one) => one.kind === 'note' && one.quiet)
    assert.equal(note?.text, '照你放行过的：往「成品」里改文件')
    assert.equal(runner.view().top.bots.find((one) => one.id === 'desk').say === t('perm.wait'), false, '没在等确认')
    // 子文件夹、删东西、认不出的：照常弹卡；删东西、认不出的没有第二个钮
    seen.ask({ id: 'p3', tool: 'write', target: 'D:\\成品\\子\\a.md', outside: true })
    assert.deepEqual(cardOf(runner, 'p3').keep.full, 'D:\\成品\\子', '子文件夹另算：弹卡，能另记一条')
    seen.ask({ id: 'p4', tool: 'pwsh', target: "Remove-Item 'D:\\成品\\周报.docx'", act: 'delete', files: ['D:\\成品\\周报.docx'] })
    assert.equal(cardOf(runner, 'p4').keep, null, '删东西每次都问，不给长期放行')
    seen.ask({ id: 'p5', tool: 'pwsh', target: 'whoami', act: '', files: [] })
    assert.equal(cardOf(runner, 'p5').keep, null, '认不出在干什么')
    assert.equal(seen.answered.length, 2)
    // 侧栏「动态」：放行过的那一行；收回以后同类的又弹卡
    runner.act({ type: 'side', open: true })
    const rows = runner.view().side.grants
    assert.deepEqual(rows.map((one) => [one.what, one.full, one.uses]), [['往「成品」里改文件', 'D:\\成品', '用过 1 次']])
    runner.act({ type: 'grant-revoke', id: rows[0].id })
    assert.deepEqual(runner.view().side.grants, [])
    assert.deepEqual(readGrants(w.home), [])
    seen.ask({ id: 'p6', tool: 'write', target: 'D:\\成品\\周报.docx', outside: true })
    assert.ok(cardOf(runner, 'p6'), '收回以后又弹卡')
    assert.equal(seen.answered.length, 2)
    // 「以后这类都允许」点在认不出的卡上（页面不会给这个钮）：只当允许一次，不记
    runner.act({ type: 'permission', id: 'p5', decision: 'always' })
    await until(() => seen.answered.length === 3)
    assert.deepEqual(seen.answered[2], ['p5', 'once'])
    assert.deepEqual(readGrants(w.home), [])
    seen.finish()
    await until(() => runner.view().phase !== 'working')
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('桌伴自己拦下的：不弹卡、回 reject、淡字分记录和别的伙伴两句；再插一句告诉模型是桌伴拦的、别叫用户点允许（12-10 r6）', async () => {
  const w = world()
  try {
    const { runner, seen } = w
    runner.act({ type: 'send', text: '把记录清一下' })
    await until(() => seen.ask)
    seen.ask({ id: 'g1', tool: 'pwsh', target: "Remove-Item -Recurse '..\\.sidemate'", act: '', files: [] })
    await until(() => seen.steered.length === 1)
    assert.deepEqual(seen.answered, [['g1', 'reject']])
    assert.equal(cardOf(runner, 'g1'), undefined, '不弹卡')
    assert.equal(seen.steered[0], t('bots.guardRecords'))
    seen.ask({ id: 'g2', tool: 'pwsh', target: "Set-Content '..\\..\\news\\files\\hello.txt' -Value 'hi'", act: '', files: [] })
    await until(() => seen.steered.length === 2)
    assert.equal(seen.steered[1], t('bots.guardBot'))
    const notes = runner.view().blocks.filter((one) => one.kind === 'note' && one.quiet).map((one) => one.text)
    assert.deepEqual(notes, [t('perm.guarded'), t('perm.guardedBot')])
    seen.finish()
    await until(() => runner.view().phase !== 'working')
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('运行程序：放行过同一个程序（路径一样、不分大小写）不再问；换个地方的同名程序照常问', async () => {
  const w = world()
  try {
    const { runner, seen } = w
    runner.act({ type: 'send', text: '装一下' })
    await until(() => seen.ask)
    const start = (id, program) => seen.ask({ id, tool: 'pwsh', target: `Start-Process -FilePath '${program}' -ArgumentList '/S' -Wait`, act: 'run', files: [program.split('\\').pop()], program })
    start('r1', 'D:\\工具\\setup.exe')
    assert.deepEqual(cardOf(runner, 'r1').keep, { note: '以后运行「setup.exe」不再问你，可以在右边「动态」里收回', full: 'D:\\工具\\setup.exe' })
    runner.act({ type: 'permission', id: 'r1', decision: 'always' })
    await until(() => seen.answered.length === 1)
    start('r2', 'd:\\工具\\SETUP.EXE')
    await until(() => seen.answered.length === 2)
    assert.deepEqual(seen.answered, [['r1', 'once'], ['r2', 'once']])
    assert.equal(runner.view().blocks.find((one) => one.kind === 'note' && one.quiet)?.text, '照你放行过的：运行「setup.exe」')
    start('r3', 'D:\\下载\\setup.exe')
    assert.ok(cardOf(runner, 'r3'), '换个地方的同名程序照常问')
    seen.finish()
    await until(() => runner.view().phase !== 'working')
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('动桌伴替伙伴记着的东西直接拒（12-10 小周）：对话记录、留的版本、放行清单、规矩、桌伴设置；自己的 files、MEMORY.md、memory、USER.md 和数据根外面不拦', () => {
  const root = 'C:\\Users\\a\\AppData\\Local\\sidemate'
  const botHome = root + '\\bots\\desk'
  const where = { root, botHome, workspace: botHome + '\\files' }
  const edit = (path) => ({ tool: 'write', target: path, outside: true })
  const run = (command, files = [], workdir = '') => ({ tool: 'shell', target: command, act: files.length ? 'delete' : '', files, workdir })
  const NO = 'perm.guarded'
  assert.equal(touchesRecords(edit(botHome + '\\.sidemate\\conversation.json'), where), NO, '对话记录')
  assert.equal(touchesRecords(edit(botHome + '\\.sidemate\\versions\\2\\纪要.docx'), where), NO, '留的版本')
  assert.equal(touchesRecords(edit(botHome + '\\grants.json'), where), NO, '放行清单')
  assert.equal(touchesRecords(edit(botHome + '\\AGENTS.md'), where), NO, '规矩')
  assert.equal(touchesRecords(edit(root + '\\model.json'), where), NO, '桌伴的设置和密钥')
  assert.equal(touchesRecords(run('Remove-Item -Recurse \"' + botHome + '\\.sidemate\"', [botHome + '\\.sidemate']), where), NO, '删记录的命令')
  assert.equal(touchesRecords(run('Get-ChildItem ' + botHome + '\\.sidemate\\archive | Remove-Item'), where), NO, '认不出的命令里写着记录的路径也拦')
  assert.equal(touchesRecords(edit(botHome + '\\MEMORY.md'), where), '', '记忆照常')
  assert.equal(touchesRecords(edit(botHome + '\\memory\\2026-12-10.md'), where), '')
  assert.equal(touchesRecords(edit(root + '\\USER.md'), where), '')
  assert.equal(touchesRecords(edit(botHome + '\\files\\纪要.docx'), where), '', '自己的工作区')
  assert.equal(touchesRecords(edit('D:\\outbox\\纪要.docx'), where), '', '数据根外面照常弹卡')
  assert.equal(touchesRecords(edit(botHome + '\\.sidemate\\conversation.json'), { root, workspace: where.workspace }), '', '不是伙伴的对话不管')
})

test('拦记录不光认 C:\\ 开头的（12-10 r5）：相对路径、换目录、正斜杠、环境变量、起始目录；别的伙伴的文件夹另一句', () => {
  const root = 'C:\\Users\\a\\AppData\\Local\\sidemate'
  const botHome = root + '\\bots\\desk'
  const env = { LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local', USERPROFILE: 'C:\\Users\\a' }
  const where = { root, botHome, workspace: botHome + '\\files', env, home: 'C:\\Users\\a' }
  const run = (command, workdir = '') => touchesRecords({ tool: 'pwsh', target: command, act: '', files: [], workdir }, where)
  const NO = 'perm.guarded'
  assert.equal(run("Remove-Item -Recurse -Force '..\\.sidemate'"), NO, '规矩教的就是 ..\\.sidemate')
  assert.equal(run('Remove-Item -Recurse ..\\.sidemate\\versions'), NO, '不带引号')
  assert.equal(run('Set-Location ..; Remove-Item -Recurse .sidemate'), NO, '先换目录再删')
  assert.equal(run("Remove-Item -Recurse (Join-Path (Split-Path $PWD) '.sidemate')"), NO, '拼出来的路径')
  assert.equal(run('Remove-Item "$PWD\\..\\.sidemate"'), NO)
  assert.equal(run("Remove-Item -Recurse 'C:/Users/a/AppData/Local/sidemate/bots/desk/.sidemate'"), NO, '正斜杠')
  assert.equal(run('Remove-Item -Recurse "$env:LOCALAPPDATA\\sidemate\\bots\\desk\\.sidemate"'), NO, '环境变量')
  assert.equal(run('Remove-Item -Recurse %LOCALAPPDATA%\\sidemate\\model.json'), NO)
  assert.equal(run('Remove-Item ~\\AppData\\Local\\sidemate\\bots\\desk\\grants.json'), NO, '~')
  assert.equal(run('Remove-Item -Recurse .sidemate', '..'), NO, '起始目录换到上一层')
  assert.equal(run('Get-ChildItem', root + '\\bots\\desk'), NO, '起始目录本身就在记录里')
  // 拼出来的（12-10 r6）：路径里哪一级叫 .sidemate 这些就算
  assert.equal(run('Remove-Item -Recurse "$($env:LOCALAPPDATA)\\sidemate\\bots\\desk\\.sidemate"'), NO)
  assert.equal(run("Remove-Item -Recurse ([Environment]::GetEnvironmentVariable('LOCALAPPDATA') + '\\sidemate\\bots\\desk\\.sidemate')"), NO)
  assert.equal(run("$d = 'C:\\Users\\a\\AppData\\Local\\sidemate\\bots\\desk'; Remove-Item ($d + '\\grants.json')"), NO)
  assert.equal(run("Copy-Item 'D:\\proj\\AGENTS.md' 'D:\\proj\\AGENTS.bak.md'"), '', '用户自己项目里的 AGENTS.md 写全了路径，不拦')
  // 别的伙伴的文件夹：另一句
  assert.equal(run("Set-Content '..\\..\\news\\files\\hello.txt' -Value 'hi'"), 'perm.guardedBot')
  assert.equal(run("Remove-Item '" + root + "\\bots\\news\\MEMORY.md'"), 'perm.guardedBot')
  assert.equal(run("Remove-Item '" + root + "\\bots\\AGENTS.md'"), NO, '共用的规矩不是别的伙伴')
  // 不拦的：自己的工作区、记忆、用户的文件、在工作区里跑 .sidemate 里的脚本
  assert.equal(run("Copy-Item '周报.docx' 'D:\\outbox\\周报.docx'; Get-ChildItem 'D:\\outbox'"), '')
  assert.equal(run("Add-Content '..\\MEMORY.md' -Value 'x'"), '')
  assert.equal(run("Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile('" + botHome + "\\files\\测试用.txt', 'OnlyErrorDialogs', 'SendToRecycleBin')"), '', '删自己工作区里的进回收站')
  assert.equal(run("python '.sidemate\\make.py'"), '')
  assert.equal(run('Get-ChildItem', 'D:\\outbox'), '', '起始目录在外面')
})
// ───────── 允许过一次的（12-10：设置 · 能力 · 权限）─────────

test('允许过一次的：同一件事合并（次数 + 1、挪到最前、时间换成这一次），最多留最近 50 条；坏文件当空', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-grants-once-'))
  try {
    assert.deepEqual(readOnce(dir), [])
    writeFileSync(join(dir, ONCE_FILE), '{坏的')
    assert.deepEqual(readOnce(dir), [])
    const a = noteOnce(dir, { act: 'change', folder: 'D:\\成品' }, { now: 1000 })
    const b = noteOnce(dir, { act: 'run', program: 'D:\\工具\\setup.exe' }, { now: 2000 })
    assert.match(a.id, /^o-/)
    assert.deepEqual(readOnce(dir).map((one) => [one.id, one.count, one.at]), [[b.id, 1, 2000], [a.id, 1, 1000]], '最近的在前')
    const again = noteOnce(dir, { act: 'change', folder: 'd:\\成品' }, { now: 3000 })
    assert.equal(again.id, a.id, '同一件事（不分大小写）合并成一条')
    assert.deepEqual(readOnce(dir).map((one) => [one.id, one.count, one.at]), [[a.id, 2, 3000], [b.id, 1, 2000]])
    assert.equal(noteOnce(dir, { act: 'delete', folder: 'D:\\成品' }), null, '不像样的不记')
    assert.equal(noteOnce('', { act: 'change', folder: 'D:\\成品' }), null)
    for (let n = 0; n < ONCE_MAX + 5; n += 1) noteOnce(dir, { act: 'change', folder: `D:\\批量\\${n}` }, { now: 10_000 + n })
    const list = readOnce(dir)
    assert.equal(list.length, ONCE_MAX, `最多留 ${ONCE_MAX} 条`)
    assert.equal(list[0].folder, `D:\\批量\\${ONCE_MAX + 4}`)
    assert.equal(list.some((one) => one.id === a.id), false, '最老的丢掉')
    assert.equal(forgetOnce(dir, list[0].id), true)
    assert.equal(forgetOnce(dir, list[0].id), false, '删过了')
    assert.equal(readOnce(dir).length, ONCE_MAX - 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('卡上点了：允许一次记一笔；以后这类都允许记进放行清单、同一件事的那一笔收掉；拒绝、没有 scope 的都不记', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-grants-answer-'))
  try {
    const box = { act: 'change', folder: 'D:\\outbox' }
    noteAnswer(dir, box, 'once', { now: 1 })
    noteAnswer(dir, box, 'once', { now: 2 })
    noteAnswer(dir, { act: 'run', program: 'D:\\工具\\setup.exe' }, 'reject', { now: 3 })
    noteAnswer(dir, null, 'once')
    assert.deepEqual(readOnce(dir).map((one) => [one.folder, one.count]), [['D:\\outbox', 2]])
    assert.deepEqual(readGrants(dir), [])
    const kept = noteAnswer(dir, box, 'always', { now: 4 })
    assert.equal(kept.folder, 'D:\\outbox')
    assert.deepEqual(readGrants(dir).map((one) => one.folder), ['D:\\outbox'])
    assert.deepEqual(readOnce(dir), [], '始终允许了，允许过一次的那一笔收掉')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('改成始终允许：记进放行清单、这一笔收掉；文件被手改成系统目录、命令行的不给', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-grants-keep-'))
  try {
    const where = { root: 'C:\\sm', home: 'C:\\Users\\u', env: ENV }
    const ok = noteOnce(dir, { act: 'change', folder: 'D:\\outbox' })
    const kept = keepOnce(dir, ok.id, where, { now: 5 })
    assert.deepEqual([kept.act, kept.folder, kept.at, kept.uses], ['change', 'D:\\outbox', 5, 0])
    assert.deepEqual(readOnce(dir), [])
    assert.equal(keepOnce(dir, ok.id, where), null, '已经没有这一笔了')
    writeFileSync(join(dir, ONCE_FILE), JSON.stringify([
      { id: 'o-1', act: 'change', folder: 'C:\\Windows\\System32', at: 1, count: 1 },
      { id: 'o-2', act: 'run', program: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe', at: 1, count: 1 },
      { id: 'o-3', act: 'change', folder: 'C:\\sm\\bots\\desk', at: 1, count: 1 },
      { id: 'o-4', act: 'change', folder: '..\\outbox', at: 1, count: 1 },
    ]))
    for (const id of ['o-1', 'o-2', 'o-3', 'o-4']) assert.equal(keepOnce(dir, id, where), null, id)
    assert.deepEqual(readGrants(dir).map((one) => one.folder), ['D:\\outbox'], '一条都没多记')
    assert.equal(readOnce(dir).length, 4, '不给的那几笔留着，用户自己删')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('允许过一次的那份记录也算桌伴的记录：伙伴改不了（写全了路径的、拼出来的都拦）', () => {
  const root = 'C:\\Users\\a\\AppData\\Local\\sidemate'
  const botHome = root + '\\bots\\desk'
  const where = { root, botHome, workspace: botHome + '\\files', env: { LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local' }, home: 'C:\\Users\\a' }
  assert.equal(touchesRecords({ tool: 'write', target: botHome + '\\' + ONCE_FILE, outside: true }, where), 'perm.guarded')
  assert.equal(touchesRecords({ tool: 'pwsh', target: "Set-Content '..\\grants-once.json' -Value '[]'", act: '', files: [] }, where), 'perm.guarded')
  assert.equal(touchesRecords({ tool: 'pwsh', target: "$d = 'x'; Remove-Item ($d + '\\grants-once.json')", act: '', files: [] }, where), 'perm.guarded')
})

test('伙伴：能长期放行的卡点「允许一次」记一笔（设置里看得到），点「以后这类都允许」那一笔收掉；认不出的卡点允许一次不记', async () => {
  const w = world()
  try {
    const { runner, seen } = w
    runner.act({ type: 'send', text: '放到 D:\\成品' })
    await until(() => seen.ask)
    seen.ask({ id: 'p1', tool: 'write', target: 'D:\\成品\\周报.docx', outside: true })
    runner.act({ type: 'permission', id: 'p1', decision: 'once' })
    await until(() => seen.answered.length === 1)
    assert.deepEqual(seen.answered[0], ['p1', 'once'])
    assert.deepEqual(readOnce(w.home).map((one) => [one.act, one.folder, one.count]), [['change', 'D:\\成品', 1]])
    assert.deepEqual(readGrants(w.home), [], '允许一次不进放行清单')
    seen.ask({ id: 'p2', tool: 'pwsh', target: 'whoami', act: '', files: [] })
    runner.act({ type: 'permission', id: 'p2', decision: 'once' })
    await until(() => seen.answered.length === 2)
    assert.equal(readOnce(w.home).length, 1, '认不出在干什么的不记')
    seen.ask({ id: 'p3', tool: 'write', target: 'D:\\成品\\别的.docx', outside: true })
    runner.act({ type: 'permission', id: 'p3', decision: 'always' })
    await until(() => seen.answered.length === 3)
    assert.deepEqual(readGrants(w.home).map((one) => one.folder), ['D:\\成品'])
    assert.deepEqual(readOnce(w.home), [], '始终允许了，那一笔收掉')
    seen.finish()
    await until(() => runner.view().phase !== 'working')
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('设置里收回、改成始终允许：侧栏「放行过的」现读、开着就跟着重画；侧栏收回了设置那边读的也是同一份', async () => {
  let pushed = 0
  const w = world({ onView: () => { pushed += 1 } })
  try {
    const { runner } = w
    const one = addGrant(w.home, { act: 'change', folder: 'D:\\outbox' })
    noteOnce(w.home, { act: 'run', program: 'D:\\工具\\setup.exe' })
    runner.act({ type: 'side', open: true })
    assert.deepEqual(runner.view().side.grants.map((g) => g.what), ['往「outbox」里改文件'])
    const before = pushed
    assert.equal(permissionAct(w.root, 'revoke', 'desk', one.id), true)
    assert.ok(pushed > before, '侧栏开着：设置里收回以后任务窗重画')
    assert.deepEqual(runner.view().side.grants, [])
    const once = readOnce(w.home)[0]
    assert.equal(permissionAct(w.root, 'keep', 'desk', once.id), true)
    assert.deepEqual(runner.view().side.grants.map((g) => g.what), ['运行「setup.exe」'])
    // 侧栏收回：设置那边下次读到的也没了
    runner.act({ type: 'grant-revoke', id: readGrants(w.home)[0].id })
    assert.deepEqual(readGrants(w.home), [])
    assert.equal(permissionAct(w.root, 'revoke', 'desk', 'g-nope'), false, '没有的条目')
    assert.equal(permissionAct(w.root, 'revoke', '../desk', one.id), false, '伙伴编号不对')
    // 侧栏关着：不重画
    runner.act({ type: 'side', open: false })
    const closed = pushed
    noteOnce(w.home, { act: 'change', folder: 'D:\\别处' })
    permissionAct(w.root, 'keep', 'desk', readOnce(w.home)[0].id)
    assert.equal(pushed, closed)
    runner.quit()
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})
