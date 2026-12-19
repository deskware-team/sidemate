// 历史接线的纯函数：记录 → run.mjs 那个 task、记录 → 任务窗要显示的状态。
// 只测拼形状：工作区在不在由 run.mjs 查，这里不碰文件。

import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { restoreState, restoreTask } from '../../app/task/history-open.mjs'
import { reduceTask, toTaskView } from '../../app/task/state.mjs'
import { t } from '../../app/copy/copy.mjs'

const WS = 'C:/桌伴/任务/2026-11-11-写周报'
const OUT = WS

// 一条干完的对话记录：两轮、一份产出、带着接着聊要用的 resume
function record(over = {}) {
  return {
    version: 1,
    id: '20261111-231500-123',
    title: '写周报',
    folder: WS,
    folderName: '2026-11-11-写周报',
    kind: 'task',
    startedAt: 100,
    updatedAt: 400,
    sessionId: 'sess-9',
    model: { entry: '快', model: 'deepseek/chat', effort: 'low' },
    messages: [
      { role: 'me', text: '写一份周报', at: 100 },
      { role: 'it', text: '做好了', at: 200 },
      { role: 'me', text: '再补一段', at: 300 },
      { role: 'it', text: '补好了', at: 400 },
    ],
    files: [{ name: '周报.docx', path: `${OUT}/周报.docx` }],
    resume: {
      place: { kind: 'files', dir: WS },
      files: ['C:/材料/甲.docx'],
      workspace: WS,
      outputDir: OUT,
      copied: [{ from: 'C:/材料/甲.docx', to: `${WS}/甲.docx` }],
      chunks: [{ index: 1, marker: 'S01', text: '华东仓铅笔缺货' }],
    },    ...over,
  }
}

test('restoreTask：工作区、材料副本和会话都拼回来', () => {
  const task = restoreTask(record())
  assert.equal(task.workspace, WS)
  assert.equal(task.sessionId, 'sess-9')
  assert.equal(task.prepared.kind, 'files')
  assert.equal(task.prepared.workspace, WS)
  assert.deepEqual(task.prepared.copied, [{ from: 'C:/材料/甲.docx', to: `${WS}/甲.docx` }])
  // 老记录里还留着的切块字段照旧忽略，不报错
  assert.equal(task.chunks, undefined)
  // 原件的指纹没记：重开后的几轮不核「原件被动过」
  assert.deepEqual(task.prepared.skipped, [])
})

test('restoreTask：新闻的记录标上 news（不是临时工作区），普通任务不标', () => {
  assert.equal(restoreTask(record()).news, false)
  assert.equal(restoreTask(record({ kind: 'news' })).news, true)
})

test('restoreTask：没有 resume、没有工作区都拼不出；缺的东西往保守里拼', () => {
  assert.equal(restoreTask(null), null)
  assert.equal(restoreTask({}), null)
  assert.equal(restoreTask(record({ resume: null })), null)
  assert.equal(restoreTask(record({ resume: {} })), null, 'resume 里没写工作区')

  // 没记会话：当没有，续接时另开一个
  const bare = restoreTask(record({ resume: { ...record().resume, outputDir: '' }, sessionId: null }))
  assert.equal(bare.prepared.outputDir, undefined, '没有产出目录那一层了：成品就留在任务文件夹根目录')
  assert.equal(bare.sessionId, undefined)

  // 老记录里留着切块字段也不报错：那个字段已经没人用了
  assert.equal(restoreTask(record({ resume: { ...record().resume, chunks: [] } })).chunks, undefined)
  assert.equal(restoreTask(record({ resume: { ...record().resume, chunks: null } })).chunks, undefined)

  // 材料副本里坏掉的条目滤掉，不炸
  const copied = restoreTask(record({ resume: { ...record().resume, copied: [{ from: 'C:/材料/甲.docx' }, null, '坏的', { from: 'C:/乙.md', to: `${WS}/乙.md` }] } }))
  assert.deepEqual(copied.prepared.copied, [{ from: 'C:/乙.md', to: `${WS}/乙.md` }])
})

