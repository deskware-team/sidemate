// 没收下的文件：拷进任务文件夹时跳过的那几份（app/workspace/index.mjs 记的 skipped）。
// 用一句人话说清：对话流里一行灰字，给模型的话前面也带同一句（原来悄悄丢掉，模型说「没发过来」「共 15 份」）。
// 小签、气泡里的小块灰着时写的原因也从这里取。只给主进程用（要引工作区的上限）。

import { baseName } from './paths.mjs'
import { t } from '../copy/copy.mjs'
import { MAX_FILE_BYTES, MAX_TOTAL_BYTES } from '../workspace/index.mjs'

const MB = 1024 * 1024
// 跳过的原因 → 说哪一句；Word 开着文档时的临时文件（temp-file）不说
const WHY = { 'wrong-type': 'type', 'env-file': 'type', unreadable: 'locked', 'not-found': 'gone', link: 'gone' }
const TEXT = { type: 'St412.type', locked: 'St412.locked', gone: 'St412.gone' }
// 拖进来的是文件夹时，系统自己放的那几份不说
const NOISE = /^(desktop\.ini|thumbs\.db)$/i

// 一条跳过记录 → 原因的短名（big / much / type / locked / gone），说不出就空
export function skipKey(one) {
  if (!one || typeof one !== 'object') return ''
  if (one.reason === 'too-big') return one.total ? 'much' : 'big'
  return WHY[one.reason] || ''
}

// 原因的短名 → 那句话（「超过 32 MB」「这种文件读不了」）
export function whyText(key) {
  if (key === 'big') return t('St412.big', { mb: MAX_FILE_BYTES / MB })
  if (key === 'much') return t('St412.much', { mb: MAX_TOTAL_BYTES / MB })
  return TEXT[key] ? t(TEXT[key]) : ''
}

// 气泡里灰着的那块：鼠标停上去写为什么没收下（没有原因就空）
export function chipNote(key) {
  const why = whyText(key)
  return why ? t('St412.chip', { why }) : ''
}

// 这一批没收下的说成一句；folder：拖进来的是文件夹（点开头的、系统文件不说）。什么都没跳过就空串
export function skippedLine(list, { folder = false } = {}) {
  const items = []
  let inner = 0
  for (const one of Array.isArray(list) ? list : []) {
    if (one?.reason === 'subfolder') {
      inner += Number(one.count) || 0
      continue
    }
    const name = baseName(String(one?.path || ''))
    if (folder && (name.startsWith('.') || NOISE.test(name))) continue
    const why = whyText(skipKey(one))
    if (name && why) items.push(t('St412.item', { name, why }))
  }
  const parts = []
  if (items.length) parts.push(t('St412', { list: items.join('、') }))
  if (inner > 0) parts.push(t('St412.folders', { count: inner }))
  return parts.join('；')
}
