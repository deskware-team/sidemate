// 伙伴的长期放行（12-10 定，照 OpenClaw）：权限卡上「始终允许」记一条「同一类事、同一个文件夹」，
// 记在伙伴目录的 grants.json；以后同类的申请不弹卡、自动当本次允许回、uses + 1、对话里什么都不说（12-15 起）；侧栏「动态」里能收回。
// 0.5.2 复审后只认写文件的工具（目标路径是工具参数里带的）；跑命令的升权照 dsh 的做法每条问一次，不长期放行。
// 纯函数直接测；会话那头用真的伙伴文件夹 + 假 runTask（dsh 那头回什么是 test/dsh/permission*.test.mjs 的事）。

import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GRANTS_FILE, ONCE_FILE, ONCE_MAX, addGrant, forgetOnce, grantScope, grantWhat, keepOnce, noteAnswer, noteOnce, readGrants, readOnce, revokeGrant, touchesRecords, useGrant, writeTarget } from '../../app/task/grants.mjs'
import { permissionAct } from '../../app/settings/permissions.mjs'
import { sideView } from '../../app/task/side-view.mjs'
import { createRunner } from '../../app/task/run.mjs'
import { createHistory } from '../../app/task/history.mjs'
import { copyMaterials, prepareBot } from '../../app/workspace/index.mjs'
import { botDir, botsDir, ensureBotsHome, getBot, listBots } from '../../app/bots/index.mjs'
import { has, t } from '../../app/copy/copy.mjs'
import { rulesText } from '../../app/bots/templates.mjs'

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

test('能不能长期放行：写文件的工具往外写给文件夹；跑命令的升权不长期放行（照 dsh 每条问一次）', () => {
  assert.deepEqual(grantScope(write('D:\\成品\\周报.docx'), WHERE), { act: 'change', folder: 'D:\\成品' })
  assert.deepEqual(grantScope({ tool: 'edit', target: '..\\..\\..\\..\\成品\\a.md', outside: true }, { ...WHERE, workspace: 'D:\\ws\\a\\b\\c' }), { act: 'change', folder: 'D:\\成品' }, '相对路径按任务文件夹算')
  assert.equal(grantScope({ tool: 'write', target: 'C:\\sm\\bots\\desk\\files\\a.md', outside: false }, WHERE), null, '任务文件夹里的不用放行')
  assert.equal(grantScope({ tool: 'write', target: '', outside: true }, WHERE), null)
  // 跑命令的（升权照 dsh 每条问一次、只管那一次）：不给长期放行，卡上只有本次允许 / 拒绝
  const copy = "Copy-Item -LiteralPath '周报.docx' -Destination 'D:\\成品\\周报.docx' -Force"
  assert.equal(grantScope(pwsh(copy, 'change', ['D:\\成品\\周报.docx']), WHERE), null, '改文件的命令不长期放行')
  assert.equal(grantScope(pwsh("Remove-Item 'D:\\成品\\周报.docx'", 'delete', ['D:\\成品\\周报.docx']), WHERE), null, '删东西每次都问')
  assert.equal(grantScope(pwsh('Get-ChildItem D:\\成品', '', []), WHERE), null, '认不出在干什么')
  assert.equal(grantScope(pwsh("Start-Process -FilePath 'D:\\工具\\setup.exe' -ArgumentList '/S' -Wait", 'run', ['setup.exe'], 'D:\\工具\\setup.exe'), WHERE), null, '运行程序也不长期放行')
})

