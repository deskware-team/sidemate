import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseHostArgs, toPageXY, frameDelayMs, pageSizeFor, buildPageList, loadErrorText, nextAfterClose, PAGE_MIN_WIDTH, PAGE_MAX_WIDTH, PAGE_MIN_HEIGHT, PAGE_MAX_HEIGHT } from '../../app/browser/host-args.mjs'

test('网页打不开说人话（12-16 用户：回车「没反应、还是 about:blank」）：错误码 → 哪种问题；被新跳转打断的不算', () => {
  assert.equal(loadErrorText(-105, 'https://www.baidux.com/a'), '打不开 www.baidux.com：找不到这个网站，看看网址有没有打错')
  assert.match(loadErrorText(-106, 'https://a.com/'), /电脑没联网/)
  assert.match(loadErrorText(-118, 'https://www.google.com/'), /^打不开 www\.google\.com：连接超时/)
  assert.match(loadErrorText(-102, 'https://a.com/'), /连不上这个网站/)
  assert.match(loadErrorText(-202, 'https://a.com/'), /安全证书有问题/)
  assert.match(loadErrorText(-999, 'https://a.com/'), /错误码 -999/)
  assert.equal(loadErrorText(-3, 'https://a.com/'), '', '被新的跳转打断：不算打不开')
  assert.equal(loadErrorText(0, 'https://a.com/'), '')
  assert.match(loadErrorText(-105, 'not a url'), /^打不开 not a url：/)
  const list = buildPageList([{ id: 1, order: 1, url: 'https://x.com/', title: '', error: '打不开 x.com：电脑没联网' }], 1)
  assert.equal(list[0].error, '打不开 x.com：电脑没联网')
  assert.equal(buildPageList([{ id: 2, order: 1, url: 'about:blank', title: '' }], 2)[0].error, '')
})

test('页面列表带上「正在加载」（12-16 P0：回车以后没动静）：只有 true 才算', () => {
  const list = buildPageList([
    { id: 1, order: 1, url: 'about:blank', title: '', loading: true },
    { id: 2, order: 2, url: 'https://a.com/', title: 'A', loading: 'yes' },
    { id: 3, order: 3, url: 'https://b.com/', title: 'B' },
  ], 1)
  assert.deepEqual(list.map((one) => [one.id, one.active, one.loading]), [[1, true, true], [2, false, false], [3, false, false]])
})

test('页面窗口多大（12-16 P0 画面填满 + 缩放）：宽是网页按多宽排、高 = 宽 × 画面区的高宽比；都夹住；比例不像样不改', () => {
  assert.deepEqual(pageSizeFor(0.625), { width: 1280, height: 800 }, '没给宽：老的 1280×800')
  assert.deepEqual(pageSizeFor(0.55, 1084), { width: 1084, height: 596 }, '100%：按画面区的宽排')
  assert.deepEqual(pageSizeFor(0.55, 867), { width: 867, height: 477 }, '125%：按窄一些排，看着变大')
  // 高被夹住时宽按比例跟着变：比例不变、画面照样填满（12-16 x17 P2：矮窗放大到 200% 左右出白边）
  assert.deepEqual(pageSizeFor(0.5, 100), { width: 720, height: PAGE_MIN_HEIGHT }, '太窄夹到 400，再太矮夹到 360、宽跟着放')
  assert.deepEqual(pageSizeFor(0.298, 575), { width: 1208, height: PAGE_MIN_HEIGHT }, '宽矮窗 200%：高夹到 360，宽跟着放到 1208')
  assert.deepEqual(pageSizeFor(2, 9999), { width: 1200, height: PAGE_MAX_HEIGHT }, '太宽夹到 2560，再太高夹到 2400、宽跟着缩')
  for (const [a, w] of [[0.298, 575], [0.525, 343], [0.4, 200], [3, 1000]]) {
    const got = pageSizeFor(a, w)
    assert.ok(Math.abs(got.height / got.width - a) < 0.01, `${a}×${w} 比例没变：${JSON.stringify(got)}`)
  }
  assert.ok(PAGE_MIN_WIDTH && PAGE_MAX_WIDTH)
  assert.deepEqual(pageSizeFor(0.6, 'x'), { width: 1280, height: 768 }, '宽不像样当没给')
  for (const bad of [0, -1, NaN, 'x', undefined, null, Infinity]) assert.equal(pageSizeFor(bad, 1000), null, String(bad))
  assert.deepEqual(pageSizeFor('0.7', '1000'), { width: 1000, height: 700 }, '字符串数字也认')
})

