// 0.4 新闻主题的存取：主题怎么读、存在哪、以前生成的每一期在哪个文件夹。
// 纯 node 模块，不带界面，也不抓内容。0.5 里 0.4 的新闻后台停了：这份文件只用来
// 升级时把主题搬成新闻 bot 的例行（./migrate.mjs）、把以前生成的那几期列出来
// （app/bots/materials.mjs）。news\ 目录不改；news.json 只有 0.3 留下的多主题老格式会先备份成
// news.json.bak-0.4、再改写成新格式（loadTopics，0.4 也认），别的不动（装回 0.4 照常用）。

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { localName } from './name.mjs'
import { t } from '../copy/copy.mjs'

// 默认的时间点。
export const DEFAULT_AT = '08:00'
// 主题隔几天跑一次：每天、工作日（周一到周五）、每周一。
export const DEFAULT_DAYS = 'daily'
// 「想看什么」最长写多少字（0.4 起是一句话；合并升级拼出来可能长，所以比老弹窗时代的 200 长）。
export const WANT_MAX = 500
// 这个主题后台生成时自动配置的权限：拒绝（deny，默认）/ 允许（allow，会话切成完全访问）。
export const DEFAULT_PERMISSION = 'deny'
// 整个新闻页的设置：错过要不要补、好了要不要说一声、后台能不能跑命令改文件。
export const DEFAULT_PREFS = { catchUp: true, notify: true, permission: DEFAULT_PERMISSION }
// 排好的那一页叫这个名字，就放在当天的日期目录里。
export const PAPER_FILE = t('report.file')

// 是不是合法的时间点写法。
function validAt(at) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(at ?? '').trim())
  if (!match) return false
  const hour = Number(match[1])
  const minute = Number(match[2])
  return hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59
}

// 隔几天跑一次：缺省按每天，写错的原样留着（搬例行时 monday 之外的写错都按每天搬）。
function normalizeDays(days) {
  if (days === undefined || days === null || days === '') return DEFAULT_DAYS
  return String(days)
}

// 补齐缺省字段。空缺的东西按默认来。
export function normalizeTopic(topic) {
  const src = topic && typeof topic === 'object' ? topic : {}
  const want = typeof src.want === 'string' ? src.want.trim() : ''
  const stored = typeof src.name === 'string' ? src.name.trim() : ''
  // 起这个名字时用的那句话。跟 want 对不上（含老数据没有这一项）说明名字该重起了。
  const nameOf = typeof src.nameOf === 'string' ? src.nameOf.trim() : ''
  // 名字是用户自己改的：那句话再怎么换都不自动重起，也不问模型。
  const nameBy = src.nameBy === 'user' ? 'user' : 'auto'
  // 名字是自动总结的：那句话换了，按本地规则重起一个。
  const name = nameBy === 'user' ? stored : (want && nameOf !== want ? (localName(want) || stored) : stored)
  const at = validAt(src.at) ? String(src.at).trim() : DEFAULT_AT
  return {
    id: typeof src.id === 'string' && src.id.trim() ? src.id.trim() : '',
    name,
    // 名字归谁管：user 是用户自己改的，auto 是自动的
    nameBy,
    nameOf,
    want,
    at,
    days: normalizeDays(src.days),
    // 权限只有两个：拒绝、允许；别的写法都当拒绝
    permission: src.permission === 'allow' ? 'allow' : DEFAULT_PERMISSION,
    enabled: src.enabled !== false,
    createdAt: typeof src.createdAt === 'string' && src.createdAt ? src.createdAt : new Date().toISOString(),
  }
}

// 读主题清单：文件缺了或坏了就当空的。
// 0.4 起文件写成 version 2。version 1 是 0.3 写的，也可能是 0.4 测试版写的，分不清的时候不动那句话：
// - 好几个主题、又没有 bak-0.4：只能是 0.3 直接升上来的（0.4 测试版见到好几个就合成一个、并留下备份）。
//   几个主题原样留着，每项的那句话写成「名字：想看什么」，名字用用户原来起的那个（nameOf 记成新那句话）；
//   改写前先备份成 news.json.bak-0.4。
// - 其余（只有一个主题，或者 bak-0.4 已经在）：那句话可能是用户在 0.4 测试版里自己改过的，不拼名字，
//   名字按那句话重新起（normalizeTopic 发现 nameOf 对不上就用本地规则，模型的名字后台再换）。
//   只有一个主题时拼上名字会把用户改过的那句话弄错（比如拼成「AI 行业：网络安全的新产品」）。
// 升级不弹任何提示。
export const TOPICS_VERSION = 2

