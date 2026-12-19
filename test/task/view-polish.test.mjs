// 0.5 任务窗的三处小改：
// - 对话按天分隔：每天第一句上面写「今天 / 昨天 / 12 月 5 日」，全是今天的不标（markDays）；
// - bot 的对话空着：摆它是谁，默认的两个加它自己的例子（自己建的、以前照现成伙伴建的不摆例子）；
// - 顶栏胶囊：别的 bot 有新消息时挂个小绿点（页面照源码断言）。

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { markDays, toTaskView } from '../../app/task/view.mjs'
import { createTask, reduceTask } from '../../app/task/state.mjs'
import { restoreState } from '../../app/task/history-open.mjs'
import { t } from '../../app/copy/copy.mjs'

const page = readFileSync(new URL('../../app/task/task.js', import.meta.url), 'utf8')
const starterView = readFileSync(new URL('../../app/task/starter-view.js', import.meta.url), 'utf8')
const html = readFileSync(new URL('../../app/task/task.html', import.meta.url), 'utf8')
const css = readFileSync(new URL('../../app/task/task.css', import.meta.url), 'utf8')

const NOW = new Date(2026, 11, 7, 17, 0).getTime()
const at = (month, day, hour = 9) => new Date(2026, month - 1, day, hour).getTime()

test('按天分隔：每天第一句标上哪天；全是今天的一条都不标', () => {
  const blocks = [
    { kind: 'user', at: at(12, 5), text: 'a' }, { kind: 'reply', text: 'ra' },
    { kind: 'user', at: at(12, 5, 15), text: 'b' }, { kind: 'reply', text: 'rb' },
    { kind: 'user', at: at(12, 6), text: 'c' },
    { kind: 'user', at: at(12, 7), text: 'd' }, { kind: 'reply', text: 'rd' },
  ]
  const out = markDays(blocks, NOW)
  assert.deepEqual(out.filter((one) => one.day).map((one) => [one.text, one.day]), [
    ['a', '12 月 5 日'], ['c', t('history.yesterday')], ['d', t('history.today')],
  ])
  assert.equal(out[2].day, undefined, '同一天的第二句不标')
  const todayOnly = [{ kind: 'user', at: at(12, 7, 9), text: 'x' }, { kind: 'user', at: at(12, 7, 16), text: 'y' }]
  assert.equal(markDays(todayOnly, NOW).some((one) => one.day), false, '一天之内的对话不用分')
  assert.equal(markDays([{ kind: 'user', at: 0, text: 'old' }], NOW).some((one) => one.day), false, '没记时间的不标')
  assert.equal(markDays([{ kind: 'user', at: new Date(2025, 0, 2).getTime(), text: 'z' }], NOW)[0].day, '2025 年 1 月 2 日', '不是今年的带年')
})

test('按天分隔：发出去的那句记着时间；从对话记录接上的也带着', () => {
  let s = createTask()
  s = reduceTask(s, { type: 'send', text: '你好', runId: 'r1' }).state
  assert.ok(s.flow[0].at > 0, '发出去那句记了时间')
  const restored = restoreState({ id: 'x', messages: [{ role: 'me', text: '前天说的', at: at(12, 5) }, { role: 'it', text: '好' }] })
  assert.equal(restored.flow[0].at, at(12, 5))
  const view = toTaskView(restored, { now: NOW })
  assert.equal(view.blocks[0].day, '12 月 5 日')
})

