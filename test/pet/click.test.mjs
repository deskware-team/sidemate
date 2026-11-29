// 小岛上的两种手势：点一下、拖文件进来。
// 点一下走开关：任务窗开着就收，收起不到半秒的别再弹出来；
// 拖文件照旧打开任务窗，把文件带进去。

import assert from 'node:assert/strict'
import test from 'node:test'
import { petClick, petDrop } from '../../app/pet/click.mjs'

test('点小岛：任务窗开着就收，「等你一句话」不动', () => {
  const calls = []
  const what = petClick({
    toggle: () => { calls.push('toggle'); return 'closed' },
    clearAsk: () => calls.push('clearAsk'),
  })
  assert.equal(what, 'closed')
  assert.deepEqual(calls, ['toggle'], '收窗的时候把「等你一句话」也收了')
})

test('点小岛：任务窗关着就开，「等你一句话」照旧收回去', () => {
  const calls = []
  const what = petClick({
    toggle: () => { calls.push('toggle'); return 'opened' },
    clearAsk: () => calls.push('clearAsk'),
  })
  assert.equal(what, 'opened')
  assert.deepEqual(calls, ['toggle', 'clearAsk'])
})

test('点小岛：红点亮着（有新新闻）就去开最新那份新闻，不走开关任务窗', () => {
  const calls = []
  const what = petClick({
    toggle: () => { calls.push('toggle'); return 'opened' },
    clearAsk: () => calls.push('clearAsk'),
    news: true,
    openNews: () => calls.push('openNews'),
    press: () => calls.push('press'),
  })
  assert.equal(what, 'news')
  assert.deepEqual(calls, ['press', 'openNews'], '被点那一下照旧缩一下，但不开关任务窗')
})

test('点小岛：红点没亮就照旧开关任务窗', () => {
  const calls = []
  const what = petClick({
    toggle: () => { calls.push('toggle'); return 'opened' },
    clearAsk: () => calls.push('clearAsk'),
    news: false,
    openNews: () => calls.push('openNews'),
  })
  assert.equal(what, 'opened')
  assert.deepEqual(calls, ['toggle', 'clearAsk'])
})

test('拖文件到小岛：照旧打开任务窗，文件带进去', () => {
  const calls = []
  const ok = petDrop({
    openTask: (detail) => calls.push(['open', detail]),
    clearAsk: () => calls.push(['clearAsk']),
    paths: ['C:/材料/周报.docx'],
    cell: 'materials',
  })
  assert.equal(ok, true)
  assert.deepEqual(calls, [['open', { paths: ['C:/材料/周报.docx'] }], ['clearAsk']])
})

test('浏览器、微信里拖来的图没有路径：带着字节打开任务窗', () => {
  const calls = []
  const image = { bytes: new Uint8Array([1, 2]), mime: 'image/png' }
  const ok = petDrop({
    openTask: (detail) => calls.push(['open', detail]),
    clearAsk: () => calls.push(['clearAsk']),
    paths: [],
    images: [image],
  })
  assert.equal(ok, true)
  assert.deepEqual(calls, [['open', { paths: [], images: [image] }], ['clearAsk']])
})

test('splitDropped：有路径的交路径，没路径的图读成字节，没路径又不是图的跳过', async () => {
  const { splitDropped } = await import('../../app/task/dropped.mjs')
  const file = (name, type, path) => ({ name, type, path, arrayBuffer: async () => new Uint8Array([7, 8]).buffer })
  const got = await splitDropped([
    file('周报.docx', '', 'C:/材料/周报.docx'),
    file('截图.png', 'image/png', ''),
    file('附件.eml', 'message/rfc822', ''),
  ], (one) => one.path)
  assert.deepEqual(got.paths, ['C:/材料/周报.docx'])
  assert.equal(got.images.length, 1)
  assert.equal(got.images[0].mime, 'image/png')
  assert.deepEqual([...got.images[0].bytes], [7, 8])
})

test('没拖到文件：不打开任务窗', () => {
  const calls = []
  const ok = petDrop({
    openTask: (detail) => calls.push(['open', detail]),
    clearAsk: () => calls.push(['clearAsk']),
    paths: [],
    cell: 'materials',
  })
  assert.equal(ok, false)
  assert.deepEqual(calls, [])
})
