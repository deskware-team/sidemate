// save_skill 工具（app/abilities/save-skill.mjs）：伙伴把做法存成技能。
// 这里只测它自己：拼出来的 SKILL.md 合不规范、名字怎么收拾、同名的怎么办、存好以后列表里是什么样。

import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { createSaveSkillTool, skillIdFor, skillText } from '../../app/abilities/save-skill.mjs'
import { checkSkill, listSkills, skillsPatchYaml } from '../../app/abilities/skills.mjs'
import { skillNote } from '../../app/settings/abilities.mjs'

// 一份完整的六项内容
const SIX = {
  when: '写周报的时候',
  needs: '上周的日报和这个季度的数据',
  steps: '先汇总数据，再写三段，最后配一张图',
  check: '对着台账核一遍数字，差多少写清楚',
  deliver: '一页 Word，标题写「本周周报」',
  ask: '发给谁、要不要写风险那两段',
}

function scratch() {
  return mkdtempSync(join(tmpdir(), 'sidemate-save-skill-'))
}

// 存一份，返回工具回的话和这一份技能在哪儿
async function save(root, args = {}) {
  const tool = createSaveSkillTool({ root })
  const got = await tool.call('bot-1', 'save_skill', {
    name: 'weekly-report',
    title: '写周报',
    description: '写周报的时候照这几步做',
    ...SIX,
    ...args,
  })
  return { got, tool }
}

test('存出来的 SKILL.md 合规范：过 checkSkill、头里的 name 跟文件夹同名', async () => {
  const root = scratch()
  const { got } = await save(root)
  assert.equal(got.isError, undefined)
  const dir = join(root, 'skills', 'weekly-report')
  const check = checkSkill(dir, { id: 'weekly-report' })
  assert.equal(check.ok, true, check.problems.join('、'))
  const text = readFileSync(join(dir, 'SKILL.md'), 'utf8')
  assert.match(text, /^---\nname: weekly-report\n/)
  assert.ok(text.includes('# 写周报'))
  // 六节都在
  for (const head of ['什么时候用', '要什么', '步骤', '怎么验', '交什么', '先问哪些']) {
    assert.ok(text.includes(`## ${head}`), `缺「${head}」那一节`)
  }
  assert.ok(text.includes(SIX.steps))
})

test('说明里带上中文名，长度不超过 1024 字', async () => {
  const root = scratch()
  await save(root)
  const text = readFileSync(join(root, 'skills', 'weekly-report', 'SKILL.md'), 'utf8')
  const desc = /^description: "(.*)"$/m.exec(text)
  assert.ok(desc, `说明没写成一行：${text.slice(0, 120)}`)
  assert.ok(desc[1].includes('写周报'), desc[1])
  assert.ok(desc[1].length <= 1024, `说明 ${desc[1].length} 字`)
  // 太长的说明截到 1024
  const long = skillText({ id: 'x', title: '长说明', description: '啊'.repeat(2000), parts: SIX })
  const line = /^description: "(.*)"$/m.exec(long)
  assert.ok(line[1].length <= 1024)
})

test('名字不规矩时收拾成能用的：照 skillIdOf 的规矩', () => {
  assert.equal(skillIdFor('Weekly Report'), 'weekly-report')
  assert.equal(skillIdFor('写周报'), '')
  assert.equal(skillIdFor('a'.repeat(65)), '')
  assert.equal(skillIdFor('weekly-report'), 'weekly-report')
})

test('名字带大写、空格、中文或者太长：回错或者收拾好', async () => {
  const root = scratch()
  const big = await save(root, { name: 'Weekly Report' })
  assert.equal(big.got.isError, undefined)
  assert.ok(existsSync(join(root, 'skills', 'weekly-report', 'SKILL.md')))
  const chinese = await save(root, { name: '写周报' })
  assert.equal(chinese.got.isError, true)
  const long = await save(root, { name: 'a'.repeat(65) })
  assert.equal(long.got.isError, true)
})

test('已经有同名的一份：不带 overwrite 回错，带 overwrite 覆盖', async () => {
  const root = scratch()
  await save(root)
  const again = await save(root, { title: '写周报（旧）' })
  assert.equal(again.got.isError, true)
  assert.ok(existsSync(join(root, 'skills', 'weekly-report', 'SKILL.md')))
  const over = await save(root, { title: '写周报（新）', overwrite: true })
  assert.equal(over.got.isError, undefined)
  const text = readFileSync(join(root, 'skills', 'weekly-report', 'SKILL.md'), 'utf8')
  assert.ok(text.includes('写周报（新）'), text.slice(0, 200))
})

test('存好以后在技能列表里：是开着的、来源是伙伴存的、名字是给用户看的中文名', async () => {
  const root = scratch()
  await save(root)
  const list = listSkills({ userDir: join(root, 'skills'), stateFile: join(root, 'ability.json') })
  const one = list.find((item) => item.id === 'weekly-report')
  assert.ok(one, '列表里没有这一份')
  assert.equal(one.source, 'mine')
  assert.equal(one.enabled, true)
  assert.equal(one.removable, true)
  assert.equal(one.from.kind, 'partner')
  assert.equal(one.name, '写周报')
  assert.ok(one.description.includes('写周报'))
})

test('能力页那一行写「伙伴存的」，也照旧能关能删', async () => {
  const root = scratch()
  await save(root)
  const list = listSkills({ userDir: join(root, 'skills'), stateFile: join(root, 'ability.json') })
  const one = list.find((item) => item.id === 'weekly-report')
  assert.match(skillNote(one), /^伙伴存的（.+）$/)
  assert.equal(one.removable, true)
  assert.equal(one.enabled, true)
  // dsh 那边挂的是开着的那份：技能目录变了主进程重写全局配置，dsh 热加载，下一轮就看得见
  const patch = skillsPatchYaml(list)
  assert.ok(patch.includes('weekly-report'), patch)
})

test('缺六项里的哪一项都不存', async () => {
  const root = scratch()
  const got = await save(root, { steps: '' })
  assert.equal(got.got.isError, true)
  assert.equal(existsSync(join(root, 'skills', 'weekly-report')), false)
})

test('工具名不对就说没有这个工具', async () => {
  const root = scratch()
  const tool = createSaveSkillTool({ root })
  const got = await tool.call('bot-1', 'save_routine', {})
  assert.equal(got.isError, true)
})
