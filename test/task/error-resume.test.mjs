import assert from 'node:assert/strict'
import test from 'node:test'
import { createTask, reduceTask, toTaskView } from '../../app/task/state.mjs'
import { restoreState } from '../../app/task/history-open.mjs'
import { t } from '../../app/copy/copy.mjs'

// 出错以后用户没点「重试」、直接说下一句：会话没坏就接着原来的会话
const working = (text = '干活', runId = 'w1') => reduceTask(createTask(), { type: 'send', text, runId }).state

const said = (state, text, runId) => reduceTask(state, { type: 'send', text, runId }).state

test('1 网络不通、出错以后直接说下一句：还是原来那段会话', () => {
  let s = working('先说一条规矩', 'r1')
  s = reduceTask(s, { type: 'error', taskId: 'r1', reason: 'network' }).state
  assert.equal(s.phase, 'error')
  const next = reduceTask(s, { type: 'send', text: '接着说', runId: 'r2' })
  assert.equal(next.start.resume, true, '接着原来的会话，前面的规矩、暗号都还在')
  assert.equal(next.start.round, 2)
  assert.equal(next.start.prompt, '接着说')
  assert.equal(next.state.phase, 'working')
})

test('2 密钥不对、额度用完：还是接着原来的会话', () => {
  for (const reason of ['key', 'quota', 'crash', 'other']) {
    let s = working('先说一条规矩', 'r1')
    s = reduceTask(s, { type: 'error', taskId: 'r1', reason, raw: 'boom' }).state
    const next = reduceTask(s, { type: 'send', text: '接着说', runId: 'r2' })
    assert.equal(next.start.resume, true, `${reason} 以后接着原来的会话`)
  }
})

test('3 通行证退出了：还是接着原来的会话', () => {
  let s = working('先说一条规矩', 'r1')
  s = reduceTask(s, { type: 'error', taskId: 'r1', reason: 'pass' }).state
  const next = reduceTask(s, { type: 'send', text: '接着说', runId: 'r2' })
  assert.equal(next.start.resume, true)
})

test('4 服务忙（停在这儿）以后直接说下一句：还是接着原来的会话', () => {
  let s = working('先说一条规矩', 'r1')
  s = reduceTask(s, { type: 'error', taskId: 'r1', reason: 'busy' }).state
  assert.equal(s.phase, 'paused')
  const next = reduceTask(s, { type: 'send', text: '接着说', runId: 'r2' })
  assert.equal(next.start.resume, true)
})

test('5 这一句太长：下一句开新会话（这句已经进了会话，接着发永远再错），上一轮那个粘贴文件不跟着发', () => {
  let s = createTask()
  s = reduceTask(s, { type: 'paste', files: [{ path: 'C:/粘贴/贴的文字-1.md', name: '贴的文字-1.md', kind: 'text', sub: '5 万字' }] }).state
  s = said(s, '照这份写', 'r1')
  // 悄悄重来过一次还是不行：横幅停在「模型请求失败」+「重试」
  s = reduceTask(s, { type: 'error', taskId: 'r1', reason: 'tooLong', dshCode: 'CONTEXT_WINDOW_EXCEEDED' }).state
  assert.equal(s.phase, 'error')
  assert.equal(s.flow.at(-1).text, t('stops.fail'))
  assert.deepEqual(s.flow.at(-1).buttons.map((one) => one.action), ['retry'])
  const next = reduceTask(s, { type: 'send', text: '拆开说：先说第一段', runId: 'r2' })
  assert.equal(next.start.resume, false, '那个会话接不下去了：开新的')
  assert.equal(next.start.recover, 'tooLong', '记着这一轮为什么废：桌伴好指对话记录给模型')
  assert.deepEqual(next.start.shown, [], '上一轮那个粘贴文件不跟着下一句发（发过去照样错）')
  assert.deepEqual(next.start.files, ['C:/粘贴/贴的文字-1.md'], '任务里挂过的还是那份，但不重发')
})

