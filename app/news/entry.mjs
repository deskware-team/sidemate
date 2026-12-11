// 数一份 0.4 新闻 .md 里「今天」「进展」两节的条目：一条就是一行整行粗体的标题。
// 任务窗「全部对话」里新闻那行写「N 条」用的（app/task/history.mjs）。纯函数，node --test 直接测。

import { t } from '../copy/copy.mjs'

// 早报 .md 里一条选题的标题行：整行一对粗体
const ITEM_LINE = /^\*\*.+\*\*$/

// 数条目。两节都没有（比如「今天这个主题没有新动静」那份）就算数不出来，给 null，那行改写时间。
export function countPaperItems(markdown) {
  const lines = String(markdown ?? '').split(/\r?\n/)
  let seen = false
  let inSection = false
  let count = 0
  for (const raw of lines) {
    const line = raw.trim()
    if (line.startsWith('## ')) {
      inSection = line === '## 今天' || line === '## 进展'
      if (inSection) seen = true
      continue
    }
    if (inSection && ITEM_LINE.test(line)) count += 1
  }
  return seen ? count : null
}

// 一期新闻的标题行「# 主题名 YYYY-MM-DD 新闻」（app/skills/sidemate-news/SKILL.md 规定的）：模型有时漏写（12-11：
// 打开一看不知道是哪个主题、哪天的）。主题名里已经有「新闻」两个字就不再接一个
export function paperTitle(topic, day) {
  const name = String(topic ?? '').replace(/\s+/g, ' ').trim()
  const word = t('report.titleWord')
  return `# ${name ? `${name} ` : ''}${day}${name.includes(word) ? '' : ` ${word}`}`
}

// 定时任务跑完以后（app/bots/host.mjs）看一眼：第一行已经是一级标题、写着这一天就不动；
// 是一级标题但没写日期，换成规定的那行；不是标题（直接从总结或「## 今天」开始）就在最前面补一行
export function withPaperTitle(markdown, { topic = '', day = '' } = {}) {
  const text = String(markdown ?? '')
  const lines = text.split(/\r?\n/)
  const at = lines.findIndex((line) => line.trim() !== '')
  if (at < 0 || !day) return text
  const first = lines[at].trim()
  const heading = /^#\s/.test(first)
  if (heading && first.includes(day)) return text
  const title = paperTitle(topic, day)
  if (heading) return [...lines.slice(0, at), title, ...lines.slice(at + 1)].join('\n')
  return `${title}\n\n${lines.slice(at).join('\n')}`
}
