// 用户这一句能有多长：服务那边对「一条用户消息」有上限，连着发的几条用户消息算一条。
// dsh 自己加的东西（压缩摘要、AGENTS.md 规矩、会话信息、技能清单）都是用户消息，
// 紧跟在用户这句后面，一起算进那一条里。
// 0.5.2 实测：用户那句 4.5 万字，前面 11 轮都过了
// （那句真的约 33,822 词元 + dsh 加的规矩 3,416、会话信息 179、技能清单 652 = 38,069，超了上限 32,768），
// 压缩那一轮 dsh 又插进两条压缩摘要，一条就更多，服务回 400「user input too long」，横幅说「这一句太长了」。
// 用户没变，是我们自己拼长的：所以用户这句得给它们留出位置，
// 留不出来就把这句存成文件，让模型读文件（跟横幅里说的「存成文件拖给我」一样，只是程序自己做）。
//
// 0.5.2 复审定了做法：不再自己估词元（估了三次还是有漏：十六进制转储估低了），
// 照社区验证过的做法——大段粘贴变成附件（Claude Code 就是这么做的）。
// 所以这里只看字数：超过 12,000 个字符就存成文件。

import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { t } from '../copy/copy.mjs'

// 用户这句最多能有多少个字符。
// 服务那边一条用户消息上限 32,768 词元，先给 dsh 自己加的那些留 8,000
// （规矩 3,416、会话信息 179、技能清单 652、两条压缩摘要 2,004，再留点余量）。
// 最「贵」的是中文：实测约 1.5 词元一个字，12,000 字 ≈ 18,000 词元，还余 6,000；
// base64 实测 0.7 词元/字符、十六进制 0.6，更安全。
export const MAX_USER_CHARS = 12_000

// 这句跟 dsh 加的那些一起会不会超
export function tooLongForMessage(text) {
  return String(text ?? '').length > MAX_USER_CHARS
}

// 存成文件以后给模型的那句话（模型照文件读）。
// 0.5.2 复测：4.5 万字那份，模型分两页只读到第 815 / 876 行，写在最后的问题没答。
// 所以这里告诉它文件一共多少行、一定要读到最后一行，并把末尾几百字直接摆出来。
export function parkedPrompt(path, { lines = 0, tail = '' } = {}) {
  const body = t('longText', { path, lines })
  const tip = tail ? t('longTextTail', { tail }) : ''
  return `${t('deskHint')}${body}${tip}`
}

// 文件一共多少行（模型读文件时看到的是行数；末尾那个空行不算）
export function lineCount(text) {
  const s = String(text ?? '')
  if (s === '') return 0
  const rows = s.split('\n')
  if (rows[rows.length - 1] === '') rows.pop()
  return rows.length
}

// 末尾这几百字：从整句尾巴上截，截到行首（不截半行）。
// 用户的要求常常写在最后（复测里 3 次里漏了 1 次），摆出来它一定看得到。
export const TAIL_CHARS = 300

export function tailOf(text, max = TAIL_CHARS) {
  const s = String(text ?? '')
  if (s.length <= max) return s.trim()
  const cut = s.slice(s.length - max)
  const nl = cut.indexOf('\n')
  return (nl >= 0 ? cut.slice(nl + 1) : cut).trim()
}

// 把这句存成文件：放在工作区里的隐藏目录 .sidemate/work。
// 模型读得到（工作区是给了它的地方），用户的「资料」里也不出现（隐藏目录不算成品）
export function parkText(workspace, text, name = t('longTextFile', { stamp: stamp() })) {
  const dir = join(String(workspace || ''), '.sidemate', 'work')
  mkdirSync(dir, { recursive: true })
  // 同一秒里存两遍也不覆盖前一份
  let path = join(dir, name)
  let n = 1
  while (existsSync(path)) {
    path = join(dir, name.replace(/\.md$/, `-${n}.md`))
    n += 1
  }
  writeFileSync(path, String(text ?? ''), 'utf8')
  return path
}

// 文件名上的时间戳：同一秒里存两遍也不覆盖
function stamp() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}