test('5b 服务说「user input too long」（码只说请求有问题）：也算这一句太长，下一句开新会话', () => {
  let s = working('先说一条规矩', 'r1')
  s = reduceTask(s, { type: 'error', taskId: 'r1', reason: 'other', raw: 'user input too long, 67185 tokens exceeds max 32768' }).state
  assert.equal(s.flow.at(-1).reason, 'tooLong')
  const next = reduceTask(s, { type: 'send', text: '拆开说', runId: 'r2' })
  assert.equal(next.start.resume, false)
  assert.equal(next.start.recover, 'tooLong')
})

test('5c 那张图不行（太大、坏图）：图已经进了会话，接着发永远再错，下一句开新会话', () => {
  let s = working('先说一条规矩', 'r1')
  s = reduceTask(s, { type: 'error', taskId: 'r1', reason: 'other', raw: 'invalid image: unsupported format' }).state
  assert.equal(s.flow.at(-1).reason, 'badImage')
  const next = reduceTask(s, { type: 'send', text: '换个说法', runId: 'r2' })
  assert.equal(next.start.resume, false, '那个会话接不下去了：开新的')
  assert.equal(next.start.recover, 'badImage')
})

test('5c2 图不行、会话那头悄悄重来：附件不重发，但 recoverFiles 点名上一轮带的那几份（12-15 x8e：不然模型拿以前的图来答）', () => {
  let s = reduceTask(createTask(), { type: 'drop', files: ['C:/材料/以前的截图.png'] }).state
  s = said(s, '记住这张', 'r1')
  s = reduceTask(s, { type: 'end', taskId: 'r1', status: 'done' }).state
  s = reduceTask(s, { type: 'drop', files: ['C:/材料/坏图.png'] }).state
  s = said(s, '图里是什么', 'r2')
  s = reduceTask(s, { type: 'error', taskId: 'r2', reason: 'other', raw: 'invalid image: unsupported format' }).state
  assert.equal(s.flow.at(-1).reason, 'badImage')
  const next = reduceTask(s, { type: 'retry', runId: 'r3', auto: true })
  assert.equal(next.start.recover, 'badImage')
  assert.deepEqual(next.start.recoverFiles, ['C:/材料/坏图.png'], '只点名这一句带的，不带以前那张')
  assert.ok(!next.start.shown.includes('C:/材料/坏图.png'), '坏图不当附件重发')
})

test('5c4 停下以后点「重试」：start.cut，给模型的话前面说被打断过；出错以后的重试不带（12-15 x8c）', () => {
  let s = working('写一份周报', 'r1')
  s = reduceTask(s, { type: 'end', taskId: 'r1', status: 'cancelled', note: 'user' }).state
  const again = reduceTask(s, { type: 'retry', runId: 'r2' })
  assert.equal(again.start.cut, true, '被停下过')
  assert.equal(again.start.prompt, '写一份周报', '还是用户原来那句')
  let e = working('写一份周报', 'r1')
  e = reduceTask(e, { type: 'error', taskId: 'r1', reason: 'network' }).state
  assert.equal(reduceTask(e, { type: 'retry', runId: 'r2' }).start.cut, undefined, '出错不算被打断')
})

test('5c3 recoverPrompt：图不行时把那几份的名字写进给模型的话；别的原因不写', async () => {
  const { recoverPrompt } = await import('../../app/task/broken.mjs')
  const ws = 'C:/桌伴/bots/desk/files'
  const out = recoverPrompt('badImage', '图里是什么', { workspace: ws, home: 'C:/桌伴/bots/desk', files: ['received\\坏图.png'] })
  assert.ok(out.includes(t('newTalkFiles', { list: 'received\\坏图.png' })), out)
  assert.ok(out.endsWith('图里是什么'))
  const long = recoverPrompt('tooLong', '接着说', { workspace: ws, home: 'C:/桌伴/bots/desk', files: ['received\\贴的文字-1.md'] })
  assert.ok(!long.includes('received\\贴的文字-1.md'), long)
})

