// 回话里的链接和图片找得快：一行里很多没配上的 [、网址后面一长串句读，也不卡。
// 原来两处是平方级的（app/task/markdown.mjs）：
// 1. 链接的正则：每个没配上 ] 的 [ 都往后扫到行尾——6 万字一行、2 万个「[a 」要 0.69 秒；
// 2. trimTail：网址尾巴上的句读去一个、整串括号数一遍——网址后面跟 6 万个「.」要 1.4 秒。
// 下面留着原来的写法当标准答案：新的写法在随机字上逐个对比，结果必须一模一样。

import assert from 'node:assert/strict'
import test from 'node:test'

test('CRLF 和开头带 BOM 的 md：标题、列表、引用照样认（Windows 上写的 md 多是这样）', async () => {
  const { markdownBlocks } = await import('../../app/task/markdown.mjs')
  const lf = markdownBlocks('# 标题\n\n- 一\n- 二\n\n> 引用').map((b) => b.type)
  assert.deepEqual(markdownBlocks('\uFEFF# 标题\r\n\r\n- 一\r\n- 二\r\n\r\n> 引用').map((b) => b.type), lf)
  assert.deepEqual(markdownBlocks('# 标题\r\r- 一\r- 二\r\r> 引用').map((b) => b.type), lf)
})
import * as md from '../../app/task/markdown.mjs'

const { httpUrl, imageKind, markdownBlocks } = md

// ───────── 原来的写法（原样）

const REF_LINK = /(!?)\[([^\]\n]*)\]\(([^()\s]+)\)|(https?:\/\/[^\s<>()]+)/gi
const REF_TAIL = /[.,;:!?、。，；：！？"”'’』」》]/

function referenceTrimTail(url) {
  let end = url.length
  while (end > 0) {
    const ch = url[end - 1]
    const head = url.slice(0, end)
    const opens = (head.match(/[(（]/g) || []).length
    const closes = (head.match(/[)）]/g) || []).length
    if (!REF_TAIL.test(ch) && !((ch === ')' || ch === '）') && closes > opens)) break
    end -= 1
  }
  return url.slice(0, end)
}

function referenceSplitLinks(text) {
  const out = []
  let last = 0
  for (const hit of text.matchAll(REF_LINK)) {
    const image = hit[1] === '!'
    const bare = hit[4] !== undefined
    const url = bare ? referenceTrimTail(hit[4]) : httpUrl(hit[3])
    if (image) {
      if (hit.index > last) out.push({ text: text.slice(last, hit.index) })
      if (imageKind(hit[3]) !== 'other') out.push({ text: hit[2] || hit[3], image: hit[3] })
      last = hit.index + hit[0].length
      continue
    }
    if (!url && !bare) {
      if (hit.index > last) out.push({ text: text.slice(last, hit.index) })
      out.push({ text: hit[2] || hit[3] })
      last = hit.index + hit[0].length
      continue
    }
    if (!url) continue
    if (hit.index > last) out.push({ text: text.slice(last, hit.index) })
    out.push({ text: bare || !hit[2] ? url : hit[2], link: url })
    last = hit.index + (bare ? url.length : hit[0].length)
  }
  if (last < text.length) out.push({ text: text.slice(last) })
  if (out.length) return out
  return last >= text.length ? [] : [{ text }]
}

// 一次匹配摊成能直接比的样子：下标、整段、四组
const shape = (hit) => ({ index: hit.index, all: hit[0], g1: hit[1], g2: hit[2], g3: hit[3], g4: hit[4] })

// 固定种子的随机数：每次跑出来的字一样，出错了能复现
function random(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// 专挑会撞上规矩的字：方括号、圆括号（含全角）、感叹号、各种大小写的网址头、空白（含全角空格、换行）、句读、尖括号
const PIECES = [
  '[', '[', ']', ']', '(', ')', '（', '）', '!', '![', '](', ')', 'x', 'a.png', '图',
  'http://', 'https://', 'HTTPS://', 'hTtP://', 'http:/', 'https:', 'ftp://', 'h',
  ' ', '\u3000', '\n', '\t', '.', '。', '，', '!', '?', '”', '<', '>', ':', '/', 'example.com',
]

function randomText(next, length) {
  let out = ''
  while (out.length < length) out += PIECES[Math.floor(next() * PIECES.length)]
  return out
}

test('新的写法跟原来的一模一样：找到的链接和图片（下标、整段、四组）、去句读、拆出来的片段', () => {
  assert.equal(typeof md.linkHits, 'function', 'markdown.mjs 要导出 linkHits（整段只扫一遍）')
  assert.equal(typeof md.trimTail, 'function', 'markdown.mjs 要导出 trimTail')
  assert.equal(typeof md.splitLinks, 'function', 'markdown.mjs 要导出 splitLinks')
  const next = random(20261203)
  for (let round = 0; round < 3000; round += 1) {
    const text = randomText(next, 1 + Math.floor(next() * 60))
    const label = JSON.stringify(text)
    assert.deepEqual(md.linkHits(text).map(shape), [...text.matchAll(REF_LINK)].map(shape), label)
    assert.deepEqual(md.splitLinks(text), referenceSplitLinks(text), label)
    assert.equal(md.trimTail(text), referenceTrimTail(text), label)
  }
})

test('几个写得出来的例子：跟原来一样', () => {
  for (const text of [
    '看 [官网](https://example.com/a) 和 https://example.org/x。',
    '![图](图1.png) 和 ![网上](https://example.com/a.png)',
    '[a [b](http://x.cn) 嵌着的',
    '![[x](http://y.cn)',
    '网址（https://example.com/a（b）c））。。',
    '[1] [2] [没配上 [也没 https://a.cn/b.,;:!?',
    '[a](b c) [a]() [](x) [x](y)z',
  ]) {
    assert.deepEqual(md.splitLinks(text), referenceSplitLinks(text), text)
  }
})

test('一行里很多没配上的 [、网址后面一长串句读：6 万字一行 200 毫秒内摊完', () => {
  const lines = {
    '[a …': '[a '.repeat(20000),
    '![a …': '![a '.repeat(15000),
    '[[[…](不闭合': `${'['.repeat(30000)}](${'a'.repeat(30000)}`,
    '网址 + 6 万个「.」': `https://example.com/${'.'.repeat(60000)}`,
    '网址 + 句读和括号': `https://example.com/${'）。'.repeat(30000)}`,
  }
  for (const [name, line] of Object.entries(lines)) {
    const start = performance.now()
    const blocks = markdownBlocks(line)
    const ms = performance.now() - start
    assert.ok(ms < 200, `${name}（${line.length} 字）摊了 ${Math.round(ms)} 毫秒`)
    // 字一个不少：一段，拼回来就是原文
    assert.equal(blocks.length, 1, name)
    assert.equal(blocks[0].segs.map((one) => one.text).join(''), line, name)
  }
})
