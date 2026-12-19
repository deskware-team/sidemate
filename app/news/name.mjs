// 主题名从那句话自动总结出来：本地规则给一个（0.4 主题搬家时用；0.5 不再问模型要）。
// 纯函数，不引 node：主进程和页面都能用。

import { t } from '../copy/copy.mjs'

// 名字里不能有的字符（跟旧的主题名一个规矩）
const BAD_CHARS = /[/\\:*?"<>|]/g

// 开头这几个词不要：字在 app/copy/ui-settings.mjs（newsPage.nameLead）
function leadWords() {
  return t('newsPage.nameLead').split(/\s+/).filter(Boolean)
}

// 结尾这几个词不要：字在 app/copy/ui-settings.mjs（newsPage.nameTail）
function tailWords() {
  return t('newsPage.nameTail').split(/\s+/).filter(Boolean)
}

// 本地规则起一个名字：先取第一个逗号、句号、分号前那段，再去掉开头结尾那几个词和「的」，
// 最后截到 8 个字。空话给空串。
export function localName(want) {
  let text = String(want ?? '').trim()
  if (!text) return ''
  text = text.split(/[，,。；;]/)[0].trim()
  let changed = true
  while (changed) {
    changed = false
    for (const word of leadWords()) {
      if (text.length > word.length && text.startsWith(word)) {
        text = text.slice(word.length).trim()
        changed = true
        break
      }
    }
  }
  changed = true
  while (changed) {
    changed = false
    for (const word of tailWords()) {
      if (text.length > word.length && text.endsWith(word)) {
        text = text.slice(0, -word.length).trim()
        changed = true
        break
      }
    }
  }
  text = text.replace(/的/g, '').replace(BAD_CHARS, '').trim()
  // 还是超过 8 个字：先去空格，再去「和、与、及、顿号」这些连接的字，最后才硬截
  if (Array.from(text).length > 8) text = text.replace(/\s+/g, '')
  if (Array.from(text).length > 8) text = text.replace(/[和与及、]/g, '')
  return Array.from(text).slice(0, 8).join('')
}
