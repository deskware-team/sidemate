//：发 10 万个连续字符后任务窗卡（renderFlow 占 80% CPU、心跳超时）。
// 原来每次 render 都把整条对话流清空重建，折起来的长消息也先把整段 10 万字建成文字节点。
// 现在：对话流要看的那几样（flowSig）没变就不重画；折着的长消息只画开头 FOLD_PREVIEW 个字，展开才画全文；
// 折着复制时把没画的那截接回去（fold-copy.js 的 withRest）。字照常交给模型、存进历史（不在这一层）。

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { FOLD_PREVIEW, flowSig, foldPreview, isLong } from '../../app/task/flow-marks.mjs'
import { withRest } from '../../app/task/fold-copy.js'
import { breakableText } from '../../app/task/markdown-view.js'

const page = readFileSync(new URL('../../app/task/task.js', import.meta.url), 'utf8')
const BIG = 'A'.repeat(100000)

test('10 万字：折着只画开头 2000 字，单个文字节点也只有这么长', () => {
  assert.equal(isLong(BIG), true)
  const head = foldPreview(BIG)
  assert.equal(head.length, FOLD_PREVIEW)
  assert.ok(BIG.startsWith(head))
  const made = []
  globalThis.document = { createTextNode: (data) => { made.push(data); return { data } } }
  try {
    breakableText(head)
  } finally {
    delete globalThis.document
  }
  assert.equal(made.length, 1)
  assert.equal(made[0].length, FOLD_PREVIEW)
})

test('短的、刚过线的长消息原样画全；不把 emoji 切成两半；不是字也不炸', () => {
  assert.equal(foldPreview('短短一句'), '短短一句')
  const lines = Array.from({ length: 13 }, (_, i) => `第${i}行`).join('\n')
  assert.equal(isLong(lines), true)
  assert.equal(foldPreview(lines), lines, '行多但字少：照样全画，只是折起来')
  const emo = `${'a'.repeat(FOLD_PREVIEW - 1)}😀tail`
  const head = foldPreview(emo)
  assert.equal(head, 'a'.repeat(FOLD_PREVIEW - 1))
  assert.equal(head + emo.slice(head.length), emo)
  assert.equal(foldPreview(null), '')
})

test('复制折着的长消息：选到它末尾就把没画的那截接在这块末尾，复制出来的字是全的', () => {
  const head = foldPreview(BIG)
  const rest = BIG.slice(head.length)
  // 整段选中这一块
  assert.equal(withRest(head, [{ before: head, rest }]), BIG)
  // 从前面一句一路选下来，后面还有「展开」和一句：接在这块末尾，不接到最后
  assert.equal(withRest(`你好\n${head}\n展开\n好的`, [{ before: `你好\n${head}`, rest }]), `你好\n${BIG}\n展开\n好的`)
  // 从这块中间开始选到末尾
  assert.equal(withRest(head.slice(500), [{ before: head.slice(500), rest }]), BIG.slice(500))
  // 两块折着的（同样的开头）各接各的，顺序给反了也一样
  const two = `${head}\n展开\n${head}`
  const cuts = [{ before: two, rest }, { before: head, rest }]
  assert.equal(withRest(two, cuts), `${BIG}\n展开\n${BIG}`)
  // 来信排了版：浏览器复制时段落之间补了换行，跟块里的原文对不上也照样接在末尾（按位置，不按字找）
  const shown = '标题\n\n第一段'
  assert.equal(withRest(`${shown}\n展开`, [{ before: shown, rest: '\n\n第二段' }]), '标题\n\n第一段\n\n第二段\n展开')
  // 没折的 / 对不上的 / 没剩下的不动
  assert.equal(withRest('只选了几个字', []), '只选了几个字')
  assert.equal(withRest('只选了几个字', [{ before: 'xyz', rest: 'R' }]), '只选了几个字')
  assert.equal(withRest('只选了几个字', [{ before: '只选', rest: '' }]), '只选了几个字')
})

test('对话流签名：只有对话流要看的变了才不一样（横幅、输入框变了不重画）', () => {
  const base = { blocks: [{ kind: 'user', round: 1, text: BIG }], phase: 'idle', labels: { unfold: '展开' }, top: { bot: null }, banner: null, input: { hint: 'a' } }
  const same = flowSig(base, false)
  assert.equal(flowSig({ ...base, banner: { text: '出错了' }, input: { hint: 'b' } }, false), same)
  assert.notEqual(flowSig({ ...base, blocks: [...base.blocks, { kind: 'reply', round: 1, text: '好' }] }, false), same)
  assert.notEqual(flowSig({ ...base, phase: 'working' }, false), same)
  assert.notEqual(flowSig({ ...base, roundNotes: { 1: { remembered: '记住了' } } }, false), same)
  assert.notEqual(flowSig({ ...base, asks: { login: { text: '要登录' } } }, false), same)
  assert.notEqual(flowSig({ ...base, starter: { items: [] } }, false), same)
  assert.notEqual(flowSig({ ...base, top: { bot: { color: '#f00' } } }, false), same)
  assert.notEqual(flowSig({ ...base, labels: { unfold: 'Expand' } }, false), same, '换了语言：「展开」那些字跟着换')
  assert.notEqual(flowSig(base, true), same)
})

test('页面：签名没变先返回、不清空对话流；折着只画开头，展开才画全文；复制接回全文', () => {
  const body = /function renderFlow\(\) \{([\s\S]*?)\n\}/.exec(page)[1]
  const skip = body.indexOf('if (sig === lastBlocks && !forceBottom) return')
  assert.ok(skip > 0, '没有签名没变就不重画')
  assert.ok(skip < body.indexOf("el.textContent = ''"), '先比签名再清空')
  assert.ok(skip < body.indexOf('el.scrollHeight'), '不重画时也不读布局')
  assert.match(body, /lastBlocks = sig/)
  assert.match(page, /const head = foldPreview\(block\.text\)/)
  assert.match(page, /body\.append\(textOf\(open \? block\.text : head\)\)/)
  assert.match(page, /folded\.set\(body, open \? '' : block\.text\.slice\(head\.length\)\)/)
  assert.match(page, /installFoldCopy\(els\.flow, \(body\) => folded\.get\(body\)\)/)
  // 复制处理：没选到折着那块的末尾不动（只要看得见的几行）；接上了才拦下默认复制
  const copy = readFileSync(new URL('../../app/task/fold-copy.js', import.meta.url), 'utf8')
  assert.match(copy, /compareBoundaryPoints\(Range\.END_TO_END, upto\) < 0\) continue/)
  assert.ok(copy.indexOf('if (!cuts.length) return') < copy.indexOf('event.preventDefault()'))
  // 不再整段建：折着的那块不出现 textOf(block.text) 直接塞进 body
  assert.equal(/body\.append\(textOf\(block\.text\)\)/.test(page), false)
})
