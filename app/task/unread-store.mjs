// 未读红点存盘：重启以后红点还在。只存这段对话的历史 id 和伙伴 id（不存内容），
// 放在 <数据根>\data\unread.json，写的时候先写临时文件再改名顶上（断电不留半个文件）。
// 只给主进程用（引 node:）。

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { appPaths } from '../paths.mjs'

// 存哪儿
export function unreadFile(root) {
  const base = String(root ?? '')
  return base ? join(appPaths(base).data, 'unread.json') : ''
}

// 读回来：[{ id: 历史 id, bot: 伙伴 id }]；读不出来当没有
export function readUnread(root) {
  const file = unreadFile(root)
  if (!file) return []
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'))
    return Array.isArray(data?.ids) ? data.ids.filter((one) => one && typeof one === 'object') : []
  } catch {
    return []
  }
}

// 写下去：先写临时文件再改名顶上
export function writeUnread(root, ids) {
  const file = unreadFile(root)
  if (!file) return false
  try {
    mkdirSync(dirname(file), { recursive: true })
    const tmp = `${file}.tmp`
    writeFileSync(tmp, `${JSON.stringify({ version: 1, ids: Array.isArray(ids) ? ids : [] })}\n`, 'utf8')
    renameSync(tmp, file)
    return true
  } catch {
    return false
  }
}