test('restoreState：一来一回重画，产出卡跟在最后那轮后面，phase 是 done', () => {
  const state = restoreState(record())
  assert.equal(state.phase, 'done')
  assert.equal(state.runId, null)
  assert.deepEqual(state.flow.map((one) => [one.kind, one.round]), [
    ['user', 1], ['reply', 1], ['user', 2], ['reply', 2],
  ])
  assert.deepEqual(state.flow.map((one) => one.text), ['写一份周报', '做好了', '再补一段', '补好了'])
  assert.equal(state.cards.length, 1)
  assert.equal(state.cards[0].name, '周报.docx')
  assert.equal(state.cards[0].to, `${OUT}/周报.docx`)
  assert.equal(state.cards[0].round, 2, '产出卡跟在最后一轮后面')
  assert.equal(state.cards[0].old, true)
  assert.equal(state.round, 2)
  assert.equal(state.seq, 1)
  assert.deepEqual(state.place, { kind: 'files', dir: WS })
  assert.deepEqual(state.files, [{ path: 'C:/材料/甲.docx', name: '甲.docx', sent: true }])
  assert.deepEqual(state.model, { entry: '快', model: 'deepseek/chat', effort: 'low' })
  assert.equal(state.startedAt, 100)
  assert.equal(state.foreground, false)
  assert.equal(restoreState(record(), { foreground: true }).foreground, true)
})

test('restoreState：要留着的灰字挂回原来那句话后面，照样是灰字 / 淡字、不带按钮；越界的收到头尾，坏的跳过（12-10 r5 P3-6）', () => {
  // 「照你放行过的」「已经拦下了」那几行 12-15 起不再记；老记录里留着的淡字照样画回来
  const state = restoreState(record({
    notes: [
      { text: '一行淡字', quiet: true, after: 2 },
      { text: '又一行淡字', quiet: true, after: 2 },
      { text: t('St607'), after: 4 },
      { text: '越界的', after: 99 },
      { text: '  ' }, null, '字',
    ],
  }))
  assert.deepEqual(state.flow.map((one) => [one.kind, one.round, one.text]), [
    ['user', 1, '写一份周报'], ['reply', 1, '做好了'],
    ['note', 1, '一行淡字'], ['note', 1, '又一行淡字'],
    ['user', 2, '再补一段'], ['reply', 2, '补好了'],
    ['note', 2, t('St607')], ['note', 2, '越界的'],
  ])
  const notes = toTaskView(state).blocks.filter((one) => one.kind === 'note')
  assert.deepEqual(notes.map((one) => [one.quiet === true, one.buttons.length]), [[true, 0], [true, 0], [false, 0], [false, 0]])
  // 老记录没有 notes：照旧
  assert.equal(restoreState(record()).flow.some((one) => one.kind === 'note'), false)
})

test('restoreState：最后一样是停下的那行，只补回「重试」、能接着做；后面还说过话的不补', () => {
  const stopNote = { text: t('St607'), stop: true, after: 4 }
  const state = restoreState(record({ notes: [stopNote] }))
  assert.equal(state.phase, 'stopped')
  assert.equal(state.prompt, '再补一段', '重试要那一轮的要求：最后一句我说的话')
  const last = toTaskView(state).blocks.filter((one) => one.kind === 'note').at(-1)
  // 停下那几行只给「重试」（12-15 审），不再有「继续」
  assert.deepEqual(last.buttons, [{ action: 'retry', label: t('output.retry') }])
  // 点「重试」能开下一轮，接着原来的会话重发那一轮的要求
  const again = reduceTask(state, { type: 'retry', runId: 'r9' })
  assert.equal(again.state.phase, 'working')
  assert.equal(again.start.prompt, '再补一段')
  assert.equal(again.start.resume, true)
  // 停下以后又说过话（停下那行不是最后一样）：不补钮，照旧是 done
  const later = restoreState(record({ notes: [{ ...stopNote, after: 2 }] }))
  assert.equal(later.phase, 'done')
  assert.ok(toTaskView(later).blocks.filter((one) => one.kind === 'note').every((one) => one.buttons.length === 0))
  // 不是停下的那种灰字在最后：不补
  assert.equal(restoreState(record({ notes: [{ text: '一行淡字', quiet: true, after: 4 }] })).phase, 'done')
})

test('restoreState：出错收场的那一轮：横幅是那句人话，「重试」钮照旧', () => {
  const state = restoreState(record({
    errors: [{ text: t('stops.broken'), code: 'Si601', raw: 'connect ECONNREFUSED', reason: 'network', phase: 'error', buttons: [{ action: 'retry', label: t('output.retry') }], after: 4 }],
  }))
  assert.equal(state.phase, 'error')
  assert.equal(state.prompt, '再补一段', '重试要那一轮的要求：最后一句我说的话')
  const banner = toTaskView(state).banner
  assert.equal(banner.level, 'block')
  assert.equal(banner.text, t('stops.broken'))
  assert.deepEqual(banner.buttons.map((one) => one.action), ['retry'])
  // 点「重试」能开下一轮；会话没坏就接着原来的会话
  const next = reduceTask(state, { type: 'retry', runId: 'r9' })
  assert.equal(next.state.phase, 'working')
  assert.equal(next.start.resume, true)
  // 老记录没有这一段：一律不算（宁可不提示，不误报）
  assert.equal(restoreState(record()).phase, 'done')
  // 错的是更早那一轮：横幅是最后那句话的事，不摆旧错
  const old = restoreState(record({ errors: [{ text: t('stops.broken'), code: 'Si601', reason: 'network', phase: 'error', buttons: [{ action: 'retry', label: t('output.retry') }], after: 2 }] }))
  assert.equal(old.phase, 'done')
})

