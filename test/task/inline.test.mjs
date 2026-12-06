// 回话里的行内格式：** 粗体、` 代码、# 标题、- 列表；配不上的当普通字。

import assert from 'node:assert/strict'
import test from 'node:test'
import * as inline from '../../app/task/inline.mjs'

const { parseInline, inlineSegments } = inline

// 一行的字拼起来，方便看内容
const words = (line) => line.map((one) => one.text).join('')

test('**字** 变粗体，星号不显示', () => {
  assert.deepEqual(parseInline('**要点**'), [[{ text: '要点', bold: true, code: false }]])
  assert.equal(words(parseInline('**要点**')[0]), '要点')
})

test('两段粗体各管各的', () => {
  assert.deepEqual(parseInline('**a** 和 **b**'), [
    [
      { text: 'a', bold: true, code: false },
      { text: ' 和 ', bold: false, code: false },
      { text: 'b', bold: true, code: false },
    ],
  ])
})

test('三个以上星号包住的也当粗体（***字***、****字****），星号不露出来', () => {
  assert.deepEqual(parseInline('***要点***'), [[{ text: '要点', bold: true, code: false }]])
  assert.deepEqual(parseInline('****要点****'), [[{ text: '要点', bold: true, code: false }]])
  assert.deepEqual(parseInline('*****要点*****'), [[{ text: '要点', bold: true, code: false }]])
  // 和别的字混着也在，里头的粗体递归照旧
  assert.deepEqual(parseInline('****前****和后面'), [
    [
      { text: '前', bold: true, code: false },
      { text: '和后面', bold: false, code: false },
    ],
  ])
  // 两头星号数不一样（比如 **字***）也包得住，不露星号
  assert.deepEqual(parseInline('**字***'), [[{ text: '字', bold: true, code: false }]])
  // 包不到的星号照旧当字
  assert.deepEqual(parseInline('***没配对'), [[{ text: '***没配对', bold: false, code: false }]])
})

test('`字` 变代码，反引号不显示', () => {
  assert.deepEqual(parseInline('`文件名.docx`'), [[{ text: '文件名.docx', bold: false, code: true }]])
})

test('代码里的 ** 不解析，原样留着', () => {
  assert.deepEqual(parseInline('`a**b**`'), [[{ text: 'a**b**', bold: false, code: true }]])
})

test('行首 # 到 ###### 后面带空格，整行粗体、井号和空格去掉', () => {
  assert.deepEqual(parseInline('### 结构'), [[{ text: '结构', bold: true, code: false }]])
  assert.deepEqual(parseInline('# 一个'), [[{ text: '一个', bold: true, code: false }]])
  assert.deepEqual(parseInline('###### 六个'), [[{ text: '六个', bold: true, code: false }]])
})

test('行首 - * + 换成 · ，编号原样', () => {
  assert.deepEqual(parseInline('- 一、流派概览'), [[{ text: '· 一、流派概览', bold: false, code: false }]])
  assert.deepEqual(parseInline('* 甲'), [[{ text: '· 甲', bold: false, code: false }]])
  assert.deepEqual(parseInline('+ 乙'), [[{ text: '· 乙', bold: false, code: false }]])
  assert.deepEqual(parseInline('  - x'), [[{ text: '  · x', bold: false, code: false }]])
  assert.deepEqual(parseInline('1. x'), [[{ text: '1. x', bold: false, code: false }]])
})

test('配不上的标记当普通字', () => {
  assert.deepEqual(parseInline('**'), [[{ text: '**', bold: false, code: false }]])
  assert.deepEqual(parseInline('**没配对'), [[{ text: '**没配对', bold: false, code: false }]])
  assert.deepEqual(parseInline('`没配对'), [[{ text: '`没配对', bold: false, code: false }]])
  assert.deepEqual(parseInline('a ` b'), [[{ text: 'a ` b', bold: false, code: false }]])
})

test('链接、图片、表格、引用、斜体都不解析', () => {
  for (const one of [
    '[文字](http://x.cn/a)',
    '![图](http://x.cn/a.png)',
    '| a | b |',
    '> 引用',
    '*斜体*',
  ]) {
    assert.deepEqual(parseInline(one), [[{ text: one, bold: false, code: false }]], one)
  }
})

