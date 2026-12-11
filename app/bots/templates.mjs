// 新建一个 bot 时写进它文件夹的几份文件（照开源项目 OpenClaw 的工作区文件）：
//   IDENTITY.md 名字、颜色、管什么（界面也从这里读）；AGENTS.md 规矩；MEMORY.md 长期记忆（一开始空着）。
// 所有 bot 共用的 USER.md（关于用户本人）在 bots\ 上一层。dsh 每轮自己读这几份（app/dsh/bots.patch.yml）。
// 字都在 app/copy/harness.mjs 的 bots 那一节（写给模型看的）；这里只拼。

import { t } from '../copy/copy.mjs'
import { COLORS } from './colors.mjs'

// bot 的颜色表在 ./colors.mjs（页面也要用，单放）；这里照旧导出一份，老的引用不用改
export { COLORS }

// 一个 bot 的名字、管什么、「你是谁」那几句：都从 app/copy 的 bots.<key> 拿
export function botText(key) {
  return { name: t(`bots.${key}.name`), about: t(`bots.${key}.brief`), role: t(`bots.${key}.role`).split('\n') }
}

// 默认就有的两个 bot（第一次打开 0.5 时建）
export const DEFAULT_BOTS = Object.freeze([
  { id: 'desk', color: COLORS.mo, ...botText('desk') },
  { id: 'news', color: COLORS.song, ...botText('news') },
])

// 所有 bot 共用的 USER.md：一开始只有说明，用户说了才往里写
export const USER_TEMPLATE = t('bots.userTemplate')

// MEMORY.md：一开始空着
export const MEMORY_TEMPLATE = t('bots.memoryTemplate')
// 桌伴第一次见面的带路（0.5.1 照 OpenClaw 的 BOOTSTRAP.md）：新装好时放一份
export const BOOTSTRAP_TEMPLATE = t('bots.bootstrapTemplate')

// IDENTITY.md：一行一项，界面和模型都读这几行（标签也在 app/copy，readIdentity 照同一套标签读）
export const IDENTITY_LABELS = Object.freeze({ name: t('bots.idName'), color: t('bots.idColor'), about: t('bots.idAbout') })
export function identityText({ name, color, about }) {
  return [
    t('bots.idTitle'),
    '',
    `- ${IDENTITY_LABELS.name}：${oneLine(name)}`,
    `- ${IDENTITY_LABELS.color}：${oneLine(color)}`,
    `- ${IDENTITY_LABELS.about}：${oneLine(about)}`,
    '',
  ].join('\n')
}

// IDENTITY.md 里某一栏那一行：「- 名字：桌伴」。冒号后面只认同一行（空着就是空，别把下一行吞进来）
export const identityLine = (label) => new RegExp(`^[ \\t]*-[ \\t]*${label}[ \\t]*[：:][ \\t]*(.*)$`, 'm')

// 改名字、颜色、管什么：原地换那几行，别的行（用户自己加的）不动；哪一栏没有就补在最后
export function patchIdentity(text, next) {
  const old = typeof text === 'string' ? text : ''
  if (!old.trim()) return identityText(next)
  let out = old
  for (const key of ['name', 'color', 'about']) {
    const line = `- ${IDENTITY_LABELS[key]}：${oneLine(next[key])}`
    const re = identityLine(IDENTITY_LABELS[key])
    out = re.test(out) ? out.replace(re, () => line) : `${out.replace(/\s*$/, '')}\n${line}\n`
  }
  return out
}

// 改了名字：AGENTS.md 的标题、「你是谁」那一节里的「旧名字」跟着换（别的节不动）。没变就原样返回
export function renameInAgents(text, from, to) {
  const old = typeof text === 'string' ? text : ''
  const a = oneLine(from)
  const b = oneLine(to)
  if (!old || !a || !b || a === b) return old
  const lines = old.split('\n')
  if (lines[0] === t('bots.agentsTitle', { name: a })) lines[0] = t('bots.agentsTitle', { name: b })
  const who = lines.indexOf(t('bots.agentsWho'))
  if (who >= 0) {
    for (let i = who + 1; i < lines.length && !lines[i].startsWith('## '); i += 1) lines[i] = lines[i].split(`「${a}」`).join(`「${b}」`)
  }
  return lines.join('\n')
}

// AGENTS.md：这个 bot 自己的规矩（建的时候写一次，以后归用户和 bot，桌伴不再动）。
// 只放「你是谁」；每个 bot 都一样的那几节（记东西、同事、例行、做完以后、要登录）在 bots\AGENTS.md，见 rulesText
export function agentsText({ name, role }) {
  const who = (Array.isArray(role) && role.length ? role : [t('bots.agentsWhoDefault', { name: oneLine(name) })]).map(oneLine)
  return [
    t('bots.agentsTitle', { name: oneLine(name) }),
    '',
    t('bots.agentsWho'),
    '',
    ...who.map((line) => `- ${line}`),
    '',
  ].join('\n')
}

// bots\AGENTS.md：所有 bot 共用的规矩，桌伴每次启动重写（照 OpenClaw：工具怎么用归程序管、跟着版本走，
// 用户的文件只在缺的时候补一份、从不覆盖）。dsh 从数据根一路读到 bot 文件夹，路过 bots\ 就读到它
// guide：桌伴说明（bots\sidemate-guide.md）的完整路径，写进规矩让伙伴直接读（12-10 r9：写相对路径，它算不对、去搜整个 %LOCALAPPDATA%）；
// 没给（测试、预览规矩）就写相对路径
export function rulesText(guide = '../../sidemate-guide.md') {
  return [t('bots.rulesHead'), '', t('bots.agentsCommon', { guide })].join('\n')
}

// 一行里不许有换行（模板就是一行一项）
function oneLine(text) {
  return String(text ?? '').replace(/\s*\r?\n\s*/g, ' ').trim()
}