test('关掉当前页切到哪（照 Chrome，12-16 x17 P2）：右边那一页，右边没有就左边那一页；都关了是 null', () => {
  // 页签 [必应 1, *Example.com 2, 百度 3, Example.org 4]：关 2 → 百度 3（原来跳到最后开的 4）
  assert.equal(nextAfterClose([1, 3, 4], 2), 3)
  assert.equal(nextAfterClose([4, 1, 3], 2), 3, '没排好序也认')
  assert.equal(nextAfterClose([1, 2, 3], 4), 3, '关的是最右边那页：左边那一页')
  assert.equal(nextAfterClose([2, 3], 1), 2)
  assert.equal(nextAfterClose([], 1), null)
  assert.equal(nextAfterClose([5, 7], Infinity), 7, '不知道关的是哪页：最后开的')
})

test('参数齐全就解出来', () => {
  const got = parseHostArgs(['electron.exe', 'entry.mjs', '--browser-host', '--bot', 't1', '--profile', 'C:/p', '--downloads', 'C:/d'])
  assert.equal(got.ok, true)
  assert.equal(got.bot, 't1')
  assert.equal(got.profile, 'C:/p')
  assert.equal(got.downloads, 'C:/d')
})

test('--bot=t1 这种写法也认', () => {
  const got = parseHostArgs(['--bot=t1', '--profile=C:/p', '--downloads=C:/d'])
  assert.equal(got.ok, true)
  assert.equal(got.bot, 't1')
})

test('缺参数就被拒', () => {
  for (const argv of [
    [],
    ['--bot', 't1'],
    ['--bot', 't1', '--profile', 'C:/p'],
    ['--profile', 'C:/p', '--downloads', 'C:/d'],
  ]) {
    const got = parseHostArgs(argv)
    assert.equal(got.ok, false)
    assert.match(got.error, /缺少参数/)
  }
})

test('botId 不合法就被拒', () => {
  for (const bot of ['T1', 'bot_1', 'bot 1', '机器人', '']) {
    const got = parseHostArgs(['--bot', bot, '--profile', 'C:/p', '--downloads', 'C:/d'])
    assert.equal(got.ok, false)
  }
  assert.equal(parseHostArgs(['--bot', 'bot-1', '--profile', 'C:/p', '--downloads', 'C:/d']).ok, true)
})

test('画面上的坐标换回页面坐标', () => {
  const got = toPageXY({ x: 286, y: 93 }, { frameWidth: 960, frameHeight: 600, pageWidth: 1280, pageHeight: 800 })
  assert.deepEqual(got, { x: 381, y: 124 })
})

test('画面和页面一样大时坐标不变', () => {
  const got = toPageXY({ x: 10, y: 20 }, { frameWidth: 1280, frameHeight: 800, pageWidth: 1280, pageHeight: 800 })
  assert.deepEqual(got, { x: 10, y: 20 })
})

test('两帧之间不少于 66 毫秒', () => {
  assert.equal(frameDelayMs(1000, 1000, 66), 66)
  assert.equal(frameDelayMs(1030, 1000, 66), 36)
  assert.equal(frameDelayMs(1066, 1000, 66), 0)
  assert.equal(frameDelayMs(2000, 1000, 66), 0)
})