test('restoreState：重试同一句：对话记录里不叠成两条气泡', () => {
  const state = restoreState({
    messages: [
      { role: 'me', text: '写一份周报', at: 100 },
      { role: 'me', text: '写一份周报', at: 200, retry: true },
      { role: 'it', text: '做好了', at: 300 },
    ],
  })
  assert.deepEqual(state.flow.map((one) => [one.kind, one.round]), [['user', 2], ['reply', 2]])
  assert.deepEqual(state.flow.filter((one) => one.kind === 'user').map((one) => one.text), ['写一份周报'])
})

test('restoreState：拼出来的状态直接能画：顶栏是那个文件夹，卡在最下面', () => {
  const view = toTaskView(restoreState(record()), { root: 'C:/桌伴' })
  assert.equal(view.phase, 'done')
  assert.equal(view.top.path.title, WS)
  assert.equal(view.top.path.open, WS)
  assert.equal(view.input.mode, 'continue', '能接着说')
  const last = view.blocks[view.blocks.length - 1]
  assert.equal(last.kind, 'card')
  assert.equal(last.card.name, '周报.docx')
})

test('restoreState：老记录分开记的范本和材料还能打开：拼成一列文件，范本排在前面，同一份只留一个', () => {
  const state = restoreState(record({
    resume: {
      place: { kind: 'folder', dir: 'C:/材料夹' },
      template: 'C:/材料夹/范本.docx',
      materials: ['C:/材料夹/甲.md', 'C:/材料夹/乙.md'],
      workspace: WS,
      outputDir: '',
      copied: [],
      chunks: null,
    },
  }))
  assert.deepEqual(state.place, { kind: 'folder', dir: 'C:/材料夹' })
  assert.deepEqual(state.files, [
    { path: 'C:/材料夹/范本.docx', name: '范本.docx', sent: false },
    { path: 'C:/材料夹/甲.md', name: '甲.md', sent: false },
    { path: 'C:/材料夹/乙.md', name: '乙.md', sent: false },
  ])
  assert.equal('template' in state, false)
  assert.equal('materials' in state, false)
  // 画出来就是三个小签，没有范本的记号
  assert.deepEqual(toTaskView(state).tags.map((one) => one.name), ['范本.docx', '甲.md', '乙.md'])
  // 老记录里范本也在材料里（或者重复）：只留一个；坏的条目滤掉
  const { files: _files, ...oldResume } = record().resume
  const twice = restoreState(record({ resume: { ...oldResume, template: 'C:/材料/甲.docx', materials: ['C:/材料/甲.docx', null, 3, 'C:/材料/乙.md'] } }))
  assert.deepEqual(twice.files.map((one) => one.name), ['甲.docx', '乙.md'])
  // 老记录只有范本、没有材料
  const onlyTpl = restoreState(record({ resume: { ...oldResume, template: 'C:/材料/范本.docx', materials: undefined } }))
  assert.deepEqual(onlyTpl.files.map((one) => one.name), ['范本.docx'])
  // 新记录记的 files 优先
  const both = restoreState(record({ resume: { ...record().resume, files: ['C:/新/甲.md'], template: 'C:/旧/范本.docx', materials: ['C:/旧/乙.md'] } }))
  assert.deepEqual(both.files.map((one) => one.path), ['C:/新/甲.md'])
  // 老记录打开后接着说：一列文件照常带上
  const next = reduceTask(state, { type: 'send', text: '再补一段', runId: 'h1' })
  assert.deepEqual(next.start.files, ['C:/材料夹/范本.docx', 'C:/材料夹/甲.md', 'C:/材料夹/乙.md'])
})