export function loadTopics(file) {
  let raw
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return []
  }
  const list = Array.isArray(raw?.topics) ? raw.topics : []
  const items = list.filter((item) => item && typeof item === 'object')
  if (!items.length) return []
  const backup = `${file}.bak-0.4`
  const legacy = !(Number(raw?.version) >= TOPICS_VERSION)
  if (legacy && items.length > 1 && !existsSync(backup)) {
    const upgraded = items.map((item) => {
      const name = typeof item.name === 'string' ? item.name.trim() : ''
      const want = typeof item.want === 'string' ? item.want.trim() : ''
      const joined = name && want ? Array.from(`${name}：${want}`).slice(0, WANT_MAX).join('') : (want || name)
      return { ...item, want: joined, name, nameOf: joined }
    })
    try {
      copyFileSync(file, backup)
      saveTopics(file, upgraded.map(normalizeTopic))
    } catch { /* 备份不上也照常升级 */ }
    return upgraded.map(normalizeTopic)
  }
  return items.map(normalizeTopic)
}

// 读文件里已经有的 prefs：存主题的时候别把它弄丢了。
function readPrefs(file) {
  let raw = null
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const prefs = raw.prefs
  if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) return null
  return prefs
}

// 整页的设置：缺省是错过补一份、好了说一声、权限是拒绝。
export function normalizePrefs(prefs) {
  const src = prefs && typeof prefs === 'object' && !Array.isArray(prefs) ? prefs : {}
  return {
    catchUp: src.catchUp === undefined ? DEFAULT_PREFS.catchUp : src.catchUp !== false,
    notify: src.notify === undefined ? DEFAULT_PREFS.notify : src.notify !== false,
    permission: src.permission === 'allow' ? 'allow' : DEFAULT_PERMISSION,
  }
}

// 读新闻页的设置：文件缺了或坏了就按默认来。
export function loadNewsPrefs(file) {
  return normalizePrefs(readPrefs(file))
}

// 存主题清单：先写临时文件再改名顶上。文件里已有的 prefs 留着。
export function saveTopics(file, topics) {
  const list = Array.isArray(topics) ? topics.filter((item) => item && typeof item === 'object') : []
  const prefs = readPrefs(file)
  const body = `${JSON.stringify({ version: TOPICS_VERSION, topics: list, ...(prefs ? { prefs } : {}) }, null, 2)}\n`
  mkdirSync(dirname(file), { recursive: true })
  const temp = `${file}.tmp`
  writeFileSync(temp, body, { encoding: 'utf8', mode: 0o600 })
  renameSync(temp, file)
}

// —————————————————————————————— 路径 ——————————————————————————————
// 主题自己那一套放在程序数据目录的 news\ 下，按主题 id 分文件夹，文件夹里按日期分每一期：
// <news>\<主题id>\<YYYY-MM-DD>
// 这里的 root 就是 news 那个目录（app/paths.mjs 里的 paths.news）。

// 主题的目录：<news>/<主题id>
export function topicDir(root, topic) {
  const id = typeof topic === 'string' ? topic.trim() : String(topic?.id ?? '').trim()
  return join(String(root ?? ''), id)
}

// 某一天的那一期：<news>/<主题id>/<YYYY-MM-DD>
export function issueDir(root, topic, date) {
  return join(topicDir(root, topic), String(date ?? '').trim())
}

// 已经出过几期：从新到旧，只认 YYYY-MM-DD 名字的文件夹。
export function issueDates(low, topic) {
  let entries
  try {
    entries = readdirSync(topicDir(low, topic), { withFileTypes: true })
  } catch {
    return []
  }
  return entries
    .filter((entry) => entry.isDirectory() && isDate(entry.name))
    .map((entry) => entry.name)
    .sort()
    .reverse()
}

// 合法日期的样子：YYYY-MM-DD
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

function isDate(text) {
  if (!DATE_PATTERN.test(String(text ?? ''))) return false
  const stamp = Date.parse(`${text}T00:00:00Z`)
  return Number.isFinite(stamp)
}
