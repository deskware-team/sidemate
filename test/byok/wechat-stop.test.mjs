// 体验码登录成功、首次运行窗关掉，微信扫码那一边都不用在后台等着了
// （实测：用体验码登录以后，扫码还轮询了 10 分钟）。
// shell.mjs 起 electron，这里只读源码，断言接线在（跟 after-intro.test.mjs 一个写法）。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const shell = readFileSync(new URL('../../app/byok/shell.mjs', import.meta.url), 'utf8')

test('体验码登录成功：微信扫码不等了', () => {
  const handler = shell.slice(shell.indexOf("ipcMain.handle('byok:pass-login'"), shell.indexOf("ipcMain.handle('byok:pass-config'"))
  assert.ok(handler, '找不到输码那一段')
  const stop = handler.indexOf('wechatWaiter.stop(')
  assert.ok(stop > 0, '登录成功以后没有停掉扫码等待')
  assert.ok(stop > handler.indexOf('if (!back.ok)'), '停掉扫码要在判完输码成败以后')
})

test('首次运行窗关掉了：后台也不等扫码', () => {
  assert.match(shell, /firstWin\.on\('closed', \(\) => wechatWaiter\.stop\(/)
})
