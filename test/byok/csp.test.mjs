// 首次运行窗的 CSP：微信扫码那一屏的小程序码是 data: 图片（服务器给的、内置的固定码都是），
// CSP 不放行 data: 图片就是一张坏图（0.4.0 起就这样，微信扫码登录 11-30 打开后才露出来）。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const csp = (rel) => {
  const html = readFileSync(new URL(rel, import.meta.url), 'utf8')
  return (/http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html) || [])[1] || ''
}
const imgSrc = (policy) => (policy.split(';').map((one) => one.trim()).find((one) => one.startsWith('img-src')) || '').split(/\s+/).slice(1)

test('首次运行窗和设置窗都放行 data: 图片（微信扫码的小程序码）', () => {
  for (const page of ['../../app/byok/page.html', '../../app/settings/page.html']) {
    assert.ok(imgSrc(csp(page)).includes('data:'), `${page} 的 img-src 没有 data:`)
  }
})
