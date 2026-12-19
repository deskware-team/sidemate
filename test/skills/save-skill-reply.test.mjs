// save_skill 存好以后回给模型的那句话：模型要照着告诉用户「存在哪儿、怎么删」，
// 不能只说一句「记住了」——用户以为只是记在脑子里。
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { createSaveSkillTool } from '../../app/abilities/save-skill.mjs'
import { t } from '../../app/copy/copy.mjs'

const SIX = {
  when: '写周报的时候',
  needs: '上周的日报和这个季度的数据',
  steps: '先汇总数据，再写三段，最后配一张图',
  check: '对着台账核一遍数字，差多少写清楚',
  deliver: '一页 Word，标题写「本周周报」',
  ask: '发给谁、要不要写风险那两段',
}

test('存好了：回的话里说清在设置 › 能力里能看、能删，还带上中文名', () => {
  const text = t('saveSkill.saved', { title: '写周报', id: 'weekly-report' })
  assert.match(text, /设置 › 能力/, text)
  assert.match(text, /能看.*能删|能删/, text)
  assert.match(text, /写周报/, '要带上给用户看的中文名')
  assert.match(text, /别只说/, '要交代模型别只说「记住了」')
})

test('工具存好以后回给模型的那句话就是这一句', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-save-skill-reply-'))
  const tool = createSaveSkillTool({ root })
  const got = await tool.call('bot-1', 'save_skill', {
    name: 'weekly-report',
    title: '写周报',
    description: '写周报的时候照这几步做',
    ...SIX,
  })
  assert.equal(got.isError, undefined)
  assert.match(got.text, /设置 › 能力/, got.text)
  assert.match(got.text, /写周报/, got.text)
})
