// 伙伴名下的定时任务清单（0.5.2）：桌伴每一轮给伙伴带一份现在有哪些（什么时候、做什么、开没开），
// 清单变了（侧栏删 / 停 / 开、伙伴自己建）下一轮多说一句「定时任务有变化」，伙伴不会还说旧话。
// 存放和对比照 app/bots/folders.mjs 的 syncFoldersNote：每个伙伴一份、内容一样就不动，变了才重写，
// 并把这次少掉的那几条一起带回去，伙伴知道自己那条被用户删了。
// 放在定时任务那个目录里（跟盯文件夹的 <id>.watch.json 一个地方）：伙伴文件夹根上的东西下次启动会被挪进「资料」。
// 这个文件里还有一样要跟用户说的话：这一期没做成时的那封信（原来只在侧栏看得到，对话里一句都没有）。

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { t } from '../copy/copy.mjs'
import { routineLine, routineTitle } from './routine.mjs'

// 这个伙伴那份清单放在哪（定时任务的目录里）
export function routinesNoteFile(root, botId) {
  return join(String(root ?? ''), 'routines', `${String(botId ?? '')}.note.json`)
}

// 一条：什么时候 · 做什么 · 开没开
export function routineNoteLine(one) {
  return `${routineLine(one)} · ${one?.enabled === false ? t('routines.off') : t('routines.on')}`
}

// 现在这个伙伴名下的清单：每条一行
export function routineNoteLines(list) {
  return (Array.isArray(list) ? list : []).filter((one) => one && typeof one === 'object').map(routineNoteLine)
}

// 对一遍：清单变了就重写那份清单。回 { changed, gone }：gone 是这次少掉的那几条（照旧的样子）
export function syncRoutinesNote(file, list) {
  const items = (Array.isArray(list) ? list : []).filter((one) => one && typeof one === 'object')
  const rows = items.map((one) => ({ id: String(one.id ?? ''), line: routineNoteLine(one) }))
  const path = String(file ?? '')
  let before = null
  try { before = JSON.parse(readFileSync(path, 'utf8')) } catch { before = null }
  const old = Array.isArray(before) ? before.filter((one) => one && typeof one === 'object') : []
  const nowIds = new Set(rows.map((one) => one.id))
  const gone = old.filter((one) => !nowIds.has(String(one.id ?? ''))).map((one) => String(one.line ?? ''))
  // 头一回（还没有那份清单）：只存下现在的，不算有变化
  const changed = before !== null && (old.length !== rows.length || rows.some((one, index) => String(old[index]?.line ?? '') !== one.line))
  if (before === null || changed) {
    // 写不进去也不停摆：清单没存上，下一轮还说有变化
    try {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, `${JSON.stringify(rows, null, 2)}\n`, 'utf8')
    } catch { /* 存不上就算了 */ }
  }
  return { changed, gone }
}

// 给伙伴的那段话：现在有哪些；变了就多说一句（少了哪几条也说出来）
export function routinesNoteText(lines, { changed = false, gone = [] } = {}) {
  const list = (Array.isArray(lines) ? lines : []).filter(Boolean)
  const less = (Array.isArray(gone) ? gone : []).filter(Boolean)
  if (!list.length) return changed && less.length ? `${t('routines.noteChanged', { list: t('routines.noteNone') })}${t('routines.noteGone', { gone: less.join('\n') })}` : ''
  if (!changed) return t('routines.noteNow', { list: list.join('\n') })
  return `${t('routines.noteChanged', { list: list.join('\n') })}${less.length ? t('routines.noteGone', { gone: less.join('\n') }) : ''}`
}

// 这一轮发给模型的话：前面带一份「现在的定时任务」，用分隔线跟用户那句隔开（清单是桌伴带的，不是用户说的；用户那句别当成清单里哪一条的新说明）
export function notePrompt(prompt, { file, list, hint = '' } = {}) {
  const { changed, gone } = syncRoutinesNote(file, list)
  const text = routinesNoteText(routineNoteLines(list), { changed, gone })
  if (!text) return String(prompt ?? '')
  return `${hint}${text}\n${t('routines.noteEdge')}\n${String(prompt ?? '')}`
}

// 这一期没做成：也给用户送一封信，说清这次没做成、为什么（原来只送做成的，失败了在对话里一句都没有）
export function failedLetter(event) {
  const task = routineTitle(event?.routine)
  const why = String(event?.run?.text || '').trim()
  const head = t('bots.wire.routineFailedHead', { task, day: event?.run?.day })
  return { text: [head, why].filter(Boolean).join('\n'), from: t('bots.wire.routineFrom', { name: task }), said: why || head }
}
