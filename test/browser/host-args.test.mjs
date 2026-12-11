import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseHostArgs, toPageXY, frameDelayMs } from '../../app/browser/host-args.mjs'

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
