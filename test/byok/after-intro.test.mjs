// 首次运行走完：小岛出场放完以后打开任务窗（12-10 王老板 P1-1：老引导撤了以后，「开始用」以后什么都不弹，
// 没人教他点屏幕顶上那双眼睛）。shell.mjs 起 electron，这里只读源码，断言接线在。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const shell = readFileSync(new URL('../../app/byok/shell.mjs', import.meta.url), 'utf8')
const main = readFileSync(new URL('../../app/main/main.mjs', import.meta.url), 'utf8')

test('出场放完才开任务窗，而且只在第一次走完首次运行时开', () => {
  assert.match(shell, /await playIntroOnce\(played, playIntro\)\s+if \(!played\) \{ try \{ afterIntro\(\) \}/)
  assert.match(shell, /if \(options\.afterIntro\) afterIntro = options\.afterIntro/)
})

test('主进程两处起首次运行都把「打开任务窗」交进去', () => {
  const calls = main.match(/begin\(\{[^}]*\}\)/g) || []
  assert.equal(calls.length, 2, calls.join(' | '))
  for (const one of calls) assert.match(one, /afterIntro: \(\) => task\?\.open\(\)/)
})

// 原在 test/guide/steps.test.mjs，app/guide 删了以后挪到这里（审计 #6）
test('出场只有一个口子；关于页只留「再认识一次桌伴」，旧的「再看一遍新手引导」不回来（12-17 ）', () => {
  const intro = main.match(/function playIntro\(\) \{[\s\S]*?\n\}/)?.[0] || ''
  assert.match(intro, /pet\?\.playIntro\?\.\(\)/)
  assert.match(main, /void playIntro\(\)/, '配好模型后第一次出场')
  const preload = readFileSync(new URL('../../app/settings/preload.cjs', import.meta.url), 'utf8')
  assert.doesNotMatch(preload, /tourReplay|guide:replay/)
  assert.match(preload, /meetAgain: \(\) => ipcRenderer\.send\('settings:meet-again'\)/)
  const html = readFileSync(new URL('../../app/settings/page.html', import.meta.url), 'utf8')
  assert.doesNotMatch(html, /id="tour-replay"/)
  assert.match(html, /id="meet-again"/)
  assert.doesNotMatch(shell, /replayIntro|replay/)
  assert.doesNotMatch(readFileSync(new URL('../../app/byok/page.js', import.meta.url), 'utf8'), /REPLAY/)
})
