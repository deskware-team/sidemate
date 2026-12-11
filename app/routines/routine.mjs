// 一条例行长什么样：字段怎么补默认、怎么校验、列表上那一行、到点发给 bot 的那句话。
// 校验不合格抛错，错误文字是给模型看的中文一句话（字在 app/copy/harness.mjs 的 routines 一节）。

import { basename, isAbsolute, resolve } from 'node:path'
import { t } from '../copy/copy.mjs'
import { parseAt, todayString } from './schedule.mjs'

// 0.5.1：folder 是「这个文件夹来了新文件就做」（只能是这个伙伴能看的文件夹，工具那头核）；给了就不按时间跑
export const folderOf = (routine) => (typeof routine?.folder === 'string' && isAbsolute(routine.folder) ? resolve(routine.folder) : '')
// 一次最多把几个新文件的名字写进那句话
const NEW_FILES_MAX = 20

// 到点没新东西时 bot 只回这一个词，引擎拿它认「不出声」。
export const HEARTBEAT_OK = 'HEARTBEAT_OK'
// task 最长写多少字。
export const TASK_MAX = 2000
// 列表那一行里 task 截到多少个字。
const LINE_TASK_MAX = 20
// 给人看的短名字（12-09 u3 P1-3，add_routine 的 name，可不给）最多几个字
export const ROUTINE_NAME_MAX = 20
// 卡片标题悬停看全文：task 最多给这么多字
const FULL_TASK_MAX = 300

// 空白（含换行）压成一个空格
const flat = (text) => String(text ?? '').replace(/\s+/g, ' ').trim()

// 短名字归一：不是字的当没给，压空白，截到 ROUTINE_NAME_MAX 个字
export function routineName(name) {
  if (typeof name !== 'string') return ''
  return Array.from(flat(name)).slice(0, ROUTINE_NAME_MAX).join('')
}