test('restoreState：拷进过工作区的材料算「已经给过模型了」（认得，但不跟着新一句再发）', () => {
  // 记录里挂着、也拷进过工作区的：模型见过了，标成 sent
  const given = restoreState(record())
  assert.deepEqual(given.files, [{ path: 'C:/材料/甲.docx', name: '甲.docx', sent: true }])
  // 挂着但没拷进去的（还没发出去）：还算待发，下一句带着走
  const pending = restoreState(record({ resume: { ...record().resume, copied: [] } }))
  assert.deepEqual(pending.files, [{ path: 'C:/材料/甲.docx', name: '甲.docx', sent: false }])
  // 小签上只摆待发的：这几份不再跟着新的一句走
  const next = reduceTask(given, { type: 'send', text: '再补一段', runId: 'h2' })
  assert.deepEqual(next.start.shown, [], '旧材料不跟着新的一句走')
  assert.deepEqual(next.start.files, ['C:/材料/甲.docx'], '工作区里那份拷贝还认得，不删')
})

test('restoreState：以前没收下的那份不挂回输入框（重开以后别跟着下一句走）', () => {
  // 一轮里有一份没收下的（12-15 起不拦大小、类型，还会跳过的只剩被占着、原件没了、.env）：
  // 气泡里那块灰着的小块没有路径（没拷进工作区），只认得名字
  const rec = record({
    messages: [
      { role: 'me', text: '看看这几份', at: 100, files: [
        { name: '被占着.xlsx', path: '', kind: '', skip: 'locked' },
        { name: '甲.docx', path: `${WS}/甲.docx`, kind: '' },
      ] },
      { role: 'it', text: '甲.docx 收下了', at: 200 },
    ],
    resume: {
      ...record().resume,
      files: ['C:/材料/被占着.xlsx', 'C:/材料/甲.docx', 'C:/材料/还没发.md'],
    },
  })
  const state = restoreState(rec)
  // 没收下的那份标成 sent（它从来没进过工作区），收下的那份照旧不挂，还没发的那份照旧待发
  assert.deepEqual(state.files, [
    { path: 'C:/材料/被占着.xlsx', name: '被占着.xlsx', sent: true },
    { path: 'C:/材料/甲.docx', name: '甲.docx', sent: true },
    { path: 'C:/材料/还没发.md', name: '还没发.md', sent: false },
  ])
  // 输入框上面的小签：只剩还没发的那一份
  assert.deepEqual(toTaskView(state).tags.map((one) => one.name), ['还没发.md'])
  // 气泡里那块照旧灰着、写着为什么没收下
  assert.equal(state.flow.find((one) => one.kind === 'user').files[0].skip, 'locked')
  const chip = toTaskView(state).blocks.find((one) => one.kind === 'user').files[0]
  assert.equal(chip.note, t('St412.chip', { why: t('St412.locked') }))
  // 老记录里记着已经不用的原因（图太大这种）：不炸，灰块上不写原因
  const older = restoreState(record({ messages: [{ role: 'me', text: '看看', at: 100, files: [{ name: '超大分辨率.png', path: '', kind: 'image', skip: 'imageBig' }] }] }))
  assert.equal(toTaskView(older).blocks.find((one) => one.kind === 'user').files[0].note, '')
})

test('restoreState：老记录和坏记录也不炸', () => {
  const none = restoreState(null)
  assert.equal(none.phase, 'done')
  assert.deepEqual(none.flow, [])
  assert.deepEqual(none.cards, [])
  assert.deepEqual(none.place, { kind: 'files', dir: '' })
  assert.equal(none.model, null)

  // 空消息跳过；开头就是它说的也归到第一轮；没路径的产出不出卡；
  // 记号还在（这一轮没收场，程序被关了）：补一行「程序被退出」，只带「重试」
  const odd = restoreState({
    messages: [{ role: 'it', text: '先说了一句' }, { role: 'me', text: '   ' }, { role: 'me', text: '干活' }],
    files: [{ name: '没路径' }, { path: `${OUT}/二稿.docx` }],
    open: { at: 100, runId: 'r1' },
  })
  assert.deepEqual(odd.flow.map((one) => [one.kind, one.round]), [['reply', 1], ['user', 1], ['note', 1]])
  assert.equal(odd.flow.at(-1).text, t('interrupted.note'))
  assert.deepEqual(odd.flow.at(-1).buttons.map((one) => one.action), ['retry'])
  assert.deepEqual(odd.cards.map((one) => one.name), ['二稿.docx'])

  // 老记录没有记号：不算被关掉
  const old = restoreState({ messages: [{ role: 'me', text: '干活' }] })
  assert.equal(old.flow.some((one) => one.kind === 'note'), false)
  assert.equal(old.interrupted, false)

  // 模型形状不对就当没选；地点不认的当随手
  const bad = restoreState({ model: { entry: '快' }, resume: { place: { kind: '别的', dir: 5 }, workspace: WS } })
  assert.equal(bad.model, null)
  assert.deepEqual(bad.place, { kind: 'files', dir: '' })
})