test('页面：带 day 的那句上面画一条分隔线', () => {
  assert.match(page, /if \(block\.day\) el\.append\(dayEl\(block\.day\)\)/)
  assert.match(starterView, /node\('div', 'daysep'\)/)
  assert.match(css, /\.daysep \{/)
})

const bots = (current, extra = []) => [
  { id: 'desk', name: '桌伴', color: '#1F1D1A', about: '什么活都能接', current: current === 'desk', status: '' },
  { id: 'news', name: '新闻', color: '#2F4F86', about: '盯新闻', current: current === 'news', status: '' },
  ...extra,
]

test('bot 的对话空着：摆它的名字和颜色（12-08 起不摆它管什么），加它自己的例子', () => {
  const empty = createTask()
  const desk = toTaskView(empty, { bots: bots('desk') }).starter
  assert.equal(desk.name, '桌伴')
  assert.equal('about' in desk, false)
  assert.ok(desk.color, '大头像用它的颜色')
  assert.deepEqual(desk.items, [t('starter.news'), t('starter.word'), t('starter.ppt')])
  const news = toTaskView(empty, { bots: bots('news') }).starter
  assert.deepEqual(news.items, ['a', 'b', 'c'].map((one) => t(`starter.bots.news.${one}`)))
  // 以前照现成伙伴建的（12-10 现成伙伴去掉了）：跟自己建的一样，不摆例子
  const gongwen = toTaskView(empty, { bots: bots('', [{ id: 'b1', name: '公文', color: '#000000', about: '写公文', current: true }]) }).starter
  assert.deepEqual(gongwen, { name: '公文', color: '#000000', title: t('starter.own'), items: [] })
  // 自己建的：没有例子，也没有「试试这样说」；名字下面一行灰字告诉用户怎么开头（12-10 r5）
  const mine = toTaskView(empty, { bots: bots('', [{ id: 'b2', name: '周报', color: '#000000', about: '每周五写周报', current: true }]) }).starter
  assert.deepEqual(mine, { name: '周报', color: '#000000', title: t('starter.own'), items: [] })
  // 说过话了就不摆
  const said = reduceTask(empty, { type: 'send', text: '你好', runId: 'r1' }).state
  assert.equal(toTaskView(said, { bots: bots('desk') }).starter, null)
  // 0.4 那种任务：照旧只有新用户摆
  assert.equal(toTaskView(empty, {}).starter, null)
  assert.deepEqual(toTaskView(empty, { starter: true }).starter, { title: t('starter.title'), items: [t('starter.news'), t('starter.word'), t('starter.ppt')] })
})

test('页面：空对话正中一个大头像、下面它的名字（12-08 定稿）', () => {
  assert.match(starterView, /node\('div', 'sintro'\)/)
  assert.match(starterView, /if \(starter\.title\)/)
  assert.match(page, /starterEl\(view\.starter, pickStarter, avatarEl\)/)
  assert.match(starterView, /avatar\(starter\.color, 'rava big'\)/)
  assert.match(css, /\.starter\.bot \{/)
})

test('它的浏览器（12-16 用户：图标常驻）：有浏览器功能就露（没起着也露）；起着并且在干活才点亮；没有 bot 的不露', () => {
  const empty = createTask()
  assert.equal(toTaskView(empty, { bots: bots('desk') }).top.browser, null, '没有浏览器功能：不露')
  assert.equal(toTaskView(empty, { bots: bots('desk'), browser: { on: false } }).top.browser, null)
  assert.deepEqual(toTaskView(empty, { bots: bots('desk'), browser: { on: true, running: false } }).top.browser, { busy: false, tip: t('top.browser') }, '没起着也露')
  assert.deepEqual(toTaskView(empty, { bots: bots('desk'), browser: { on: true, running: true } }).top.browser, { busy: false, tip: t('top.browser') })
  const working = reduceTask(empty, { type: 'send', text: '去网上查', runId: 'r1' }).state
  assert.deepEqual(toTaskView(working, { bots: bots('desk'), browser: { on: true, running: true } }).top.browser, { busy: true, tip: t('top.browserBusy') })
  assert.deepEqual(toTaskView(working, { bots: bots('desk'), browser: { on: true, running: false } }).top.browser, { busy: false, tip: t('top.browser') }, '在干活但浏览器没起：不点亮')
  assert.equal(toTaskView(empty, { browser: { on: true } }).top.browser, null, '0.4 那种任务没有')
  assert.match(html, /<button id="browserbtn" type="button" hidden>/)
  assert.match(page, /els\.browserbtn\.hidden = !view\.top\.browser/)
  assert.match(page, /els\.browserbtn\.addEventListener\('click', \(\) => act\(\{ type: 'browser-open' \}\)\)/)
})

test('左边一排伙伴的头像（0.5 B 方案）：有新消息的挂红点、眼睛往上看，旁边冒一句「有新消息」；顶上只写名字', () => {
  const rail = readFileSync(new URL('../../app/task/rail-view.js', import.meta.url), 'utf8')
  const railCss = readFileSync(new URL('../../app/task/rail.css', import.meta.url), 'utf8')
  assert.match(html, /<nav id="rail" hidden><\/nav>/)
  assert.doesNotMatch(html, /where-new/, '名字后面不再挂小绿点')
  assert.match(page, /const rail = createRail\(\{ host: \$\('#rail'\), panel, act \}\)/)
  assert.match(rail, /cell\.classList\.toggle\('unread', status === 'unread'\)/)
  assert.match(railCss, /\.rcell\.unread \.rava::after \{/)
  assert.equal(t('top.botUnread'), '有新消息')
  // 有伙伴时点名字不弹下拉（换伙伴在左边那一排），开关右边侧栏（12-11 r10：原来点了没反应）
  assert.match(page, /els\.wherebtn\.addEventListener\('click', \(\) => \{ if \(!hasBots\(\)\) historyView\.toggle\(\); else els\.sidebtn\.click\(\) \}\)/)
})

test('「＋」（12-10 现成伙伴去掉了）：点开就是标题和起名字的框，没有现成伙伴、没有「自己起个名字建一个」；视图里没有 presets', () => {
  const rail = readFileSync(new URL('../../app/task/rail-view.js', import.meta.url), 'utf8')
  const railCss = readFileSync(new URL('../../app/task/rail.css', import.meta.url), 'utf8')
  // 弹层里只有标题和表单；表单不藏起来，一点开输入框就拿到焦点
  assert.match(rail, /menu\.append\(title, form\)/)
  assert.doesNotMatch(rail, /form\.hidden/)
  assert.match(rail, /function openMenu\(\) \{[^}]*menu\.hidden = false;[^}]*input\.focus\(\)/)
  // 回车建（名字和选中的颜色一起给），空名字、超长、重名都不建（红字说清）；取消收起
  assert.match(rail, /if \(issue\) \{ sayProblem\(issue\); input\.focus\(\); return \}/)
  assert.match(rail, /act\(\{ type: 'new-bot', name, color \}\)/)
  assert.match(rail, /cancel\.addEventListener\('click', closeMenu\)/)
  assert.doesNotMatch(rail, /preset|setPresets|addOwn|rpresets|rown|rplus|rline/)
  assert.doesNotMatch(page, /setPresets/)
  // Esc、点外面照旧收起
  assert.match(page, /if \(rail\.isOpen\(\)\) \{ rail\.close\(\); return \}/)
  assert.match(page, /rail\.outside\(event\.target\)/)
  assert.doesNotMatch(railCss, /\.rpresets|\.rown|\.rplus|\.rline|\.rava\.dim|\.rrow|\.rwords/)
  assert.equal(t('top.addTitle'), t('top.newBot'))
  assert.equal('presets' in toTaskView(createTask(), { bots: bots('desk') }).top, false)
})

test('「＋」弹层能选颜色（12-10）：名字框下面一排色点，默认选用得最少的；键盘能选、读屏念颜色名；样子照齿轮那个小框', () => {
  const rail = readFileSync(new URL('../../app/task/rail-view.js', import.meta.url), 'utf8')
  const railCss = readFileSync(new URL('../../app/task/rail.css', import.meta.url), 'utf8')
  assert.equal(t('top.newBotName'), '给你的伙伴起个名字')
  assert.equal(t('top.newBotColor'), '伙伴的颜色')
  // 顺序：名字框、名字有问题的红字、色点、颜色撞了的红字、取消 / 建好；色点跟齿轮里一样是 16 个（app/bots/colors.mjs），每个念自己的颜色名
  assert.match(rail, /form\.append\(input, note, swatches, colorNote, actions\)/)
  assert.match(rail, /actions\.append\(cancel, ok\)/)
  assert.match(rail, /Object\.entries\(COLORS\)\.map\(\(\[key, hex\]\) =>/)
  assert.match(rail, /dot\.title = t\(`top\.colors\.\$\{key\}`\)/)
  assert.match(rail, /dot\.setAttribute\('aria-label', dot\.title\)/)
  // 单选按钮那一套：一组 radiogroup，选中的那个 aria-checked、只有它在 Tab 顺序里；左右键挪、上下键跳一行
  assert.match(rail, /swatches\.setAttribute\('role', 'radiogroup'\)/)
  assert.match(rail, /dot\.setAttribute\('role', 'radio'\)/)
  assert.match(rail, /dot\.setAttribute\('aria-checked', String\(on\)\)/)
  assert.match(rail, /dot\.tabIndex = on \? 0 : -1/)
  assert.match(rail, /ArrowLeft: \(at - 1 \+ n\) % n, ArrowRight: \(at \+ 1\) % n/)
  // 每次点开都默认选中用得最少的（跟 createBot 不给颜色时挑的同一个）
  assert.match(rail, /function openMenu\(\) \{ hidePop\(\); pickDot\(pickColor\(used\)\);/)
  assert.match(rail, /used = bots\.map\(\(one\) => one\.color\)/)
  // 样子跟齿轮小框一样：272 宽、一行 8 个 28 的圆点；贴底往上长，矮了滚、不出面板
  assert.match(railCss, /\.raddmenu \{[^}]*width: 272px; max-height: calc\(100% - 24px\); overflow-y: auto;/)
  assert.match(railCss, /\.raddmenu \.rswatches \{ display: grid; grid-template-columns: repeat\(8, 28px\); gap: 4px; \}/)
  assert.match(railCss, /\.raddmenu \.rswatch\.on \{ box-shadow: 0 0 0 1\.5px var\(--ink\); \}/)
})
