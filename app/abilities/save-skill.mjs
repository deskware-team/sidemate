// save_skill 工具（0.5.2）：伙伴把用户认可的做事做法存成一份技能（Agent Skills 规范：一个文件夹，
// 里面一份 SKILL.md）。照 Grok Bot 的六项内容（when/needs/steps/check/deliver/ask）拼成 SKILL.md，
// 存进用户技能目录——跟「能力」页导入的技能放一处，所以那儿能看见、能关、能删。
//
// 存好以后 dsh 下一轮就看得见：主进程盯着用户技能目录（app/main/main.mjs 的 watchGlobalConfig），
// 目录时间戳一变就重写 dsh 的全局配置（技能目录挂载写在那份配置里），dsh 热加载，不用重启。
// 这里只负责把技能存对、记对来源（伙伴存的）、默认开着。

import { existsSync, mkdirSync, mkdtempSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { t } from '../copy/copy.mjs'
import { appPaths } from '../paths.mjs'
import { SKILL_NAME_RE, checkSkill, importSkill, recordSkillFrom, recordSkillName, removeTree, setEnabled, skillIdOf } from './skills.mjs'

// 六项内容：参数名跟 SKILL.md 里那一节一一对应（第二项是那节的文案在 app/copy 里的键）
const SIX = [
  ['when', 'time'],
  ['needs', 'needs'],
  ['steps', 'steps'],
  ['check', 'check'],
  ['deliver', 'deliver'],
  ['ask', 'ask'],
]

// 技能说明最长 1024 字（Agent Skills 规范）
const MAX_DESCRIPTION = 1024

// 工具定义：跟桌伴别的本地工具一个格式（name / description / inputSchema）
export function saveSkillTools() {
  return [
    {
      name: 'save_skill',
      description: t('saveSkill.toolDesc'),
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: t('saveSkill.nameParam') },
          title: { type: 'string', description: t('saveSkill.titleParam') },
          description: { type: 'string', description: t('saveSkill.descriptionParam') },
          when: { type: 'string', description: t('saveSkill.whenParam') },
          needs: { type: 'string', description: t('saveSkill.needsParam') },
          steps: { type: 'string', description: t('saveSkill.stepsParam') },
          check: { type: 'string', description: t('saveSkill.checkParam') },
          deliver: { type: 'string', description: t('saveSkill.deliverParam') },
          ask: { type: 'string', description: t('saveSkill.askParam') },
          overwrite: { type: 'boolean', description: t('saveSkill.overwriteParam') },
        },
        required: ['name', 'title', 'description', 'when', 'needs', 'steps', 'check', 'deliver', 'ask'],
      },
    },
  ]
}

// 技能名怎么收拾：大写、空格、中文按 skillIdOf 的规矩变成小写短横线；
// 收拾不出来（全是非英文字母）或太长（超过 64 个字符）就回错，让模型换名。
export function skillIdFor(raw) {
  const id = skillIdOf(raw)
  if (id === '') return ''
  if (!SKILL_NAME_RE.test(id)) return ''
  return id
}

// 说明里带上中文名，长了截到 1024 字（规范上限）
function descriptionOf(title, description) {
  const text = `${title}：${description}`.replace(/\s+/g, ' ').trim()
  return text.slice(0, MAX_DESCRIPTION)
}

// 写进 frontmatter 的值：加双引号，里面的引号和反斜杠转义，YAML 才认
//（说明里可能有半角冒号，空着写 YAML 会读歪）
function yamlValue(text) {
  return `"${String(text).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

// 拼出 SKILL.md：YAML 头（name 跟文件夹同名、description 带中文名）加正文六节
export function skillText({ id, title, description, parts }) {
  const desc = descriptionOf(title, description)
  const head = `---\nname: ${id}\ndescription: ${yamlValue(desc)}\n---\n`
  const body = [`# ${title}`, '']
  for (const [key, heading] of SIX) {
    body.push(`## ${t(`saveSkill.section.${heading}`)}`, String(parts[key] ?? '').trim(), '')
  }
  return `${head}\n${body.join('\n').trimEnd()}\n`
}

// 工具：挂在桌伴的本地工具服务上（app/task/bots-wire.mjs）。
// root 是桌伴的数据根（用户技能目录、ability.json 都从这儿拿）。
export function createSaveSkillTool({ root, log = () => {} } = {}) {
  const paths = appPaths(root)
  return {
    tools: saveSkillTools,
    async call(botId, name, args = {}) {
      if (name !== 'save_skill') return { text: t('deskTools.noTool', { name: String(name ?? '') }), isError: true }
      const id = skillIdFor(args?.name)
      if (id === '') return { text: t('saveSkill.badName'), isError: true }
      const title = String(args?.title ?? '').trim()
      if (title === '') return { text: t('saveSkill.noTitle'), isError: true }
      const description = String(args?.description ?? '').trim()
      if (description === '') return { text: t('saveSkill.noDescription'), isError: true }
      const missing = SIX.filter(([key]) => String(args?.[key] ?? '').trim() === '').map(([key]) => key)
      if (missing.length) return { text: t('saveSkill.missing', { list: missing.join('、') }), isError: true }

      const target = join(paths.skills, id)
      const exists = existsSync(target)
      // 只认「那里已经是一份技能」：不是技能的那个文件夹不碰，免得把用户的东西删了
      const isSkill = exists && existsSync(join(target, 'SKILL.md'))
      if (exists && !isSkill) return { text: t('saveSkill.exists', { id, title }), isError: true }
      if (isSkill && args?.overwrite !== true) {
        return { text: t('saveSkill.exists', { id, title }), isError: true }
      }

      // 先在临时目录摆一份，验合格再装进去
      mkdirSync(paths.temp, { recursive: true })
      const stage = mkdtempSync(join(paths.temp, 'save-skill-'))
      const staged = join(stage, id)
      mkdirSync(staged, { recursive: true })
      const text = skillText({ id, title, description, parts: args })
      writeFileSync(join(staged, 'SKILL.md'), text, 'utf8')
      const check = checkSkill(staged, { id })
      if (!check.ok) {
        removeTree(stage)
        return { text: t('saveSkill.bad', { why: check.problems.join('、') }), isError: true }
      }

      // 覆盖：先把原来那份挪到临时目录，装坏了再挪回来（不丢用户原来那份）
      const backup = exists ? join(stage, 'old') : ''
      if (backup) renameSync(target, backup)
      const done = importSkill(staged, paths.skills, { stateFile: paths.ability })
      if (!done.ok) {
        if (backup) renameSync(backup, target)
        removeTree(stage)
        return { text: t('saveSkill.bad', { why: done.problems?.join('、') || done.message || '' }), isError: true }
      }
      // 来源记成「伙伴存的」：界面上跟导入的技能分得开
      recordSkillFrom(paths.ability, 'mine', id, { kind: 'partner', name: title })
      recordSkillName(paths.ability, 'mine', id, title)
      setEnabled(paths.ability, 'mine', id, true)
      if (backup) removeTree(backup)
      removeTree(stage)
      log('save-skill', { bot: botId, id, ok: true })
      return { text: t('saveSkill.saved', { title, id }) }
    },
  }
}