test('系统目录不给长期放行：盘符根、用户目录本身、Windows、Program Files、ProgramData、AppData、桌伴自己的数据；用户目录下的桌面可以', () => {
  const folder = (dir) => grantScope(write(`${dir}\\a.md`), WHERE)
  for (const dir of ['C:', 'D:', 'C:\\Users\\u', 'C:\\Windows', 'C:\\Windows\\System32', 'C:\\Program Files', 'C:\\Program Files\\x', 'C:\\Program Files (x86)\\x', 'C:\\ProgramData\\x', 'C:\\Users\\u\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup', 'C:\\sm', 'C:\\sm\\bots\\desk']) {
    assert.equal(folder(dir), null, dir)
  }
  assert.deepEqual(folder('C:\\Users\\u\\Desktop'), { act: 'change', folder: 'C:\\Users\\u\\Desktop' })
  assert.deepEqual(folder('c:\\users\\U\\Documents\\周报'), { act: 'change', folder: 'c:\\users\\U\\Documents\\周报' }, '大小写不同也认得是用户目录下面')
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

test('对得上对不上：同一个文件夹（不含子文件夹）、不分大小写；对上了 uses + 1；跑命令的升权不吃放行', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-grants-use-'))
  try {
    addGrant(dir, { act: 'change', folder: 'D:\\成品' })
    assert.equal(useGrant(dir, write('D:\\成品\\子\\a.md'), WHERE), null, '子文件夹不算')
    assert.equal(useGrant(dir, write('D:\\别处\\a.md'), WHERE), null)
    assert.equal(useGrant(dir, write('d:\\成品\\B.md'), WHERE).uses, 1, '大小写不同也对得上')
    // 跑命令的：不吃放行清单（升权每条都问，0.5.2 复审照 dsh 的做法）
    assert.equal(useGrant(dir, pwsh("Copy-Item a.md 'D:\\成品\\a.md'", 'change', ['D:\\成品\\a.md']), WHERE), null, '命令的放行不自动放')
    assert.equal(useGrant(dir, pwsh("Remove-Item 'D:\\成品\\a.md'", 'delete', ['D:\\成品\\a.md']), WHERE), null, '删东西放行过也照样问')
    // 旧的运行程序条目（数据兼容，能看、能收回）：不再自动放
    const setup = addGrant(dir, { act: 'run', program: 'D:\\工具\\setup.exe' })
    assert.equal(useGrant(dir, pwsh("Start-Process -FilePath 'd:\\工具\\SETUP.exe' -Wait", 'run', ['SETUP.exe'], 'd:\\工具\\SETUP.exe'), WHERE), null, '旧数据里运行程序的条目不再自动放')
    assert.equal(useGrant(dir, write('D:\\工具\\a.md'), WHERE), null, '放行过运行程序（旧的），不等于放行往那儿写文件')
    assert.equal(readGrants(dir).find((g) => g.id === setup.id).uses, 0, '没自动放：uses 不加')
    assert.equal(useGrant('', write('D:\\成品\\a.md'), WHERE), null)
    assert.equal(useGrant(join(dir, '没有'), write('D:\\成品\\a.md'), WHERE), null, '没有放行清单')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})


// 跑命令的升权不吃放行清单（0.5.2 复审后照 dsh 的做法：每条问一次、只管那一次），什么档都一样；
// 文件工具的放行照旧。「每次都问 / 从不」那两档的拦法在插件那边（test/dsh/bot-scope-plugin.test.mjs）
test('跑命令的升权不吃放行清单、不给长期放行：什么档都一样；文件工具的放行照旧', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-grants-mode-'))
  const root = mkdtempSync(join(tmpdir(), 'sidemate-grants-mode-root-'))
  try {
    const ability = join(root, 'ability.json')
    const where = { ...WHERE, root }
    const copy = pwsh("Copy-Item 'a.md' 'D:\\成品\\a.md'", 'change', ['D:\\成品\\a.md'])
    addGrant(dir, { act: 'change', folder: 'D:\\成品' })
    assert.equal(useGrant(dir, copy, where), null, '照常档：命令的放行不自动放')
    assert.equal(grantScope(copy, where), null, '命令不给长期放行（卡上只有本次允许 / 拒绝）')
    writeFileSync(ability, `${JSON.stringify({ execMode: 'always' })}\n`, 'utf8')
    assert.equal(useGrant(dir, copy, where), null, '每次都问：同样不自动放')
    // 文件工具的照旧
    assert.equal(useGrant(dir, write('D:\\成品\\b.md'), where).uses, 1)
    assert.deepEqual(grantScope(write('D:\\成品\\c.md'), where), { act: 'change', folder: 'D:\\成品' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
    rmSync(root, { recursive: true, force: true })
  }
})

test('说法：文件夹、程序写完整路径；侧栏「放行过的」一行（悬停全路径、用过几次），没有就是空的', () => {
  assert.equal(grantWhat({ act: 'change', folder: 'D:\\工作\\outbox' }), '往「D:\\工作\\outbox」里修改文件')
  assert.equal(grantWhat({ act: 'run', program: 'D:\\工具\\setup.exe' }), t('perm.grantRun', { name: 'D:\\工具\\setup.exe' }))
  assert.equal(grantWhat({ act: 'run', program: 'D:\\工具\\setup.exe' }), '执行「D:\\工具\\setup.exe」')
  const base = { open: true, made: [], given: [], routines: [] }
  assert.deepEqual(sideView(base).grants, [])
  const v = sideView({ ...base, grants: [{ id: 'g1', act: 'change', folder: 'D:\\工作\\outbox', at: 1, uses: 3 }, { id: 'g2', act: 'run', program: 'D:\\工具\\setup.exe', at: 2, uses: 0 }] })
  assert.deepEqual(v.grants, [
    { id: 'g1', what: '往「D:\\工作\\outbox」里修改文件', full: 'D:\\工作\\outbox', uses: '用过 3 次' },
    { id: 'g2', what: '执行「D:\\工具\\setup.exe」', full: 'D:\\工具\\setup.exe', uses: '用过 0 次' },
  ])
  assert.equal(v.labels.granted, '工作权限', '12-16 用户：原「放行过的」')
  assert.equal(v.labels.revoke, '收回')
  assert.equal(v.labels.revokeAsk, '收回这条放行？')
  assert.equal(t('perm.keep'), '始终允许')
  assert.equal(t('perm.keep'), t('permPage.keepTitle'), '卡上的钮跟设置·权限页那一块同一个说法')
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

test('伙伴：点「始终允许」记一条、这次回 once；同类再来不弹卡、自动回 once、uses + 1、对话里什么都不说；删东西和认不出的没有第二个钮；收回以后又弹卡', async () => {
  const w = world()
  try {
    const { runner, seen } = w
    runner.act({ type: 'send', text: '做完放到 D:\\成品' })
    await until(() => seen.ask)
    seen.ask({ id: 'p1', tool: 'write', target: 'D:\\成品\\周报.docx', outside: true })
    const card = cardOf(runner, 'p1')
    // 钮下面那行小字 12-15 起没了：只剩钮上悬停看的全路径
    assert.deepEqual(card.keep, { full: 'D:\\成品', hint: t('perm.keepHint', { folder: 'D:\\成品' }) })
    assert.equal(runner.view().labels.permKeep, t('perm.keep'))
    assert.equal(runner.view().labels.permKeep, '始终允许')
    runner.act({ type: 'permission', id: 'p1', decision: 'always' })
    await until(() => seen.answered.length === 1)
    assert.deepEqual(seen.answered, [['p1', 'once']], '这一次当本次允许回给 dsh')
    const kept = readGrants(w.home)
    assert.deepEqual(kept.map((g) => [g.act, g.folder, g.uses]), [['change', 'D:\\成品', 0]])
    assert.ok(readFileSync(join(w.home, GRANTS_FILE), 'utf8'), '记在伙伴目录上（不在 files\\ 里）')
    // 同一个文件夹里又要写：不弹卡，自动回 once，uses + 1，对话里什么都不说（12-15 起去掉「照你放行过的」那行淡字）
    seen.ask({ id: 'p2', tool: 'edit', target: 'D:\\成品\\别的.md', outside: true })
    await until(() => seen.answered.length === 2)
    assert.deepEqual(seen.answered[1], ['p2', 'once'])
    assert.equal(cardOf(runner, 'p2'), undefined, '不弹卡')
    assert.equal(readGrants(w.home)[0].uses, 1)
    assert.equal(runner.view().blocks.some((one) => one.kind === 'note'), false, '不出淡字')
    assert.equal(has('perm.kept'), false, '「照你放行过的」那句文案也没了')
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
    assert.deepEqual(rows.map((one) => [one.what, one.full, one.uses]), [['往「D:\\成品」里修改文件', 'D:\\成品', '用过 1 次']])
    runner.act({ type: 'grant-revoke', id: rows[0].id })
    assert.deepEqual(runner.view().side.grants, [])
    assert.deepEqual(readGrants(w.home), [])
    seen.ask({ id: 'p6', tool: 'write', target: 'D:\\成品\\周报.docx', outside: true })
    assert.ok(cardOf(runner, 'p6'), '收回以后又弹卡')
    assert.equal(seen.answered.length, 2)
    // 「始终允许」点在认不出的卡上（页面不会给这个钮）：只当本次允许，不记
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

test('桌伴自己拦下的：不弹卡、回 reject、对话里不出淡字（12-15 起）；插一句告诉模型是桌伴拦的、别叫用户点允许，分记录和别的伙伴两句（12-10 r6）', async () => {
  const w = world()
  try {
    const { runner, seen } = w
    runner.act({ type: 'send', text: '把记录清一下' })
    await until(() => seen.ask)
    seen.ask({ id: 'g1', tool: 'write', target: '..\\.sidemate\\conversation.json', outside: true })
    await until(() => seen.steered.length === 1)
    assert.deepEqual(seen.answered, [['g1', 'reject']])
    assert.equal(cardOf(runner, 'g1'), undefined, '不弹卡')
    assert.equal(seen.steered[0], t('bots.guardRecords'))
    seen.ask({ id: 'g2', tool: 'edit', target: '..\\..\\news\\files\\hello.txt', outside: true })
    await until(() => seen.steered.length === 2)
    assert.equal(seen.steered[1], t('bots.guardBot'))
    // 「桌伴自己的记录不让修改，已经拦下了」「别的伙伴的文件夹不让动」那两行淡字删了：由模型自己跟用户说
    assert.deepEqual(runner.view().blocks.filter((one) => one.kind === 'note'), [], '对话里不出淡字')
    assert.equal(has('perm.guarded'), false, '文案表里那两句也没了')
    assert.equal(has('perm.guardedBot'), false)
    seen.finish()
    await until(() => runner.view().phase !== 'working')
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})



test('动桌伴替伙伴记着的东西直接拒（12-10 小周）：对话记录、留的版本、放行清单、规矩、桌伴设置；自己的 files、MEMORY.md、memory、USER.md 和数据根外面不拦；跑命令的不再看命令文字', () => {
  const root = 'C:\\Users\\a\\AppData\\Local\\sidemate'
  const botHome = root + '\\bots\\desk'
  const where = { root, botHome, workspace: botHome + '\\files' }
  const edit = (path) => ({ tool: 'write', target: path, outside: true })
  const NO = 'perm.guarded'
  assert.equal(touchesRecords(edit(botHome + '\\.sidemate\\conversation.json'), where), NO, '对话记录')
  assert.equal(touchesRecords(edit('..\\.sidemate\\conversation.json'), where), NO, '相对路径按工作区算（12-10 r5）')
  assert.equal(touchesRecords(edit(botHome + '\\.sidemate\\versions\\2\\纪要.docx'), where), NO, '留的版本')
  assert.equal(touchesRecords(edit(botHome + '\\grants.json'), where), NO, '放行清单')
  assert.equal(touchesRecords(edit(botHome + '\\AGENTS.md'), where), NO, '规矩')
  assert.equal(touchesRecords(edit(root + '\\model.json'), where), NO, '桌伴的设置和密钥')
  // 跑命令的不再解析命令文字猜路径（0.5.2 复审）：记录都在工作区（files\\）外面，dsh 的沙箱写不进去，升权才弹卡
  assert.equal(touchesRecords({ tool: 'pwsh', target: "Remove-Item -Recurse '" + botHome + "\\.sidemate'", act: '', files: [] }, where), '', '命令碰记录：不再直接拒（沙箱守着）')
  assert.equal(touchesRecords(edit(botHome + '\\MEMORY.md'), where), '', '记忆照常')
  assert.equal(touchesRecords(edit(botHome + '\\memory\\2026-12-10.md'), where), '')
  assert.equal(touchesRecords(edit(root + '\\USER.md'), where), '')
  assert.equal(touchesRecords(edit(botHome + '\\files\\纪要.docx'), where), '', '自己的工作区')
  assert.equal(touchesRecords(edit('D:\\outbox\\纪要.docx'), where), '', '数据根外面照常弹卡')
  assert.equal(touchesRecords(edit(botHome + '\\.sidemate\\conversation.json'), { root, workspace: where.workspace }), '', '不是伙伴的对话不管')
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

test('卡上点了：本次允许记一笔；始终允许记进放行清单、同一件事的那一笔收掉；拒绝、没有 scope 的都不记', () => {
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


test('允许过一次的那份记录也算桌伴的记录：伙伴改不了', () => {
  const root = 'C:\\Users\\a\\AppData\\Local\\sidemate'
  const botHome = root + '\\bots\\desk'
  const where = { root, botHome, workspace: botHome + '\\files', env: { LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local' }, home: 'C:\\Users\\a' }
  assert.equal(touchesRecords({ tool: 'write', target: botHome + '\\' + ONCE_FILE, outside: true }, where), 'perm.guarded')
  assert.equal(touchesRecords({ tool: 'write', target: '..\\grants-once.json', outside: true }, where), 'perm.guarded', '相对路径按工作区算')
})

test('伙伴：能长期放行的卡点「本次允许」记一笔（设置里看得到），点「始终允许」那一笔收掉；认不出的卡点本次允许不记', async () => {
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
    assert.deepEqual(readGrants(w.home), [], '本次允许不进放行清单')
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
    assert.deepEqual(runner.view().side.grants.map((g) => g.what), ['往「D:\\outbox」里修改文件'])
    const before = pushed
    assert.equal(permissionAct(w.root, 'revoke', 'desk', one.id), true)
    assert.ok(pushed > before, '侧栏开着：设置里收回以后任务窗重画')
    assert.deepEqual(runner.view().side.grants, [])
    const once = readOnce(w.home)[0]
    assert.equal(permissionAct(w.root, 'keep', 'desk', once.id), true)
    assert.deepEqual(runner.view().side.grants.map((g) => g.what), ['执行「D:\\工具\\setup.exe」'])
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

test('「始终允许」不包括清空和大改小：10 KB 的文件写成 0 / 1 KB 不自动放行，写成 9 KB 和新建文件照旧；小文件写成 0 也不自动', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-grants-kill-'))
  const box = mkdtempSync(join(tmpdir(), 'sidemate-grants-kill-box-'))
  try {
    const file = join(box, '报告.md')
    writeFileSync(file, 'x'.repeat(10 * 1024))
    addGrant(dir, { act: 'change', folder: box })
    const ask = (target, size) => ({ tool: 'write', target, outside: true, size })
    assert.equal(useGrant(dir, ask(file, 0), WHERE), null, '写成 0 字节：不自动放行')
    assert.equal(useGrant(dir, ask(file, 1024), WHERE), null, '写成 1 KB：不到原来的三成，不自动放行')
    assert.ok(useGrant(dir, ask(file, 9 * 1024), WHERE), '写成 9 KB：照旧自动放行')
    assert.equal(grantScope(ask(file, 0), WHERE), null, '清空的那次不给「始终允许」')
    assert.deepEqual(grantScope(ask(file, 9 * 1024), WHERE), { act: 'change', folder: box })
    // 小文件写成 0：也是清空
    const small = join(box, '小.md')
    writeFileSync(small, 'y'.repeat(500))
    assert.equal(useGrant(dir, ask(small, 0), WHERE), null, '小文件写成 0 也不自动放行')
    // 新建的文件：照旧自动放行
    const fresh = join(box, '新.md')
    assert.ok(useGrant(dir, ask(fresh, 0), WHERE), '新文件：照旧自动放行')
    // 拿不到新内容多大：收窄成「已有的大文件整份重写不自动放行」
    assert.equal(useGrant(dir, { tool: 'write', target: file, outside: true }, WHERE), null, '不知道写多大：已有的大文件不自动放行')
    assert.ok(useGrant(dir, { tool: 'write', target: small, outside: true }, WHERE), '小文件不知道写多大：照旧')
    // edit / apply_patch 照旧
    assert.ok(useGrant(dir, { tool: 'edit', target: file, outside: true }, WHERE), 'edit 照旧自动放行')
  } finally {
    rmSync(dir, { recursive: true, force: true })
    rmSync(box, { recursive: true, force: true })
  }
})


test('写入前留一份早先的版本：卡弹出来的时候就把原来那份拷一份（用户点不点都留）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-grants-old-'))
  try {
    const file = join(dir, '稿子.md')
    writeFileSync(file, '原来那样')
    const where = { workspace: dir }
    assert.equal(writeTarget({ tool: 'write', target: file }, where), file)
    const kept = join(dir, '.sidemate', 'versions', 'before', '稿子.md')
    const names = readdirSync(kept)
    assert.equal(names.length, 1, '留了一份早先的版本')
    assert.equal(readFileSync(join(kept, names[0]), 'utf8'), '原来那样')
    // 不是改文件的工具：不留
    assert.equal(writeTarget({ tool: 'pwsh', target: file }, where), '')
    // 没有这个文件：留不了，也不报
    assert.equal(writeTarget({ tool: 'write', target: join(dir, '没有.md') }, where), join(dir, '没有.md'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('权限卡上写完整路径：相对路径按伙伴的工作区算全；长路径写全，不省中间', async () => {
  const w = world()
  try {
    const { runner, seen } = w
    runner.act({ type: 'send', text: '写个稿子' })
    await until(() => seen.ask)
    seen.ask({ id: 'p1', tool: 'write', target: '稿子.md', outside: false })
    const card = cardOf(runner, 'p1')
    const full = join(w.home, 'files', '稿子.md')
    assert.equal(card.full, full, '悬停看全文')
    assert.ok(card.text.endsWith(full), card.text)
    assert.ok(card.text.includes('稿子.md'), card.text)
    const long = join(w.home, 'files', '很长的一段文件夹名字', '还要再长一点', '稿子.md')
    seen.ask({ id: 'p2', tool: 'write', target: long, outside: true })
    const two = cardOf(runner, 'p2')
    assert.ok(two.text.endsWith(long), two.text)
    assert.ok(!two.text.includes('…'), two.text)
    assert.equal(two.full, long)
    const cardSrc = readFileSync(new URL('../../app/task/permission-card.mjs', import.meta.url), 'utf8')
    assert.match(cardSrc, /text\.title = one\.full/)
    seen.finish()
    await until(() => runner.view().phase !== 'working')
  } finally {
    rmSync(w.root, { recursive: true, force: true })
  }
})

test('给伙伴的规矩：记忆里不记「某类操作不用问用户」这种话', () => {
  const rules = rulesText()
  assert.ok(rules.includes('记忆里不记'), rules)
  assert.ok(rules.includes('要不要问是权限卡和用户定的'), rules)
})

test('读没给的地方（12-16 用户：弹卡问，不再一口拒）：「始终允许」管的是那个文件夹；点了它加进任务文件夹，不记放行清单；允许一次不记', () => {
  const read = (target, tool = 'read') => ({ tool, target, outside: true })
  assert.deepEqual(grantScope(read('D:\\收件\\canary.txt'), WHERE), { act: 'read', folder: 'D:\\收件' })
  assert.deepEqual(grantScope(read('D:\\收件', 'glob'), WHERE), { act: 'read', folder: 'D:\\收件' }, 'glob / grep 给的就是文件夹')
  assert.equal(grantScope(read('C:\\Windows\\win.ini'), WHERE), null, '系统目录不给「始终允许」')
  assert.equal(grantScope(read('D:\\a.txt'), WHERE), null, '盘符根不给')
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-grants-read-'))
  try {
    const added = []
    const scope = { act: 'read', folder: 'D:\\收件' }
    assert.equal(noteAnswer(dir, scope, 'once', { addFolder: (one) => added.push(one) }), null)
    assert.deepEqual(added, [], '允许一次不加文件夹')
    noteAnswer(dir, scope, 'always', { addFolder: (one) => { added.push(one); return { ok: true } } })
    assert.deepEqual(added, ['D:\\收件'], '始终允许：加进任务文件夹')
    assert.deepEqual(readGrants(dir), [], '不记进放行清单（读闸认的是任务文件夹）')
    assert.deepEqual(readOnce(dir), [], '允许过一次的那张单子也不记')
    assert.equal(useGrant(dir, read('D:\\收件\\b.txt'), WHERE), null, '读的那种不吃放行清单')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})