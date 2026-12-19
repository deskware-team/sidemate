import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const skillRoot = resolve(root, 'app/skills/sidemate-writing')

test('the bundled writing skill has a valid dsh name and usage instructions', () => {
  const text = readFileSync(resolve(skillRoot, 'SKILL.md'), 'utf8')
  const name = text.match(/^name:\s*([^\r\n]+)$/m)?.[1]
  assert.equal(name, 'sidemate-writing')
  assert.match(name, /^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  assert.match(text, /^description:\s*\S+/m)
  assert.match(text, /^whenToUse:\s*\S+/m)
  assert.match(text, /用 Office 技能（或随包 python-docx）把完整稿子生成 Word/)
})

test('the writing skill stays out of plain search and Q&A turns', () => {
  const text = readFileSync(resolve(skillRoot, 'SKILL.md'), 'utf8')
  const when = text.match(/^whenToUse:\s*([^\r\n]+)$/m)?.[1] ?? ''
  assert.match(when, /要交出去的材料/)
  assert.match(when, /搜一搜、查一查、问个问题、列个清单，又没说要文件时不用：直接在回话里答/)
})

test('the writing skill stays within the main instruction line budget', () => {
  const text = readFileSync(resolve(skillRoot, 'SKILL.md'), 'utf8')
  const lines = text.split(/\r?\n/)
  if (lines.at(-1) === '') lines.pop()
  assert.ok(lines.length <= 150, `SKILL.md has ${lines.length} lines, expected at most 150`)
})

test('the writing skill covers the required drafting and delivery checks', () => {
  const text = readFileSync(resolve(skillRoot, 'SKILL.md'), 'utf8')
  for (const required of [
    '读者测试', '通读全文', '通常至少 100 字', '待确认建议（未写入正文）',
    '不悄悄写进正文', '〔S01·p1〕', '不一句一段', '去 AI 味',
  ]) {
    assert.ok(text.includes(required), `missing writing instruction: ${required}`)
  }
})

test('the writing skill looks up external facts online before writing them', () => {
  const text = readFileSync(resolve(skillRoot, 'SKILL.md'), 'utf8')
  for (const required of [
    '放假安排、政策规定、文号', '联网搜索查官方来源', '带上出处（链接或文号）',
    '待正式通知', '没法联网核实', '没搜过，不说「查不到」', '不涉及外部事实的活不搜',
  ]) {
    assert.ok(text.includes(required), `missing external-fact lookup instruction: ${required}`)
  }
})

test('the writing skill copies source links verbatim and reopens them before delivery', () => {
  const text = readFileSync(resolve(skillRoot, 'SKILL.md'), 'utf8')
  for (const required of [
    '原样复制，不凭记忆敲', '每个链接用读网页工具再打开一次', '只写文件名和文号、不写链接',
  ]) {
    assert.ok(text.includes(required), `missing source-link instruction: ${required}`)
  }
})

test('the writing skill compares prior periods with code and merges logs by event', () => {
  const text = readFileSync(resolve(skillRoot, 'SKILL.md'), 'utf8')
  for (const required of [
    '上一期的数（上周、上月、去年同期）', '把本期跟上期比',
    '增减多少、完成率这类比率用代码算出来再写，不心算、不估',
    '流水、日志按事归并成几条，不按天照抄', '材料有上期数据就先比增减和比率',
    '完成率一定要写，本期和上期都写', '提高或下降了几个百分点',
  ]) {
    assert.ok(text.includes(required), `missing period-comparison instruction: ${required}`)
  }
})

test('the writing skill writes 公文 times and fonts the way 公文 does', () => {
  const text = readFileSync(resolve(skillRoot, 'SKILL.md'), 'utf8')
  for (const required of [
    '下午2时', '14:00', '14时30分', '不写「下午2:00」',
    '同一个时间只写一处', '现将有关事项通知如下',
    '这台电脑装了的', 'C:\\Windows\\Fonts',
    '仿宋_GB2312 → 仿宋', '楷体_GB2312 → 楷体', '方正小标宋 → 黑体',
  ]) {
    assert.ok(text.includes(required), `missing 公文 time/font instruction: ${required}`)
  }
})

test('the writing skill dates month-day-only material and gives every compared unit its own numbers', () => {
  const text = readFileSync(resolve(skillRoot, 'SKILL.md'), 'utf8')
  for (const required of [
    '只说了月日的', '往后取最近的一个', '十二月说的一月就是第二年',
    '写清年份', '拿不准的在回话里说一声',
    '关键指标每家都给全', '别只给第一名',
  ]) {
    assert.ok(text.includes(required), `missing date/comparison instruction: ${required}`)
  }
})

test('every bundled writing reference license has a third-party notice', () => {
  const licenses = readdirSync(resolve(skillRoot, 'licenses'), { withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => entry.name)
  assert.ok(licenses.length > 0, 'expected bundled reference licenses')
  const notices = readFileSync(resolve(root, 'THIRD-PARTY-NOTICES.txt'), 'utf8')
  for (const license of licenses) {
    const path = `app/skills/sidemate-writing/licenses/${license}`
    assert.ok(notices.includes(path), `THIRD-PARTY-NOTICES.txt has no entry for ${path}`)
  }
})