test('像 HTML 的字原样当字，不当标签', () => {
  for (const one of ['<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '<b>这不是粗体</b>']) {
    assert.deepEqual(parseInline(one), [[{ text: one, bold: false, code: false }]], one)
  }
})

test('空字符串和只有几个字符都不炸', () => {
  assert.deepEqual(parseInline(''), [[]])
  assert.deepEqual(parseInline('**'), [[{ text: '**', bold: false, code: false }]])
  assert.deepEqual(parseInline('`'), [[{ text: '`', bold: false, code: false }]])
})

test('换行照旧：几行还是几行，行里不塞换行', () => {
  assert.deepEqual(parseInline('一\n二').length, 2)
  assert.deepEqual(parseInline('一\n二'), [
    [{ text: '一', bold: false, code: false }],
    [{ text: '二', bold: false, code: false }],
  ])
  assert.deepEqual(parseInline('a\n'), [[{ text: 'a', bold: false, code: false }], []])
})

test('多行混着来：粗体、代码、标题、列表各一行', () => {
  const lines = parseInline('**写完了**，产出是 `中医文献综述.docx`。\n### 结构\n- 一、流派概览\n1. 表格 5 张\n<b>这不是粗体</b>')
  assert.equal(lines.length, 5)
  assert.equal(words(lines[0]), '写完了，产出是 中医文献综述.docx。')
  assert.equal(lines[0][0].bold, true)
  assert.equal(lines[0].some((one) => one.code), true)
  assert.equal(words(lines[1]), '结构')
  assert.equal(lines[1][0].bold, true)
  assert.equal(words(lines[2]), '· 一、流派概览')
  assert.equal(words(lines[3]), '1. 表格 5 张')
  assert.equal(words(lines[4]), '<b>这不是粗体</b>')
})

test('摊平以后行与行之间正好一个换行，不多空行', () => {
  const segs = inlineSegments('一\n二')
  assert.equal(segs.map((one) => one.text).join(''), '一\n二')
  assert.equal(segs.filter((one) => one.text === '\n').length, 1)
  const segs2 = inlineSegments('**写完了**\n- 二')
  assert.equal(segs2.map((one) => one.text).join(''), '写完了\n· 二')
})

// ───────── 行内公式找得快：一行里很多 $ 也不卡
//
// 原来每个 $ 都可能往后扫到行尾（找不到收尾的 $ 时），一行里 $ 多、行又长就是平方级：
// 5.9 万字一行（1 万个「$5 」）要 3.5 秒，任务窗回话、预览窗的 md 都卡在那儿。
// 下面这份是原来的找法，原样留着当标准答案：新的找法结果必须一模一样。

function referenceFindMath(text, from) {
  const src = String(text ?? '')
  const ch = src[from]
  if (ch === '\\' && src[from + 1] === '(') {
    const close = src.indexOf('\\)', from + 2)
    if (close === -1) return null
    const inner = src.slice(from + 2, close)
    if (!inner.trim()) return null
    return { text: inner, end: close + 2 }
  }
  if (ch !== '$') return null
  if (src[from + 1] === '$') {
    const close = src.indexOf('$$', from + 2)
    if (close === -1) return null
    const inner = src.slice(from + 2, close)
    if (!inner.trim()) return null
    return { text: inner, end: close + 2 }
  }
  const first = src[from + 1]
  if (first === undefined || /\s/.test(first)) return null
  for (let i = from + 1; i < src.length; i += 1) {
    if (src[i] !== '$') continue
    if (/\s/.test(src[i - 1])) continue
    if (src[i + 1] !== undefined && /[0-9]/.test(src[i + 1])) continue
    const inner = src.slice(from + 1, i)
    if (!inner.trim()) continue
    return { text: inner, end: i + 1 }
  }
  return null
}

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

// 专挑会撞上规矩的字：$、空格（含全角空格、换行）、数字、反斜杠、括号、普通字
const PIECES = ['$', '$', '$$', ' ', '\u3000', '\n', '5', '0', 'x', '\\', '(', ')', '\\(', '\\)', '价', 'a+b']

function randomText(next, length) {
  let out = ''
  while (out.length < length) out += PIECES[Math.floor(next() * PIECES.length)]
  return out
}

test('新的找法跟原来的一模一样：从每个位置起找，往后一个个问、乱序问都对得上', () => {
  assert.equal(typeof inline.mathFinder, 'function', 'inline.mjs 要导出 mathFinder（一段字建一个，往后找不回头扫）')
  const next = random(20261203)
  for (let round = 0; round < 400; round += 1) {
    const text = randomText(next, 1 + Math.floor(next() * 40))
    const want = Array.from({ length: text.length + 1 }, (_, from) => referenceFindMath(text, from))
    // findMath 照旧能单独问
    for (let from = 0; from <= text.length; from += 1) assert.deepEqual(inline.findMath(text, from), want[from], `${JSON.stringify(text)} @${from}`)
    // 同一段字往后一个个问（inline() 就是这么用的）
    const sequential = inline.mathFinder(text)
    for (let from = 0; from <= text.length; from += 1) assert.deepEqual(sequential(from), want[from], `${JSON.stringify(text)} @${from}`)
    // 乱序问也对（记下的答案不能用错）
    const shuffled = inline.mathFinder(text)
    for (let k = 0; k <= text.length; k += 1) {
      const from = Math.floor(next() * (text.length + 1))
      assert.deepEqual(shuffled(from), want[from], `${JSON.stringify(text)} 乱序 @${from}`)
    }
  }
})

test('一行里很多 $（价格、没配上的公式）：6 万字一行 200 毫秒内摊完', () => {
  const lines = {
    // 一半是 $：每个 $ 后面紧跟数字，都当不了收尾，原来每个都扫到行尾
    '$5$5…': '$5'.repeat(30000),
    // 价格：「$5 」的 $ 前面是空格，也当不了收尾
    '$5 $5 …': '$5 '.repeat(20000),
    // 没闭合的 \\(
    '\\(a…': '\\(a'.repeat(20000),
    // 混着来：$ 收不了尾、\\( 没闭合
    '$a \\(b …': '$a \\(b '.repeat(7500),
  }
  for (const [name, line] of Object.entries(lines)) {
    const start = performance.now()
    const got = parseInline(line)
    const ms = performance.now() - start
    assert.ok(ms < 200, `${name}（${line.length} 字）摊了 ${Math.round(ms)} 毫秒`)
    // 字一个不少（这几行都配不出公式，原样当字）
    assert.equal(got[0].map((one) => one.text).join(''), line, name)
  }
})
