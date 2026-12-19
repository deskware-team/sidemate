// 0.5 UI 测试后修的几处输入区、对话区（12-09）：
// - 输入框的草稿一个伙伴一份：切走记下、切回放回，存进页面的 localStorage，重启还在（u4 P1-6、u5 P1-3）；
// - 挂着没发的小签按伙伴存盘（它自己的文件夹里），重启挂回去，文件不在了就丢掉（u5 P1-3）；
// - 对话区变矮时原本贴底的接着贴底，往上翻着的不动（u1 P1-4）；
// - 文件名整个摆上、按宽度省、留扩展名，停上去看全名（u1 P2-3）。

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { createDrafts } from '../../app/task/draft.mjs'
import { keepAtBottom } from '../../app/task/scroll.mjs'
import { nameEl } from '../../app/task/name-view.js'
import { createSession } from '../../app/task/session.mjs'
import { savePending, withPending } from '../../app/task/pending.mjs'
import { createTask, reduceTask, toTaskView } from '../../app/task/state.mjs'
import { botDir } from '../../app/bots/index.mjs'

const roots = []
after(() => {
  for (const dir of roots) { try { rmSync(dir, { recursive: true, force: true }) } catch { /* 删不掉留给系统 */ } }
})
const tempRoot = () => { const dir = mkdtempSync(join(tmpdir(), 'sidemate-keep-')); roots.push(dir); return dir }

// 假的 localStorage：页面重启（再建一个 createDrafts）时还是同一份
function fakeStore() {
  const map = new Map()
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k), map }
}

test('刚打进去、还没记在谁名下的字：草稿恢复不盖掉它（盖了用户的话就丢了）', () => {
  const store = fakeStore()
  const input = { value: '' }
  const drafts = createDrafts({ input, store })
  // 还没有伙伴（0.4 那种任务）：这时打的字没记在谁名下
  input.value = '刚打的字'
  // 视图换成有伙伴的：别用草稿盖掉刚打的字
  assert.equal(drafts.show('desk'), true)
  assert.equal(input.value, '刚打的字', '刚打的字没被草稿盖掉')
  // 它记在这个伙伴名下了：重开还在
  const input2 = { value: '' }
  const again = createDrafts({ input: input2, store })
  again.show('desk')
  assert.equal(input2.value, '刚打的字')
})

test('草稿一个伙伴一份：在 A 打的字切到 B 不跟过去，切回 A 还在；重启以后还在；发出去就清掉', () => {
  const store = fakeStore()
  const input = { value: '' }
  const drafts = createDrafts({ input, store })
  assert.equal(drafts.show('chat'), true)
  input.value = '草稿：这句只给陪聊'
  drafts.save()
  // 切到「周」：输入框换成它那份（空的），回车不会把陪聊的话发给它
  assert.equal(drafts.show('week'), true)
  assert.equal(input.value, '')
  input.value = '周报先放着'
  drafts.save()
  assert.equal(drafts.show('chat'), true)
  assert.equal(input.value, '草稿：这句只给陪聊')
  // 同一个伙伴重画：不动输入框
  input.value = '草稿：这句只给陪聊，再加半句'
  assert.equal(drafts.show('chat'), false)
  assert.equal(input.value, '草稿：这句只给陪聊，再加半句')
  drafts.save()
  // 重启：页面重新起来，第一次画就放回看着的那个伙伴的草稿
  const input2 = { value: '' }
  const again = createDrafts({ input: input2, store })
  again.show('week')
  assert.equal(input2.value, '周报先放着')
  again.show('chat')
  assert.equal(input2.value, '草稿：这句只给陪聊，再加半句')
  // 发出去了：输入框清空，草稿也清掉
  input2.value = ''
  again.save()
  assert.equal(createDrafts({ input: { value: '' }, store }).show('chat'), true)
  assert.equal([...store.map.keys()].some((k) => k.endsWith('chat')), false)
  // 0.4 那种任务（没有伙伴）：不存
  const plain = createDrafts({ input: { value: '随便' }, store })
  assert.equal(plain.show(''), false)
  plain.save()
  assert.equal(store.map.size, 1)
  // 存不上（localStorage 坏了）也不挡打字
  const broken = createDrafts({ input: { value: '' }, store: { getItem() { throw new Error('x') }, setItem() { throw new Error('x') }, removeItem() {} } })
  assert.doesNotThrow(() => { broken.show('chat'); broken.save() })
})

test('页面接线：换伙伴时换草稿、打字和发出去都存', () => {
  const page = readFileSync(new URL('../../app/task/task.js', import.meta.url), 'utf8')
  assert.match(page, /drafts\.show\(bot \? bot\.id : ''\)/)
  assert.ok((page.match(/drafts\.save\(\)/g) || []).length >= 2, '打字、改回文字都存')
  // 发出去的那句：主进程收下了才清输入框、清草稿（./send.mjs）
  const sender = readFileSync(new URL('../../app/task/send.mjs', import.meta.url), 'utf8')
  assert.match(sender, /drafts\.save\(\)/, '发出去那句收下了以后草稿也清')
  assert.match(page, /keepAtBottom\(els\.flow, \(\) => stick\)/)
})

