// 地址栏输入的判断（app/browser/address.mjs，纯函数）：只开 http/https，
// 没写协议的补 https://，不像网址的当搜索词，file:/javascript:/data:/chrome:/about: 一律拦。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolveAddress, loadableUrl } from '../../app/browser/address.mjs'

const bing = (word) => `https://www.bing.com/search?q=${encodeURIComponent(word)}`

test('放行：这些能打开（搜索词也拼好网址）', () => {
  const cases = [
    ['baidu.com', 'https://baidu.com'],
    ['www.gov.cn/zhengce', 'https://www.gov.cn/zhengce'],
    ['https://www.gov.cn/zhengce/', 'https://www.gov.cn/zhengce/'],
    ['http://example.com/a?b=1#c', 'http://example.com/a?b=1#c'],
    ['localhost:8080', 'https://localhost:8080'],
    ['www.gov.cn:443/zhengce', 'https://www.gov.cn:443/zhengce'],
    ['192.168.1.5:8080', 'https://192.168.1.5:8080'],
    ['  baidu.com  ', 'https://baidu.com'], // 前后带空格的网址
    ['  https://www.gov.cn/zhengce/  ', 'https://www.gov.cn/zhengce/'],
    ['今天的新闻', bing('今天的新闻')], // 没有点：当搜索词
    ['人工智能 是什么', bing('人工智能 是什么')], // 有空格：当搜索词
    ['HTTP://BAIDU.COM', 'http://BAIDU.COM'], // 协议大小写不敏感，只把协议换成小写
    ['https://www.bing.com/search?q=x', 'https://www.bing.com/search?q=x'],
    ['baidu', bing('baidu')], // 单个词、没有点：当搜索词
  ]
  for (const [input, want] of cases) {
    const got = resolveAddress(input)
    assert.equal(got.ok, true, `${input} 应该放行`)
    assert.equal(got.url, want, `${input} 应该变成 ${want}，实际 ${got.url}`)
  }
})

test('拦下：这些一律不开（about:blank 也只许「＋」内部用）', () => {
  const cases = [
    'javascript:alert(1)',
    'javascript:1', // 冒号后面正好是数字的钻空子写法
    'file:///C:/Windows',
    'file:123',
    'data:text/html,x',
    'data:12345',
    'chrome://settings',
    'about:blank',
    'about:config',
    'ftp://example.com',
    'view-source:https://example.com',
    'mailto:a@b.com',
    'https:', // 半截的
    'https://', // 没有主机名
    'https://ba idu.com', // 网址里带空格
    '',
    '   ',
    null,
  ]
  for (const input of cases) {
    assert.deepEqual(resolveAddress(input), { ok: false }, `${input} 应该拦下`)
  }
})

test('宿主那头 open / navigate 只认 http/https 和 about:blank', () => {
  assert.equal(loadableUrl('about:blank'), 'about:blank')
  assert.equal(loadableUrl('https://example.com'), 'https://example.com')
  assert.equal(loadableUrl('http://127.0.0.1:8080'), 'http://127.0.0.1:8080')
  assert.equal(loadableUrl('HTTPS://EXAMPLE.COM'), 'HTTPS://EXAMPLE.COM')
  assert.equal(loadableUrl('javascript:1'), '')
  assert.equal(loadableUrl('file:///C:/Windows'), '')
  assert.equal(loadableUrl('ftp://x'), '')
  assert.equal(loadableUrl(''), '')
  assert.equal(loadableUrl(null), '')
  assert.equal(loadableUrl(undefined), '')
})
