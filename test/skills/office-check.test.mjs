// 模型写脚本插行时把原来的行盖掉了、认不清的字猜一个抄进表里。
// 规矩写在交付前自查技能和识别扫描件的工具说明里，这里钉住那几句话别被删掉。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { t } from '../../app/copy/copy.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const skill = readFileSync(resolve(root, 'app/skills/sidemate-office-check/SKILL.md'), 'utf8')

test('Excel 插行插列：用 insert_rows / insert_cols，不往已有的行上写', () => {
  assert.match(skill, /## 3\. Excel 插行、加合计，不能盖掉原来的数据/)
  for (const word of ['ws.insert_rows', 'ws.insert_cols', '不要往已有的行上写', '合并单元格', '一格没被盖']) {
    assert.ok(skill.includes(word), `交付前自查技能里少了：${word}`)
  }
})

test('认不清的字要标出来，不猜一个抄进表里', () => {
  assert.match(skill, /## 7\. 图里认不清的字，不当成认清了/)
  for (const word of ['【看不清】', '不要猜一个原样抄进表里', '哪几格要用户核对']) {
    assert.ok(skill.includes(word), `交付前自查技能里少了：${word}`)
  }
})

test('识别扫描件的工具说明里也写了认不清要标出来', () => {
  const text = t('deskTools.scanDescription')
  assert.match(text, /认不清的字和数字不要猜/)
  assert.match(text, /【看不清】/)
  assert.match(text, /哪几格要核对/)
})