// 「没什么好报的」：回答去掉空白、引号和末尾的句号以后，正好是 HEARTBEAT_OK。
export function isQuietText(text) {
  const cleaned = String(text ?? '')
    .trim()
    .replace(/[`'"]/g, '')
    .replace(/[。.！!]+$/, '')
    .trim()
  return cleaned === HEARTBEAT_OK
}

// 字符个数（中文按一个字算）。
export function charLength(text) {
  return Array.from(String(text ?? '')).length
}

// days 归一：'daily' / 'weekdays' / 星期数组（去重、排序）；缺省每天。
export function normalizeDays(days) {
  if (days === undefined || days === null || days === '') return 'daily'
  if (Array.isArray(days)) {
    // 7 也当周日（模型很自然会写 1–7，12-10 r8）
    const set = new Set(days.map(Number).filter((one) => Number.isInteger(one) && one >= 0 && one <= 7).map((one) => one % 7))
    const list = [...set].sort((a, b) => a - b)
    // 七天全有就是每天、周一到周五就是工作日：名字写「每天」「工作日」，不把七天一个个列出来（12-10 r9）
    if (list.length === 7) return 'daily'
    if (list.join(',') === '1,2,3,4,5') return 'weekdays'
    return list
  }
  return String(days).trim()
}

// at 归一成 HH:MM（'9:00' 存成 '09:00'）；写法不对原样留着，交给校验去拦。
export function formatAt(at) {
  const parsed = parseAt(at)
  if (!parsed) return String(at ?? '').trim()
  return `${String(parsed.hour).padStart(2, '0')}:${String(parsed.minute).padStart(2, '0')}`
}

// days 取值合不合法：'daily'、'weekdays'、非空的星期数组（0–6 的整数，7 也当周日）。
function validDays(days) {
  if (days === undefined || days === null || days === '') return true
  if (days === 'daily' || days === 'weekdays') return true
  if (!Array.isArray(days) || days.length === 0) return false
  return days.every((one) => Number.isInteger(one) && one >= 0 && one <= 7)
}

// 校验：add 全查；update 只查给了的项。不合格抛错。
export function assertRoutineFields(fields, { partial = false } = {}) {
  const src = fields && typeof fields === 'object' ? fields : {}
  if (!partial || src.task !== undefined) {
    const task = typeof src.task === 'string' ? src.task.trim() : ''
    if (charLength(task) < 1 || charLength(task) > TASK_MAX) throw new Error(t('routines.badTask'))
  }
  if (src.folder !== undefined && src.folder !== '' && !folderOf(src)) throw new Error(t('routines.folderNotGiven'))
  // 给了 folder 的（来了新文件就做）不要时间；没给的照旧要 at
  const byFolder = Boolean(folderOf(src))
  if (!partial && !byFolder && (src.at === undefined || src.at === '')) throw new Error(t('routines.needWhen'))
  if (!byFolder && src.at !== undefined && !parseAt(src.at)) throw new Error(t('routines.badAt'))
  if (!byFolder && (!partial || src.days !== undefined)) {
    if (!validDays(src.days)) throw new Error(t('routines.badDays'))
  }
}

// 存在文件里的例行补齐缺省字段：坏了的项按默认来。
export function normalizeRoutine(src) {
  const one = src && typeof src === 'object' ? src : {}
  const stamp = new Date().toISOString()
  return {
    id: typeof one.id === 'string' && one.id.trim() ? one.id.trim() : '',
    botId: typeof one.botId === 'string' ? one.botId.trim() : '',
    name: routineName(one.name),
    task: typeof one.task === 'string' ? one.task.trim() : '',
    at: folderOf(one) ? '' : formatAt(one.at),
    days: normalizeDays(one.days),
    folder: folderOf(one),
    enabled: one.enabled !== false,
    catchUp: one.catchUp !== false,
    notify: one.notify !== false,
    createdAt: typeof one.createdAt === 'string' && one.createdAt ? one.createdAt : stamp,
    updatedAt: typeof one.updatedAt === 'string' && one.updatedAt ? one.updatedAt : stamp,
  }
}

// 例行 id：引擎发，唯一。r_20261207_ab12 这样。
export function makeRoutineId(now = Date.now(), taken = []) {
  const used = new Set(Array.isArray(taken) ? taken : [])
  const day = todayString(new Date(now)).replace(/-/g, '')
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const id = `r_${day}_${Math.random().toString(36).slice(2, 6)}`
    if (!used.has(id)) return id
  }
  // 随机撞满了（不可能）：拿时刻戳兜底
  return `r_${day}_${now.toString(36)}`
}

// 星期几那几个字：「周一、周三」。
const WEEK_NAMES = t('routines.weekNames').split('\n')

function dayNames(days) {
  const numbers = Array.isArray(days)
    ? [...new Set(days.map(Number).filter((one) => Number.isInteger(one)))].sort((a, b) => a - b)
    : []
  return numbers.map((one) => WEEK_NAMES[one] ?? '').filter(Boolean).join('、')
}

// days 那一段的文案：每天 / 工作日 / 每周一、周三。
function daysLabel(days) {
  if (Array.isArray(days)) return t('routines.onTheseDays', { names: dayNames(days) })
  const kind = String(days ?? '').trim()
  if (kind === 'weekdays') return t('routines.onWeekdays')
  return t('routines.everyDay')
}

// task 截到 max 个字（先把换行、连着的空白压成一个空格），长了加「…」。
function cutTask(task, max = LINE_TASK_MAX) {
  const chars = Array.from(flat(task))
  if (chars.length <= max) return chars.join('')
  return `${chars.slice(0, max).join('')}${t('routines.cutSuffix')}`
}

// 任务窗侧栏那一行（0.5，12-08 定稿）：上面写做什么，下面写什么时候做（「每天 08:00」）。
// 「做什么」有短名字就写短名字（给人看的），没有退回截 task 前 20 个字（task 是写给模型的）
export function routineTitle(routine) {
  return routineName(routine?.name) || cutTask(routine?.task)
}
// 标题悬停看全文：有短名字就是它，没有就是 task（压成一行，太长的截到 300 个字）
export function routineFull(routine) {
  return routineName(routine?.name) || cutTask(routine?.task, FULL_TASK_MAX)
}
export function routineWhen(routine) {
  const one = routine ?? {}
  if (folderOf(one)) return t('routines.whenFolder', { name: basename(folderOf(one)) })
  return `${daysLabel(one.days)} ${one.at ?? ''}`.trim()
}

// 一句话，列表上用：「每周一 09:00 · 起草本周周报」「『录音稿』来了新文件 · 整理成纪要」（有短名字就写短名字）。
export function routineLine(routine) {
  const one = routine ?? {}
  return `${routineWhen(one)} · ${routineTitle(one)}`
}

// 到点发给 bot 的那句话：主进程拿它开一段单独的会话。
// day 是今天的日期（YYYY-MM-DD），outputDir 是这次产出放哪（相对 bot 的文件夹）；
// files 是「来了新文件就做」这一次来的新文件（完整路径），最多列 NEW_FILES_MAX 个
export function routinePrompt(routine, { day, outputDir, files = [] } = {}) {
  const one = routine ?? {}
  const list = Array.isArray(files) ? files.filter((path) => typeof path === 'string' && path) : []
  const fresh = list.length
    ? ['', t('routines.promptNewFiles', { name: basename(folderOf(one)), list: list.slice(0, NEW_FILES_MAX).join('\n') }), ...(list.length > NEW_FILES_MAX ? [t('routines.promptMoreFiles', { count: list.length })] : [])]
    : []
  return [
    t('routines.promptHead', { line: routineLine(one), day: String(day ?? '') }),
    '',
    String(one.task ?? ''),
    ...fresh,
    '',
    t('routines.promptFiles', { dir: String(outputDir ?? '') }),
    t('routines.promptQuiet'),
  ].join('\n')
}