test('5d 重开对话：最后一样是「这一句太长」那一轮的错（模型请求失败），下一句照样开新会话', () => {
  const rec = {
    version: 1,
    id: '20261215-033000-001',
    title: '写周报',
    folder: 'C:/桌伴/任务/20261215-033000-001',
    kind: 'task',
    startedAt: 1,
    updatedAt: 2,
    sessionId: 'sess-9',
    messages: [
      { role: 'me', text: '暗号是蓝鲸', at: 1 },
      { role: 'it', text: '好', at: 2 },
      { role: 'me', text: '这一句太长', at: 3 },
    ],
    errors: [{ after: 3, text: t('stops.fail'), code: 'Si413', raw: 'user input too long', reason: 'tooLong', phase: 'error', buttons: [{ action: 'retry', label: t('output.retry') }] }],
  }
  const state = restoreState(rec)
  assert.equal(state.phase, 'error')
  assert.equal(toTaskView(state).banner.text, t('stops.fail'))
  assert.deepEqual(toTaskView(state).banner.buttons.map((one) => one.action), ['retry'])
  const next = reduceTask(state, { type: 'send', text: '二加二等于几', runId: 'r1' })
  assert.equal(next.start.resume, false, '重开以后也知道那个会话废了')
  assert.equal(next.start.recover, 'tooLong')
})

test('5e 出错以后：前面挂过的旧小签不挂回输入框；这一轮自己带的、还没发出去的那份留着', () => {
  let s = createTask()
  s = reduceTask(s, { type: 'paste', files: [{ path: 'C:/粘贴/贴的文字-1.md', name: '贴的文字-1.md', kind: 'text' }] }).state
  s = said(s, '照这份写', 'r1')
  s = reduceTask(s, { type: 'error', taskId: 'r1', reason: 'tooLong' }).state
  assert.deepEqual(toTaskView(s).tags, [], '发出去的那份不挂回来')
  s = reduceTask(s, { type: 'paste', files: [{ path: 'C:/粘贴/还没发.md', name: '还没发.md', kind: 'text' }] }).state
  assert.deepEqual(toTaskView(s).tags.map((one) => one.name), ['还没发.md'], '还没发出去的那份留着')
})

test('6 会话废了（工具调用对不上）：下一句开新会话', () => {
  let s = working('先说一条规矩', 'r1')
  s = reduceTask(s, { type: 'error', taskId: 'r1', reason: 'toolcall' }).state
  const next = reduceTask(s, { type: 'send', text: '接着说', runId: 'r2' })
  assert.equal(next.start.resume, false, '那个会话接不下去了，开新的')
})

test('7 dsh 说会话没了（会话不存在）：下一句开新会话', () => {
  let s = working('先说一条规矩', 'r1')
  s = reduceTask(s, { type: 'error', taskId: 'r1', reason: 'other', raw: 'session not found' }).state
  const next = reduceTask(s, { type: 'send', text: '接着说', runId: 'r2' })
  assert.equal(next.start.resume, false, '会话没了，开新的')
})

test('7b dsh 说会话没了，走的是 DeepSeek 线路（横幅接原话的那种）：下一句也开新会话', () => {
  for (const route of ['deepseek', 'sidepass']) {
    let s = working('先说一条规矩', 'r1')
    s = reduceTask(s, { type: 'error', taskId: 'r1', reason: 'other', route, raw: 'session not found' }).state
    const next = reduceTask(s, { type: 'send', text: '接着说', runId: 'r2' })
    assert.equal(next.start.resume, false, route)
  }
})

test('8 重试跟「直接说下一句」同一套判断：会话废了的重试也开新会话', () => {
  let s = working('先说一条规矩', 'r1')
  s = reduceTask(s, { type: 'error', taskId: 'r1', reason: 'toolcall' }).state
  assert.equal(reduceTask(s, { type: 'retry', runId: 'r2' }).start.resume, false)
  let n = working('先说一条规矩', 'r3')
  n = reduceTask(n, { type: 'error', taskId: 'r3', reason: 'network' }).state
  assert.equal(reduceTask(n, { type: 'retry', runId: 'r4' }).start.resume, true)
})
