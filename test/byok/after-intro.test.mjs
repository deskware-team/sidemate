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
