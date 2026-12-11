// 宿主发页面列表的几道尺子（纯函数，不起真宿主也能测）：
// 网址和标题裁短、列表最多 20 个、最多每 250 毫秒发一次、同名下载不覆盖。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildPageList, clampText, createPagesSender, uniqueFileName,
  MAX_LIST_PAGES, MAX_PAGES, MAX_TITLE_CHARS, MAX_URL_CHARS,
} from '../../app/browser/host-args.mjs'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

test('网址截到 2048 个字符、标题截到 200 个字符', () => {
  assert.equal(MAX_URL_CHARS, 2048)
  assert.equal(MAX_TITLE_CHARS, 200)
  assert.equal(clampText('a'.repeat(3000), MAX_URL_CHARS).length, 2048)
  assert.equal(clampText('a'.repeat(100), MAX_URL_CHARS), 'a'.repeat(100))
  assert.equal(clampText(undefined, 10), '')
})

test('页面列表最多 20 个，按开的顺序排，当前页标出来', () => {
  const entries = []
  for (let i = 0; i < 30; i += 1) entries.push({ id: i + 1, url: `u${i}`, title: `t${i}`, order: 30 - i })
  const list = buildPageList(entries, 25)
  assert.equal(list.length, MAX_LIST_PAGES)
  assert.equal(list[0].id, 30) // order 小的在前
  assert.equal(list[0].active, false)
  const active = list.find((one) => one.id === 25)
  assert.equal(active.active, true)
})

test('页面列表里的网址和标题都裁短', () => {
  const list = buildPageList([{ id: 1, url: 'u'.repeat(5000), title: 't'.repeat(500), order: 1 }], 1)
  assert.equal(list[0].url.length, 2048)
  assert.equal(list[0].title.length, 200)
})

test('页面列表：内容没变不发', async () => {
  const pages = [{ id: 1, url: 'a', title: 't', order: 1 }]
  const sent = []
  const sender = createPagesSender({ read: () => pages, send: (list) => sent.push(list), intervalMs: 20 })
  sender.changed()
  assert.equal(sent.length, 1)
  sender.changed()
  await sleep(60)
  assert.equal(sent.length, 1)
  sender.stop()
})

test('页面列表：变了最多每 250 毫秒发一次，最后那次一定发出去', async () => {
  const pages = [{ id: 1, url: 'a', title: 't', order: 1 }]
  const sent = []
  const sender = createPagesSender({ read: () => pages, send: (list) => sent.push(list), intervalMs: 250 })
  sender.changed()
  assert.equal(sent.length, 1)
  // 疯狂改标题：4 秒里最多 16 次左右
  for (let i = 0; i < 500; i += 1) {
    pages[0].title = `t${i}`
    sender.changed()
  }
  await sleep(400)
  assert.ok(sent.length <= 4, `400 毫秒里发了 ${sent.length} 次`)
  // 最后的状态不能丢
  assert.equal(sent[sent.length - 1][0].title, 't499')
  sender.stop()
})

test('页面列表：flush 把攒着的最后那次立刻发出去', () => {
  const pages = [{ id: 1, url: 'a', title: 't', order: 1 }]
  const sent = []
  const sender = createPagesSender({ read: () => pages, send: (list) => sent.push(list), intervalMs: 250 })
  sender.changed()
  pages[0].url = 'b'
  sender.changed()
  sender.flush()
  assert.equal(sent.length, 2)
  assert.equal(sent[1][0].url, 'b')
  sender.stop()
})

test('同时最多 5 个页面', () => {
  assert.equal(MAX_PAGES, 5)
})

test('同名下载不覆盖：加 (1)、(2) 后缀', () => {
  const taken = new Set(['a.txt', 'a (1).txt'])
  assert.equal(uniqueFileName('a.txt', (one) => taken.has(one)), 'a (2).txt')
  assert.equal(uniqueFileName('b.txt', (one) => taken.has(one)), 'b.txt')
  assert.equal(uniqueFileName('noext', (one) => taken.has(one)), 'noext')
  assert.equal(uniqueFileName('.gitignore', (one) => taken.has(one)), '.gitignore')
})
