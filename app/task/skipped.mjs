// 没拷进来的文件：拷进任务文件夹时跳过的那几份（app/workspace/index.mjs 记的 skipped）。
// 12-15 审：不做输入限制，什么类型、多大都照拷；还会跳过的只剩真拷不了的（被别的程序占着、拖进来以后原件没了、
// 快捷方式和链接、.env）。对话里不再出「这几份没收下」那行灰字，只在给模型的话前面带一句，由模型自己跟用户说。
// 小签、气泡里的小块灰着时写的原因也从这里取。

import { baseName } from './paths.mjs'
import { t } from '../copy/copy.mjs'

// 跳过的原因 → 说哪一句；Word 开着文档时的临时文件（temp-file）不说
const WHY = { 'env-file': 'type', unreadable: 'locked', 'not-found': 'gone', link: 'gone' }
const TEXT = { type: 'St412.type', locked: 'St412.locked', gone: 'St412.gone' }
// 拖进来的是文件夹时，系统自己放的那几份不说
const NOISE = /^(desktop\.ini|thumbs\.db)$/i

// 一条跳过记录 → 原因的短名（type / locked / gone），说不出就空
export function skipKey(one) {
  if (!one || typeof one !== 'object') return ''
  return WHY[one.reason] || ''
}

// 原因的短名 → 那句话（「这种文件读不了」「打不开，可能正被别的程序占着」）
export function whyText(key) {
  return TEXT[key] ? t(TEXT[key]) : ''
}

// 气泡里灰着的那块：鼠标停上去写为什么没收下（没有原因就空）
export function chipNote(key) {
  const why = whyText(key)
  return why ? t('St412.chip', { why }) : ''
}

// 这一批没拷进来的说成一句；folder：拖进来的是文件夹（点开头的、系统文件不说）。什么都没跳过就空串
export function skippedLine(list, { folder = false } = {}) {
  const items = []
  for (const one of Array.isArray(list) ? list : []) {
    const name = baseName(String(one?.path || ''))
    if (folder && (name.startsWith('.') || NOISE.test(name))) continue
    const why = whyText(skipKey(one))
    if (name && why) items.push(t('St412.item', { name, why }))
  }
  return items.length ? t('St412', { list: items.join('、') }) : ''
}

// 这一批没拷进来的：给模型的话前面带的那句（hint）。line 留着给日志、测试看（对话里不再画）
export function skippedBoth(list, { folder = false } = {}) {
  const line = skippedLine(list, { folder })
  return { line, hint: line ? `${t('deskHint')}${t('skippedHint', { list: line })}` : '' }
}
