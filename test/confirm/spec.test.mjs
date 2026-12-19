// 桌伴自己画的问话框（app/confirm，12-15）：摆什么、按钮怎么排、关窗算点了哪个。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { specOf } from '../../app/confirm/spec.mjs'
import { quitAsk } from '../../app/task/quit-ask.mjs'

test('退出前问一声：「先不退」在左、描边、默认落在它上；「退出」在右、红底；关窗算先不退', () => {
  const ask = quitAsk([{ name: '桌伴', text: '【任务G】分两步做' }])
  const spec = specOf({ type: 'warning', title: '退出', message: ask.text, buttons: [ask.yes, ask.no], defaultId: 1, cancelId: 1 })
  assert.equal(spec.message, ask.text)
  assert.deepEqual(spec.buttons.map((one) => [one.label, one.index, one.kind, one.focus]), [[ask.no, 1, 'secondary', true], [ask.yes, 0, 'danger', false]])
  assert.equal(spec.cancel, 1)
})

test('只说一声（另存为没成）：一个钮，深色底，关窗也算点了它', () => {
  const spec = specOf({ type: 'info', title: '另存为', message: '文件不在了', buttons: ['知道了'] })
  assert.deepEqual(spec.buttons.map((one) => [one.label, one.index, one.kind, one.focus]), [['知道了', 0, 'primary', true]])
  assert.equal(spec.cancel, 0)
})

test('没给 cancelId / defaultId：关窗算最后一个，焦点也在它上；给错了也不越界', () => {
  const spec = specOf({ message: 'x', buttons: ['好', '不'], cancelId: 9, defaultId: -1 })
  assert.equal(spec.cancel, 1)
  assert.equal(spec.buttons.find((one) => one.focus).index, 1)
})

test('退出前问一声、另存为说一声都走桌伴自己的框，不用系统灰框', () => {
  const shell = readFileSync(new URL('../../app/task/shell.mjs', import.meta.url), 'utf8')
  assert.match(shell, /guardQuit\(\{\s*app, dialog: inAppDialog/)
  assert.doesNotMatch(shell, /dialog\.showMessageBox/)
  assert.doesNotMatch(readFileSync(new URL('../../app/task/quit-guard.mjs', import.meta.url), 'utf8'), /from 'electron'/)
})
