// 右边面板「浏览器」页的主进程这头：不为了看一眼起宿主、只转看着的那个 bot 的画面、
// 点画面就算你在操作（第一下输入进接管、那一下照转给宿主）、页签和地址栏、关窗交还
import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanInput, wireSideBrowser } from '../../app/task/side-browser-ipc.mjs'
import { ZOOMS, pageWidthFor, zoomStep } from '../../app/task/side-browser.js'

function fakeIpc() {
  const handlers = new Map()
  return { on: (channel, fn) => handlers.set(channel, fn), emit: (channel, payload, sender = 'task') => handlers.get(channel)?.({ sender }, payload) }
}

function fakeHosts() {
  const running = new Set()
  const events = []
  const seen = { view: [], input: [], text: [], takeover: [], activate: [], open: [], navigate: [], ensure: [], close: [], aspect: [] }
  const panels = new Map()
  const panelOf = (botId) => {
    if (!panels.has(botId)) {
      const cbs = { frame: [], pages: [] }
      panels.set(botId, {
        cbs,
        view: (on, width, aspect) => { seen.view.push([botId, on, width]); seen.aspect.push(aspect) },
        closePage: (id) => seen.close.push([botId, id]),
        input: (event) => seen.input.push([botId, event]),
        text: (text) => seen.text.push([botId, text]),
        takeover: (on) => seen.takeover.push([botId, on]),
        activate: (id) => seen.activate.push([botId, id]),
        open: (url) => seen.open.push([botId, url]),
        navigate: (url) => seen.navigate.push([botId, url]),
        onFrame: (fn) => cbs.frame.push(fn),
        onPages: (fn) => cbs.pages.push(fn),
      })
    }
    return panels.get(botId)
  }
  return {
    running, seen, panels, panelOf,
    isRunning: (id) => running.has(id),
    // 冷启动那条路：ensure 顺手把宿主标成起着
    ensure: (id) => { seen.ensure.push(id); running.add(id); return Promise.resolve() },
    onEvent: (fn) => events.push(fn),
    fire: (event) => events.forEach((fn) => fn(event)),
  }
}

test('输入只认那几种、字段只留认得的', () => {
  assert.equal(cleanInput({ type: 'navigate', url: 'x' }), null)
  assert.deepEqual(cleanInput({ type: 'mouseDown', x: 3, y: '4', button: 'left', clickCount: 1, evil: 1 }), { type: 'mouseDown', x: 3, y: 4, button: 'left', clickCount: 1 })
  assert.deepEqual(cleanInput({ type: 'keyDown', keyCode: 'Enter', modifiers: ['control', 'sudo'] }), { type: 'keyDown', keyCode: 'Enter', modifiers: ['control'] })
})