test('挂着没发的小签按伙伴存盘：重启挂回去，发出去或去掉就不存；文件已经不在的丢掉', () => {
  const root = tempRoot()
  const deps = { root: () => root }
  const fileA = join(root, '买菜单.txt')
  const fileB = join(root, '请假条草稿.docx')
  writeFileSync(fileA, 'x')
  writeFileSync(fileB, 'x')
  const bot = { id: 'desk', name: '桌伴' }
  const one = createSession({ deps, newRunId: () => 'r1', bot })
  // 12-15 起拖进来什么都收（不再拦类型、大小）：拖放带的 skip 总是空的
  one.feed({ type: 'drop', files: [fileA, fileB], skip: {} })
  const saved = join(botDir(root, 'desk'), '.sidemate', 'pending.json')
  assert.equal(existsSync(saved), true, '存在伙伴自己的文件夹里')
  // 别的伙伴不受影响
  assert.deepEqual(toTaskView(createSession({ deps, newRunId: () => 'r2', bot: { id: 'week', name: '周' } }).state()).tags, [])
  // 重启：同一个伙伴的对话重新建起来，小签挂回去（都收下了，没有灰着的）
  const back = createSession({ deps, newRunId: () => 'r3', bot })
  const tags = toTaskView(back.state()).tags
  assert.deepEqual(tags.map((tag) => [tag.name, tag.off]), [['买菜单.txt', false], ['请假条草稿.docx', false]])
  assert.equal(back.state().phase, 'ready')
  // 去掉一份：存的也跟着少；文件被删了：重启时丢掉
  back.feed({ type: 'remove', path: fileB })
  unlinkSync(fileA) // 不用 rmSync：中文路径在 Node 24 上会崩
  const third = createSession({ deps, newRunId: () => 'r4', bot })
  assert.deepEqual(toTaskView(third.state()).tags, [])
  // 挂空了：那份存档也删掉
  writeFileSync(fileA, 'x')
  third.feed({ type: 'drop', files: [fileA] })
  assert.equal(existsSync(saved), true)
  third.feed({ type: 'remove', path: fileA })
  assert.equal(existsSync(saved), false)
})

test('存的小签挂回已经有对话的伙伴上：已经发过的不算，跟对话记录里的轮次不打架', () => {
  const root = tempRoot()
  const home = join(root, 'bot')
  mkdirSync(home, { recursive: true })
  const file = join(root, '名单.xlsx')
  writeFileSync(file, 'x')
  // 上次发过一份同名的、这次又挂上没发
  let s = reduceTask(createTask(), { type: 'drop', files: [file] }).state
  s = reduceTask(s, { type: 'send', text: '汇总一下', runId: 'r1' }).state
  s = reduceTask(s, { type: 'end', taskId: 'r1', status: 'done' }).state
  s = reduceTask(s, { type: 'drop', files: [file] }).state
  savePending(home, s)
  const restored = { ...createTask(), phase: 'done', round: 1, flow: s.flow, files: [{ path: file, name: '名单.xlsx' }] }
  const v = toTaskView(withPending(restored, home))
  assert.deepEqual(v.tags.map((tag) => tag.name), ['名单.xlsx'])
  assert.equal(v.phase, 'done')
  // 存档坏了：当没有
  writeFileSync(join(home, '.sidemate', 'pending.json'), '{坏的')
  assert.equal(withPending(restored, home), restored)
})

test('对话区变矮（横幅、输入框长高）：原本贴底的接着贴底；往上翻着看的不动', () => {
  const watchers = []
  global.ResizeObserver = class { constructor(fn) { this.fn = fn; watchers.push(this) } observe() {} disconnect() { this.off = true } }
  try {
    const el = { scrollTop: 300, scrollHeight: 712 }
    let stuck = true
    const stop = keepAtBottom(el, () => stuck)
    el.scrollHeight = 790
    watchers[0].fn()
    assert.equal(el.scrollTop, 790, '贴着底：变矮以后还贴底')
    stuck = false
    el.scrollTop = 120
    watchers[0].fn()
    assert.equal(el.scrollTop, 120, '往上翻着：不硬拽')
    stop()
    assert.equal(watchers[0].off, true)
  } finally {
    delete global.ResizeObserver
  }
  // 没有 ResizeObserver（老环境、测试）：不炸
  assert.doesNotThrow(() => keepAtBottom({}, () => true)())
})

// 一个够用的假节点
function fakeDoc() {
  const make = (tag) => ({ tag, className: '', title: '', children: [], _text: '', append(...more) { this.children.push(...more) }, set textContent(v) { this._text = v }, get textContent() { return this.children.length ? this.children.map((one) => one.textContent).join('') : this._text } })
  return { createElement: make }
}

test('文件名整个摆上：主名和扩展名分开（窄了按宽度省主名、扩展名一直在），停上去看全名', () => {
  const el = nameEl('关于召开2025年度工作总结会的通知.docx', 'nm', fakeDoc())
  assert.equal(el.className, 'nm fit')
  assert.equal(el.title, '关于召开2025年度工作总结会的通知.docx')
  assert.deepEqual(el.children.map((one) => [one.className, one.textContent]), [['stem', '关于召开2025年度工作总结会的通知'], ['ext', '.docx']])
  // 没扩展名、点开头、太长的「扩展名」：不拆
  assert.equal(nameEl('无扩展名', 'nm', fakeDoc()).children.length, 1)
  assert.equal(nameEl('.env', 'nm', fakeDoc()).children.length, 1)
  assert.equal(nameEl('v1.2 第三季度汇报', 'nm', fakeDoc()).children.length, 1)
  // 视图里小签、气泡里的小块都给整个名字（原来按 16 个字宽截成「关于召…知.docx」）
  const long = 'C:/材料/关于召开2025年度工作总结会的通知.docx'
  const v = toTaskView(reduceTask(createTask(), { type: 'drop', files: [long] }).state)
  assert.equal(v.tags[0].label, '关于召开2025年度工作总结会的通知.docx')
  const css = readFileSync(new URL('../../app/task/task.css', import.meta.url), 'utf8')
  assert.match(css, /\.fit \.stem \{[^}]*text-overflow: ellipsis/)
  assert.match(css, /\.fit \.ext \{ flex: none; \}/)
})
