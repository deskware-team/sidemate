// 用户这一句太长时的分流：按字数、超了存成文件、给模型的那句话。
// 纯逻辑加一次真写文件，不起 dsh、不发请求。

import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { lineCount, parkText, parkedPrompt, tailOf, tooLongForMessage, MAX_USER_CHARS } from '../../app/dsh/long-prompt.mjs'

// 复审之后不再估词元，按字数分：只看字符数，不看是中文、密文还是英文
test('按字数分：超过 12,000 个字符才存文件', () => {
  assert.equal(MAX_USER_CHARS, 12000)
  assert.equal(tooLongForMessage('中'.repeat(11999)), false, '11,999 字不存')
  assert.equal(tooLongForMessage('中'.repeat(12000)), false, '正好 12,000 字不存')
  assert.equal(tooLongForMessage('中'.repeat(12001)), true, '超过 12,000 字存')
  assert.equal(tooLongForMessage('今天帮我把这份材料整理一下'), false)
  assert.equal(tooLongForMessage(''), false)
  assert.equal(tooLongForMessage(null), false)
})

test('0.5.2 那几种大段粘贴都要存文件：中文、base64、十六进制转储', () => {
  // 用户发的那句 4.5 万字（中文为主）
  assert.ok(tooLongForMessage('中'.repeat(45096)), '4.5 万字那句要存文件')
  // 用户往输入框放的 95,278 字符 base64（旧的估法估低了，发出去报 400）
  const b64 = 'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVowMTIzNDU2Nzg5'.repeat(2000).slice(0, 95278)
  assert.equal(b64.length, 95278)
  assert.ok(tooLongForMessage(b64), 'base64 这种要存文件')
  // 十六进制转储（68,047 字符）
  const hex = '0123456789abcdef'.repeat(4253).slice(0, 68047)
  assert.equal(hex.length, 68047)
  assert.ok(tooLongForMessage(hex), '十六进制转储要存文件')
})

test('存成文件：放在工作区的隐藏目录里，模型读得到、用户的资料里不出现', () => {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-long-'))
  try {
    const path = parkText(root, '用户发来的原文', '长文.md')
    assert.ok(existsSync(path))
    assert.ok(path.includes(join('.sidemate', 'work')), '放在工作区里的隐藏目录')
    assert.equal(readFileSync(path, 'utf8'), '用户发来的原文')
    // 隐藏目录（名字以 . 开头）不算成品：用户的「资料」里只摆不是隐藏目录的文件
    assert.ok(path.split(/[\\/]/).pop().startsWith('长文'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('给模型的那句话：说清是程序存的，告诉它一共多少行、读到最后一行为止', () => {
  const text = parkedPrompt('C:/bots/desk/files/.sidemate/work/长文.md', { lines: 876 })
  assert.ok(text.includes('C:/bots/desk/files/.sidemate/work/长文.md'))
  assert.ok(text.includes('876'), '告诉它文件一共多少行')
  assert.ok(text.includes('最后一行为止'), '要求它读到最后一行为止')
  assert.ok(text.startsWith('（桌伴提示，不是用户说的）'), '不是用户说的，模型别当成用户的话')
})

test('文件末尾那几百字也摆出来：要求常常写在最后', () => {
  const text = parkedPrompt('C:/x/长文.md', { lines: 876, tail: '直接回答我：4-500 那条是谁' })
  assert.ok(text.includes('4-500 那条是谁'), '末尾的要求直接给模型看')
  // 没有末尾那截时不摆那句（短文件没有）
  assert.ok(!parkedPrompt('C:/x/长文.md', { lines: 3 }).includes('文件末尾是这样'))
})

test('行数：末尾那个空行不算', () => {
  assert.equal(lineCount('一行\n两行'), 2)
  assert.equal(lineCount('一行\n两行\n'), 2)
  assert.equal(lineCount('一行\n\n'), 2)
  assert.equal(lineCount(''), 0)
  assert.equal(lineCount(null), 0)
})

test('末尾那截：从尾巴上截，不截半行', () => {
  assert.equal(tailOf('短句'), '短句')
  const long = '甲\n' + '乙'.repeat(1000) + '\n最后一句要求'
  const tail = tailOf(long, 100)
  assert.ok(tail.length <= 100)
  assert.ok(tail.endsWith('最后一句要求'))
  assert.ok(!tail.startsWith('乙乙'), '不截半行')
})