test('看画面：宿主没起不去起它，起来了再要；只转看着的那个 bot 的画面；整张页面列表跟着状态发', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-take-'))
  try {
    const ipc = fakeIpc()
    const hosts = fakeHosts()
    const sent = []
    let bot = 'desk'
    wireSideBrowser({
      ipcMain: ipc, mine: (event) => event.sender === 'task', send: (channel, payload) => sent.push([channel, payload]),
      hosts, currentBot: () => bot, flagOf: (botId) => join(dir, 'takeover', botId),
    })
    ipc.emit('task:browser-view', { on: true, maxWidth: 700 })
    assert.deepEqual(hosts.seen.view, [], '宿主没起：不为了看一眼去起')
    assert.deepEqual(sent.at(-1), ['task:browser-state', { bot: 'desk', running: false, url: '', title: '', takeover: false, pages: [] }])
    // 宿主起来了（模型开始用浏览器）：这时候才要画面
    hosts.running.add('desk')
    hosts.fire({ type: 'started', botId: 'desk' })
    assert.deepEqual(hosts.seen.view, [['desk', true, 700]])
    // 页面和画面转给任务窗；别的 bot 的不转
    hosts.panels.get('desk').cbs.pages.forEach((fn) => fn([
      { id: 1, url: 'https://www.gov.cn/zhengce/', title: '中国政府网', active: false },
      { id: 2, url: 'https://baidu.com/', title: '百度', active: true },
    ]))
    assert.equal(sent.at(-1)[1].url, 'https://baidu.com/')
    assert.equal(sent.at(-1)[1].pages.length, 2)
    assert.equal(sent.at(-1)[1].pages[0].id, 1)
    hosts.panels.get('desk').cbs.frame.forEach((fn) => fn({ width: 640, height: 400, jpeg: Buffer.from([1]) }))
    assert.equal(sent.at(-1)[0], 'task:browser-frame')
    // 换了 bot（面板换去看新闻）：桌伴那边停画面、撤掉标记
    bot = 'news'
    ipc.emit('task:browser-view', { on: true })
    assert.deepEqual(hosts.seen.view.at(-1), ['desk', false, undefined])
    // 关桌伴：撤掉标记
    bot = 'desk'
    ipc.emit('task:browser-view', { on: true })
    ipc.emit('task:browser-takeover', { on: true })
    assert.ok(existsSync(join(dir, 'takeover', 'desk')))
    ipc.emit('task:browser-takeover', { on: false })
    assert.ok(!existsSync(join(dir, 'takeover', 'desk')))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('隐式接管：画面上第一下输入（按下、滚轮、按键、打字）进接管且照转给宿主；光移动不接管', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-take-'))
  try {
    const ipc = fakeIpc()
    const hosts = fakeHosts()
    const sent = []
    hosts.running.add('desk')
    wireSideBrowser({
      ipcMain: ipc, mine: (event) => event.sender === 'task', send: (channel, payload) => sent.push([channel, payload]),
      hosts, currentBot: () => 'desk', flagOf: (botId) => join(dir, 'takeover', botId),
    })
    ipc.emit('task:browser-view', { on: true })
    // 光在画面上晃鼠标（没按下）：不接管、不转
    ipc.emit('task:browser-input', { event: { type: 'mouseMove', x: 1, y: 1 } })
    assert.ok(!existsSync(join(dir, 'takeover', 'desk')), '移动不接管')
    assert.deepEqual(hosts.seen.input, [])
    // 按下第一下：挂上标记，这一下照转给宿主（不吞掉）
    ipc.emit('task:browser-input', { event: { type: 'mouseDown', x: 1, y: 1, button: 'left', clickCount: 1 } })
    assert.ok(existsSync(join(dir, 'takeover', 'desk')), '按下就接管')
    assert.deepEqual(hosts.seen.input, [['desk', { type: 'mouseDown', x: 1, y: 1, button: 'left', clickCount: 1 }]])
    assert.deepEqual(hosts.seen.takeover, [['desk', true]], '宿主那边锁住当前页')
    // 接管以后：移动、抬起也转
    ipc.emit('task:browser-input', { event: { type: 'mouseMove', x: 2, y: 2 } })
    assert.equal(hosts.seen.input.length, 2)
    // 交还以后再来一下移动：不转也不接管
    ipc.emit('task:browser-takeover', { on: false })
    ipc.emit('task:browser-input', { event: { type: 'mouseMove', x: 3, y: 3 } })
    assert.equal(hosts.seen.input.length, 2)
    assert.ok(!existsSync(join(dir, 'takeover', 'desk')))
    // 打字（输入法组好的词）也算第一下：进接管且照转
    ipc.emit('task:browser-text', { text: '人工智能' })
    assert.ok(existsSync(join(dir, 'takeover', 'desk')))
    assert.deepEqual(hosts.seen.text, [['desk', '人工智能']])
    // 宿主没起的时候按下：不接管、不转
    ipc.emit('task:browser-takeover', { on: false })
    hosts.running.delete('desk')
    ipc.emit('task:browser-input', { event: { type: 'mouseDown', x: 1, y: 1 } })
    assert.equal(hosts.seen.input.length, 2, '宿主没起：那一按下不转')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('人回对话里跟这个伙伴说话（12-16 夜自测 P1）：它的浏览器接管着就算交还，不替人说「登好了」；别的伙伴的不动', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-take-'))
  try {
    const ipc = fakeIpc()
    const hosts = fakeHosts()
    const back = []
    hosts.running.add('desk')
    const side = wireSideBrowser({
      ipcMain: ipc, mine: (event) => event.sender === 'task', send: () => {},
      hosts, currentBot: () => 'desk', flagOf: (botId) => join(dir, 'takeover', botId), onHandBack: (id) => back.push(id),
    })
    ipc.emit('task:browser-view', { on: true })
    ipc.emit('task:browser-input', { event: { type: 'keyDown', keyCode: 'A' } })
    assert.ok(existsSync(join(dir, 'takeover', 'desk')), '打了字：接管')
    side.free('news')
    assert.ok(existsSync(join(dir, 'takeover', 'desk')), '别的伙伴说话：不动')
    side.free('desk')
    assert.ok(!existsSync(join(dir, 'takeover', 'desk')), '跟它说话：交还，它的浏览器工具不再等')
    assert.deepEqual(hosts.seen.takeover, [['desk', true], ['desk', false]])
    assert.deepEqual(back, [], '不替人说「登好了」')
    side.free('desk')
    assert.deepEqual(hosts.seen.takeover.length, 2, '没在接管：什么都不做')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('起来时清掉上次崩了留下的接管标记', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-take-'))
  try {
    const flags = join(dir, 'takeover')
    mkdirSync(flags, { recursive: true })
    writeFileSync(join(flags, 'bot-desk'), '')
    wireSideBrowser({ ipcMain: fakeIpc(), mine: () => true, send: () => {}, hosts: null, currentBot: () => 'desk', flagOf: (botId) => join(flags, botId), flagDir: flags })
    assert.ok(!existsSync(join(flags, 'bot-desk')))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('「我来登录」：主进程直接看画面、接管；点「好了」才报 onHandBack，收面板、换页签不算', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-take-'))
  try {
    const ipc = fakeIpc()
    const hosts = fakeHosts()
    const back = []
    hosts.running.add('desk')
    const wired = wireSideBrowser({
      ipcMain: ipc, mine: (event) => event.sender === 'task', send: () => {},
      hosts, currentBot: () => 'desk', flagOf: (botId) => join(dir, 'takeover', botId), onHandBack: (botId) => back.push(botId),
    })
    // 面板还没开到浏览器那页：take() 自己去看、挂标记
    assert.equal(wired.take(), true)
    assert.ok(existsSync(join(dir, 'takeover', 'desk')))
    assert.deepEqual(hosts.seen.view.at(-1), ['desk', true, 960])
    // 面板那页随后跟上（同一个 bot）：还在接管
    ipc.emit('task:browser-view', { on: true, maxWidth: 700 })
    assert.ok(existsSync(join(dir, 'takeover', 'desk')))
    assert.equal(wired.take(), true, '已经在接管：再点一次也算')
    // 收面板：交还但不算登好了
    ipc.emit('task:browser-takeover', { on: false, hide: true })
    assert.ok(!existsSync(join(dir, 'takeover', 'desk')))
    assert.deepEqual(back, [])
    // 宿主那边：接管时锁住当前页、交还时放开
    assert.deepEqual(hosts.seen.takeover, [['desk', true], ['desk', false]])
    // 再接管、真点「好了」：报一次
    wired.take()
    ipc.emit('task:browser-takeover', { on: false })
    assert.deepEqual(back, ['desk'])
    // 没在接管时点交还：不报
    ipc.emit('task:browser-takeover', { on: false })
    assert.deepEqual(back, ['desk'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('关窗：正在操作就走交还（报 onHandBack、撤标记、停画面）；没在操作只停画面', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-take-'))
  try {
    const ipc = fakeIpc()
    const hosts = fakeHosts()
    const back = []
    hosts.running.add('desk')
    const wired = wireSideBrowser({
      ipcMain: ipc, mine: (event) => event.sender === 'task', send: () => {},
      hosts, currentBot: () => 'desk', flagOf: (botId) => join(dir, 'takeover', botId), onHandBack: (botId) => back.push(botId),
    })
    ipc.emit('task:browser-view', { on: true })
    // 没在操作：只停画面，不报
    wired.close()
    assert.deepEqual(back, [])
    assert.deepEqual(hosts.seen.view.at(-1), ['desk', false, undefined])
    // 正在操作：走交还
    ipc.emit('task:browser-view', { on: true })
    wired.take()
    assert.ok(existsSync(join(dir, 'takeover', 'desk')))
    wired.close()
    assert.ok(!existsSync(join(dir, 'takeover', 'desk')), '关窗撤掉标记')
    assert.deepEqual(back, ['desk'], '关窗也算交还')
    assert.deepEqual(hosts.seen.takeover, [['desk', true], ['desk', false]])
    assert.deepEqual(hosts.seen.view.at(-1), ['desk', false, undefined], '画面停了')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('地址栏回车：先进入再导航；不像网址的当搜索词；拦下的一律不开；宿主没起就新开一页', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-take-'))
  try {
    const ipc = fakeIpc()
    const hosts = fakeHosts()
    hosts.running.add('desk')
    wireSideBrowser({
      ipcMain: ipc, mine: (event) => event.sender === 'task', send: () => {},
      hosts, currentBot: () => 'desk', flagOf: (botId) => join(dir, 'takeover', botId),
    })
    ipc.emit('task:browser-view', { on: true })
    // 回车：先挂上标记（人在操作），再在当前页打开（没写协议的补 https://）
    ipc.emit('task:browser-navigate', { text: 'baidu.com' })
    assert.ok(existsSync(join(dir, 'takeover', 'desk')), '回车就算你在操作')
    assert.deepEqual(hosts.seen.navigate, [['desk', 'https://baidu.com']])
    // 搜索词：拼成必应搜索
    ipc.emit('task:browser-navigate', { text: '今天的新闻' })
    assert.deepEqual(hosts.seen.navigate.at(-1), ['desk', 'https://www.bing.com/search?q=%E4%BB%8A%E5%A4%A9%E7%9A%84%E6%96%B0%E9%97%BB'])
    // 拦下的（javascript:、about:）：不开也不动接管
    ipc.emit('task:browser-navigate', { text: 'javascript:alert(1)' })
    ipc.emit('task:browser-navigate', { text: 'about:blank' })
    assert.equal(hosts.seen.navigate.length, 2)
    // 不是这个窗口发来的（mine 不过）：不理
    ipc.emit('task:browser-navigate', { text: 'baidu.com' }, '别的窗口')
    ipc.emit('task:browser-activate', { id: 1 }, '别的窗口')
    ipc.emit('task:browser-newtab', {}, '别的窗口')
    assert.equal(hosts.seen.navigate.length, 2)
    assert.equal(hosts.seen.open.length, 0)
    assert.equal(hosts.seen.activate.length, 0)
    // 宿主没起（闲收了）：新开一页打开，起来了接着算人在操作
    ipc.emit('task:browser-takeover', { on: false })
    hosts.running.delete('desk')
    ipc.emit('task:browser-navigate', { text: 'https://www.gov.cn/zhengce/' })
    assert.deepEqual(hosts.seen.open, [['desk', 'https://www.gov.cn/zhengce/']], '宿主没起：新开一页')
    await new Promise((resolve) => setTimeout(resolve, 10))
    assert.ok(existsSync(join(dir, 'takeover', 'desk')), '起来了就算人在操作')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('地址栏回车先吞掉默认动作、再把焦点挪到画面（12-16 x17 P0：不吞的话换行落进输入格当打字发给页面，把刚打开的网址打断）', async () => {
  const { readFileSync } = await import('node:fs')
  const src = readFileSync(new URL('../../app/task/side-browser.js', import.meta.url), 'utf8')
  const at = src.indexOf("url.addEventListener('keydown'")
  assert.ok(at > 0)
  const body = src.slice(at, src.indexOf('\n  })', at))
  const stop = body.indexOf('event.preventDefault()')
  const focus = body.indexOf('ime.focus(')
  assert.ok(stop > 0 && focus > 0 && stop < focus, '回车先 preventDefault，再 ime.focus')
})

test('页签：只认现有页面里的 id；「＋」开一页空白页', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-take-'))
  try {
    const ipc = fakeIpc()
    const hosts = fakeHosts()
    hosts.running.add('desk')
    wireSideBrowser({
      ipcMain: ipc, mine: (event) => event.sender === 'task', send: () => {},
      hosts, currentBot: () => 'desk', flagOf: (botId) => join(dir, 'takeover', botId),
    })
    ipc.emit('task:browser-view', { on: true })
    hosts.panels.get('desk').cbs.pages.forEach((fn) => fn([
      { id: 1, url: 'https://a.com/', title: 'A', active: true },
      { id: 2, url: 'https://b.com/', title: 'B', active: false },
    ]))
    // 点页签：切过去（id 只认现有页面里的）
    ipc.emit('task:browser-activate', { id: 2 })
    assert.deepEqual(hosts.seen.activate, [['desk', 2]])
    // 不在列表里的 id：不理
    ipc.emit('task:browser-activate', { id: 99 })
    ipc.emit('task:browser-activate', { id: 'b.com' })
    ipc.emit('task:browser-activate', {})
    assert.equal(hosts.seen.activate.length, 1)
    // 「＋」：新开一页空白页（about:blank 只许这里用）
    ipc.emit('task:browser-newtab', {})
    assert.deepEqual(hosts.seen.open, [['desk', 'about:blank']])
    // 页签上的「×」（12-16 P0：页签关不掉）：关掉那一页；只认现有页面里的 id、只认这个窗口发来的
    ipc.emit('task:browser-close-tab', { id: 1 })
    assert.deepEqual(hosts.seen.close, [['desk', 1]])
    ipc.emit('task:browser-close-tab', { id: 99 })
    ipc.emit('task:browser-close-tab', { id: 'b.com' })
    ipc.emit('task:browser-close-tab', {})
    ipc.emit('task:browser-close-tab', { id: 2 }, '别的窗口')
    assert.equal(hosts.seen.close.length, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('缩放几档（12-16 用户：网页能缩放）：一档一档走、到头停住；不在档上的先落到档上；网页宽 = 画面区宽 ÷ 缩放', () => {
  assert.equal(zoomStep(1, 1), 1.1)
  assert.equal(zoomStep(1, -1), 0.9)
  assert.equal(zoomStep(2, 1), 2, '最大一档停住')
  assert.equal(zoomStep(0.5, -1), 0.5, '最小一档停住')
  assert.equal(zoomStep(0.95, 1), 1)
  assert.equal(zoomStep(0.95, -1), 0.9)
  assert.equal(zoomStep(3, -1), 2, '比最大还大：往小走落到最大那一档')
  assert.equal(zoomStep(3, 1), 2)
  assert.equal(zoomStep(0.1, 1), 0.5)
  assert.deepEqual([ZOOMS[0], ZOOMS.at(-1), ZOOMS.includes(1)], [0.5, 2, true])
  assert.equal(pageWidthFor(1084, 1), 1084, '100%：按画面区的宽排（实际大小）')
  assert.equal(pageWidthFor(1084, 1.25), 867)
  assert.equal(pageWidthFor(1084, 0.5), 2168)
  assert.equal(pageWidthFor(0, 1), 560, '量不到画面区：按 560 算')
})

test('画面填满（12-16 P0）：页面说的画面区高宽比、网页按多宽排带给宿主；起来时也带；不像样的夹住，没说就不带', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-take-'))
  try {
    const ipc = fakeIpc()
    const hosts = fakeHosts()
    hosts.running.add('desk')
    wireSideBrowser({
      ipcMain: ipc, mine: (event) => event.sender === 'task', send: () => {},
      hosts, currentBot: () => 'desk', flagOf: (botId) => join(dir, 'takeover', botId),
    })
    ipc.emit('task:browser-view', { on: true, maxWidth: 1000 })
    assert.deepEqual(hosts.seen.aspect, [{}], '页面没说：不带（宿主保持原样）')
    ipc.emit('task:browser-view', { on: true, maxWidth: 1000, aspect: 0.55, pageWidth: 867 })
    assert.deepEqual(hosts.seen.aspect.at(-1), { aspect: 0.55, pageWidth: 867 })
    ipc.emit('task:browser-view', { on: true, maxWidth: 1000, aspect: 40, pageWidth: 99999 })
    assert.deepEqual(hosts.seen.aspect.at(-1), { aspect: 3, pageWidth: 2560 }, '太长、太宽的夹住')
    ipc.emit('task:browser-view', { on: true, maxWidth: 1000, aspect: 0.01, pageWidth: 3 })
    assert.deepEqual(hosts.seen.aspect.at(-1), { aspect: 0.25, pageWidth: 400 }, '太扁、太窄的夹住')
    ipc.emit('task:browser-view', { on: true, maxWidth: 1000, aspect: 'abc', pageWidth: 'x' })
    assert.deepEqual(hosts.seen.aspect.at(-1), { aspect: 0.25, pageWidth: 400 }, '不像样的不改上一次的')
    ipc.emit('task:browser-view', { on: true, maxWidth: 1000, aspect: 0.6, pageWidth: 900 }, '别的窗口')
    assert.deepEqual(hosts.seen.aspect.at(-1), { aspect: 0.25, pageWidth: 400 }, '别的窗口说的不算')
    // 宿主重起（闲收了又起来）：照上一次的要画面
    hosts.fire({ type: 'started', botId: 'desk' })
    assert.deepEqual(hosts.seen.aspect.at(-1), { aspect: 0.25, pageWidth: 400 })
    // 画面最宽 2560（高分屏）
    ipc.emit('task:browser-view', { on: true, maxWidth: 4000 })
    assert.equal(hosts.seen.view.at(-1)[2], 2560)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('窗口最小化（12-16 「最小化再点开就卡死」）：只停画面，看的哪个 bot、接管都不动；还原了照上次的大小再要', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-take-'))
  try {
    const ipc = fakeIpc()
    const hosts = fakeHosts()
    hosts.running.add('desk')
    const side = wireSideBrowser({
      ipcMain: ipc, mine: (event) => event.sender === 'task', send: () => {},
      hosts, currentBot: () => 'desk', flagOf: (botId) => join(dir, 'takeover', botId),
    })
    ipc.emit('task:browser-view', { on: true, maxWidth: 1000, aspect: 0.6, pageWidth: 900 })
    ipc.emit('task:browser-takeover', { on: true })
    side.pause(true)
    assert.deepEqual(hosts.seen.view.at(-1), ['desk', false, 1000])
    assert.ok(existsSync(join(dir, 'takeover', 'desk')), '接管还在')
    side.pause(false)
    assert.deepEqual(hosts.seen.view.at(-1), ['desk', true, 1000])
    assert.deepEqual(hosts.seen.aspect.at(-1), { aspect: 0.6, pageWidth: 900 })
    // 没开浏览器功能（hosts 没给）：pause 什么都不做、不报错
    wireSideBrowser({ ipcMain: fakeIpc(), mine: () => true, send: () => {}, hosts: null, currentBot: () => 'desk', flagOf: () => '' }).pause(true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('openUrl（网页卡点开）：有网址相同的那一页就切过去，没有就新开一页；拦下的不开', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-take-'))
  try {
    const ipc = fakeIpc()
    const hosts = fakeHosts()
    hosts.running.add('desk')
    const wired = wireSideBrowser({
      ipcMain: ipc, mine: (event) => event.sender === 'task', send: () => {},
      hosts, currentBot: () => 'desk', flagOf: (botId) => join(dir, 'takeover', botId),
    })
    ipc.emit('task:browser-view', { on: true })
    hosts.panels.get('desk').cbs.pages.forEach((fn) => fn([
      { id: 3, url: 'https://www.gov.cn/zhengce/', title: '政策', active: true },
    ]))
    // 网址相同（没写协议的先补 https://）：切到那一页
    assert.equal(wired.openUrl('desk', 'www.gov.cn/zhengce/'), true)
    assert.deepEqual(hosts.seen.activate, [['desk', 3]])
    assert.deepEqual(hosts.seen.open, [], '有相同的页就不新开')
    // 没有相同的：新开一页打开
    assert.equal(wired.openUrl('desk', 'baidu.com'), true)
    assert.deepEqual(hosts.seen.open, [['desk', 'https://baidu.com']])
    // 拦下的：不开
    assert.equal(wired.openUrl('desk', 'javascript:alert(1)'), false)
    assert.equal(hosts.seen.open.length, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
