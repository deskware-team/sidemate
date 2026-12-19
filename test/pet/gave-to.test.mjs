// 拖到小岛上的文件交给了谁：交的是当前伙伴（任务窗上次打开的那个），
// 但原来一点提示都没有。现在小岛冒一句「交给了{伙伴名}」，几秒后收回，别的照旧。

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { bubbleOf, createSayer } from '../../app/pet/bubble.mjs'
import { t } from '../../app/copy/copy.mjs'

test('拖到小岛上的文件：小岛说一句「交给了{伙伴名}」，几秒后收回，平时那几句回来', () => {
  let clock = 1000
  const timers = []
  const sayer = createSayer({
    now: () => clock,
    setTimer: (fn, ms) => { timers.push({ fn, at: clock + ms }); return timers.length - 1 },
    clearTimer: () => {},
  })
  // 说的那句：交给了谁
  assert.equal(t('island.gaveTo', { name: '桌伴' }), '交给了桌伴')
  assert.equal(sayer.say(t('island.gaveTo', { name: '桌伴' })), true)
  assert.equal(sayer.current().text, '交给了桌伴')
  // 没到期就一直说这句
  assert.equal(bubbleOf({ mode: 'idle', said: sayer.current() }, clock).text, '交给了桌伴')
  clock = 1000 + 3999
  assert.equal(bubbleOf({ mode: 'idle', said: sayer.current() }, clock).text, '交给了桌伴')
  // 到点了：收回，平时那几句回来
  clock = 1000 + 4000
  timers[0].fn()
  assert.equal(sayer.current(), null)
  assert.equal(bubbleOf({ mode: 'idle', said: sayer.current() }, clock).text, '拖个文件试试？')
  // 空的（没拖到东西）不说
  assert.equal(sayer.say(''), false)
})

test('壳那头：拖到小岛上收下了就说给了谁（当前伙伴），别的状态不冒这句', () => {
  const shell = readFileSync(new URL('../../app/pet/shell.mjs', import.meta.url), 'utf8')
  // 说这句：名字从当前伙伴那儿来（任务窗上次打开的那个）
  assert.match(shell, /sayer\.say\(t\('island\.gaveTo', \{ name \}\)\)/)
  assert.match(shell, /readCurrent\(root, dataPaths\(root\)\.bots\)/)
  // 收下了才说
  assert.match(shell, /if \(took && name\) sayer\.say/)
})
