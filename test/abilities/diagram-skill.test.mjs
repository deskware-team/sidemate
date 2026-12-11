// 「画流程图」（sidemate-diagram）：12-10 起从「推荐」挪成自带（app/skills），一直开着；
// 以前在能力页上关过的（recommended: / bundled: 记的「关」）一律不认，照样挂给 dsh。
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

import { checkSkill, listSkills, setEnabled, skillsPatchYaml } from '../../app/abilities/skills.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const BUNDLED_DIR = join(ROOT, 'app', 'skills')
const SKILL_DIR = join(BUNDLED_DIR, 'sidemate-diagram')

// 读技能文件夹里的 SKILL.md。
function skillText() {
  return readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf8')
}

// 拆 front matter 的字段名。
function frontmatterKeys(text) {
  const lines = text.split(/\r?\n/)
  if (lines[0].trim() !== '---') return []
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === '---')
  const keys = []
  for (const line of lines.slice(1, end)) {
    const match = /^([A-Za-z0-9_-]+)\s*:/.exec(line)
    if (match) keys.push(match[1])
  }
  return keys
}

test('自带目录里有「画流程图」这个技能，推荐目录没了', () => {
  assert.ok(existsSync(join(SKILL_DIR, 'SKILL.md')), 'app/skills/sidemate-diagram/SKILL.md 要在')
  assert.equal(existsSync(join(ROOT, 'app', 'skills-recommended')), false, '「推荐」这一类去掉了')
  assert.ok(existsSync(join(SKILL_DIR, 'scripts', 'draw_diagram.py')), 'scripts/draw_diagram.py 要在')
})

test('技能文件夹合格：名字规矩、大小、文件数', () => {
  const check = checkSkill(SKILL_DIR)
  assert.deepEqual(check.problems, [])
  assert.ok(check.files >= 2)
  assert.ok(check.bytes < 200 * 1024)
})

test('front matter 只写 name / description / whenToUse', () => {
  const keys = frontmatterKeys(skillText())
  assert.deepEqual(keys.sort(), ['description', 'name', 'whenToUse'])
})

test('技能说明里写了脚本怎么用', () => {
  const text = skillText()
  assert.ok(text.includes('draw_diagram.py'))
  assert.ok(text.includes('flow') && text.includes('org') && text.includes('timeline'))
  assert.ok(text.includes('pptx') && text.includes('docx'))
})

// 模型会照着技能说明的用词跟用户说话：上一轮它学了「相对工作区」，回话里说「成品落在了中间目录」
test('技能说明里不写会被学去跟用户说的内部词，输出位置写的是当前文件夹', () => {
  const text = skillText()
  for (const word of ['工作区', '中间目录', '任务文件夹', '根目录']) {
    assert.ok(!text.includes(word), `SKILL.md 里不该出现「${word}」`)
  }
  assert.ok(text.includes('按当前文件夹算'), '要写明相对路径按当前文件夹算')
})

test('「画流程图」是自带的，开着（随包就带着）', () => {
  const list = listSkills({ bundledDir: BUNDLED_DIR, userDir: join(ROOT, 'no-such-user-dir') })
  const found = list.find((skill) => skill.id === 'sidemate-diagram')
  assert.ok(found, '列表里要有 sidemate-diagram')
  assert.equal(found.source, 'bundled')
  assert.equal(found.enabled, true, '「画流程图」开着')
})

test('老用户以前关过（推荐时记的、自带时记的）：一律不认，照样开着、挂给 dsh', () => {
  const stateFile = join(mkdtempSync(join(tmpdir(), 'sidemate-diagram-off-')), 'skills-state.json')
  setEnabled(stateFile, 'recommended', 'sidemate-diagram', false)
  setEnabled(stateFile, 'bundled', 'sidemate-diagram', false)
  const list = listSkills({ bundledDir: BUNDLED_DIR, userDir: join(ROOT, 'no-such-user-dir'), stateFile })
  const found = list.find((skill) => skill.id === 'sidemate-diagram')
  assert.ok(found)
  assert.equal(found.enabled, true, '关过的也恢复成开')
  assert.ok(skillsPatchYaml(list).includes('sidemate-diagram'), '技能目录挂给 dsh')
})

test('没记过开关的新用户：技能目录也挂给 dsh', () => {
  const patch = skillsPatchYaml(listSkills({ bundledDir: BUNDLED_DIR, userDir: join(ROOT, 'no-such-user-dir') }))
  assert.ok(patch.includes('sidemate-diagram'), '技能目录挂给 dsh')
})
