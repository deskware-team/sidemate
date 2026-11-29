// 早报两个入口的纯逻辑：右键「新闻订阅」菜单怎么搭、日子怎么写、一份早报有几条、
// 哪些还没看，都在这里算好。不引 electron，node --test 直接测。
// 主题存取在 ./topics.mjs（issueDates、loadTopics），生成在 ./runner.mjs，
// 壳那头的接线在 ../pet/news.mjs。

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { t } from '../copy/copy.mjs'

// 合法日期的样子：YYYY-MM-DD
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
// 早报 .md 里一条选题的标题行：整行一对粗体
const ITEM_LINE = /^\*\*.+\*\*$/
// 「新闻订阅」里每个主题最多列最近这几期（11-28：5 期，再多就是「更多…」）
export const MENU_DAYS = 5

function isDate(text) {
  return DATE_RE.test(String(text ?? ''))
}

// 两个日期差几天（later - earlier），跨月跨年也对；不合法给 NaN
function dayGap(earlier, later) {
  const from = Date.parse(`${earlier}T00:00:00Z`)
  const to = Date.parse(`${later}T00:00:00Z`)
  if (!Number.isFinite(from) || !Number.isFinite(to)) return NaN
  return Math.round((to - from) / 86_400_000)
}

// 菜单里那一天怎么写：今天 11-11 · 昨天 11-10 · 11-09
export function dayLabel(date, today) {
  const gap = dayGap(String(date ?? ''), String(today ?? ''))
  const tail = String(date ?? '').slice(5)
  if (gap === 0) return t('newsMenu.today', { date: tail })
  if (gap === 1) return t('newsMenu.yesterday', { date: tail })
  return tail
}

// 数一份早报 .md 里「今天」「进展」两节的条目：一条就是一行整行粗体的标题（全部对话页新闻那行写「N 条」）。
// 两节都没有（比如「今天这个主题没有新动静」那份）就算数不出来，给 null，那行改写时间。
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

// ——————————————— 已读（程序数据目录 data\news-read.json） ———————————————

// 一个主题的「最后看过」：{ date, at }——看的是哪一天那期、什么时候看的（毫秒）。
// 同一天会重跑出第二期，光记日子分不出新旧，所以连时刻一起记。
// 老文件只记了日子：那一天整天都算看过（at 当无穷大），不然升级后旧的都冒红点。
function readMark(value) {
  if (isDate(value)) return { date: String(value), at: Infinity }
  if (!value || typeof value !== 'object' || !isDate(value.date)) return null
  const at = Number(value.at)
  return { date: String(value.date), at: Number.isFinite(at) ? at : Infinity }
}

// { [主题id]: { date, at } }。文件缺了、坏了、形状不对，都当什么都没看过。
export function readNewsRead(file) {
  let raw = null
  try {
    raw = JSON.parse(readFileSync(String(file ?? ''), 'utf8'))
  } catch {
    return {}
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const read = {}
  for (const [id, value] of Object.entries(raw)) {
    const mark = id ? readMark(value) : null
    if (mark) read[id] = mark
  }
  return read
}

// 看过一份：那个主题的「最后看过」推到那一天、这一刻。写不上也不拦着，只是红点下次还会亮。
export function markNewsRead(file, topicId, date, at = Date.now()) {
  const read = readNewsRead(file)
  if (!topicId || !isDate(date)) return read
  read[topicId] = { date: String(date), at: Number(at) }
  // 老文件里只记日子的那几项照旧写日子（无穷大写不进 JSON）
  const body = Object.fromEntries(Object.entries(read).map(([id, mark]) => [id, Number.isFinite(mark.at) ? mark : mark.date]))
  try {
    mkdirSync(dirname(String(file ?? '')), { recursive: true })
    const temp = `${file}.tmp`
    writeFileSync(temp, `${JSON.stringify(body, null, 2)}\n`, 'utf8')
    renameSync(temp, file)
  } catch { /* 存不上就算了 */ }
  return read
}

// ——————————————— 未读 ———————————————

// 一个主题有没有没看的早报：从新到旧找第一期真有条目的（空的、没生成成的不亮红点，也不算没看），
// 它比「最后看过」新才算没看——日子更新，或者同一天又出了一期、那页写成的时刻比看的时候晚。
// paperOf(date) 给那一期那页的 { at, items }（写成的时刻、条数；没有那页给 null）；不给就只按日子比。
export function unreadDate(dates, mark, paperOf) {
  const seen = readMark(mark)
  const list = (Array.isArray(dates) ? dates : []).filter(isDate).sort().reverse()
  for (const date of list) {
    const paper = typeof paperOf === 'function' ? paperOf(date) : { at: 0, items: 1 }
    if (!paper || !(Number(paper.items) > 0)) continue
    if (!seen || date > seen.date || (date === seen.date && Number(paper.at) > seen.at)) return date
    return null
  }
  return null
}

// 哪些主题有没看的早报：[{ topicId, name, date }]，没看到的日期从新到旧。
// paperOf(topic, date) 同 unreadDate，不给就只按日子比。
export function unreadTopics({ topics, datesOf, read = {}, paperOf }) {
  const readMap = read && typeof read === 'object' ? read : {}
  const out = []
  for (const topic of Array.isArray(topics) ? topics : []) {
    if (!topic || !topic.id) continue
    const dates = typeof datesOf === 'function' ? datesOf(topic) : []
    const paper = typeof paperOf === 'function' ? (date) => paperOf(topic, date) : undefined
    const date = unreadDate(dates, readMap[topic.id], paper)
    if (date) out.push({ topicId: topic.id, name: topic.name || topic.id, date })
  }
  return out.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
}

// ——————————————— 菜单 ———————————————

// 「新闻订阅」子菜单的模板（11-28 改）：
//   二级：一个主题一项（有没看的，前面一个红点，壳那头换成图标；正在生成的名字后面写「生成中」），最后「管理订阅…」
//   三级：那个主题最近 5 期（只写日子），点了开那一天的早报对话；更早的还有，最后一项「更多…」，
//         点了开任务窗「全部对话」整页、筛到新闻订阅、只看这个主题
//   topics —— 主题清单（loadTopics 的结果）
//   datesOf(topic) —— 那个主题出过哪些期（issueDates，从新到旧）
//   missedOf(topic) —— 那个主题错过的那几天（到点时桌伴没开着）
//   nameOf(topic, date) —— 那一期生成时的主题名（issueNameOf），不知道给空；跟现在的名字不一样才在菜单里写
//   read —— 新闻-已读.json 读出来的
//   paperOf(topic, date) —— 那一期那页的 { at, items }，红点照它算（见 unreadDate）
//   onOpenIssue(topicId, date) / onMore(topicId) / onManage() —— 点了干什么，由壳接上
//   busyId / busyDate —— 正在生成的主题、它在生成哪一天
export function newsMenuTemplate({ topics, datesOf, missedOf, nameOf, paperOf, read = {}, today = '', onOpenIssue, onMore, onManage, busyId = '', busyDate = '' } = {}) {
  const open = typeof onOpenIssue === 'function' ? onOpenIssue : () => {}
  const more = typeof onMore === 'function' ? onMore : () => {}
  const manage = typeof onManage === 'function' ? onManage : () => {}
  const list = (Array.isArray(topics) ? topics : []).filter((topic) => topic && topic.id)
  // 一个主题都没有：只有「加一个主题…」，点了去设置的「新闻」页
  if (!list.length) return [{ label: t('newsMenu.addTopic'), click: manage }]
  const readMap = read && typeof read === 'object' ? read : {}
  const items = list.map((topic) => {
    const dates = (typeof datesOf === 'function' ? datesOf(topic) : []).filter(isDate)
    // 错过的那几天也在列表里：那几天写明「未生成：桌伴未运行」
    const missed = (typeof missedOf === 'function' ? missedOf(topic) : []).filter(isDate)
    const all = [...new Set([...dates, ...missed])].sort().reverse()
    const busy = Boolean(busyId) && topic.id === busyId
    const days = all.slice(0, MENU_DAYS).map((date) => {
      // 只是错过、没生成的那天：灰的、不能点（点了也没有东西可开）。
      if (missed.includes(date) && !dates.includes(date)) {
        return { label: `${dayLabel(date, today)} ${t('newsMenu.missed')}`, enabled: false }
      }
      // 正在生成的那一期：还没写完，灰着写「生成中…」，不让点开半成品
      if (busy && date === busyDate) return { label: t('newsMenu.dayBusy', { day: dayLabel(date, today) }), enabled: false }
      // 那一期生成时订阅还叫旧名字（后来用户改过名）：日子后面带上当时的名字，免得旧那几期看着像混在别的订阅里
      const day = dayLabel(date, today)
      const then = typeof nameOf === 'function' ? String(nameOf(topic, date) ?? '') : ''
      return {
        label: then && then !== topic.name ? t('newsMenu.dayWithName', { day, name: then }) : day,
        click: () => open(topic.id, date),
      }
    })
    // 一份都还没有的主题：子菜单里一项灰的「还没有新闻」
    const submenu = days.length ? days : [{ label: t('newsMenu.empty'), enabled: false }]
    // 更早的还有：最后一项「更多…」
    if (all.length > MENU_DAYS) submenu.push({ type: 'separator' }, { label: t('newsMenu.more'), click: () => more(topic.id) })
    // 正在生成写「生成中」（今天的文件夹开跑时就建了，这时不算有新的）；不在生成、有没看的亮红点
    const paper = typeof paperOf === 'function' ? (date) => paperOf(topic, date) : undefined
    return {
      label: busy ? `${topic.name} ${t('newsMenu.busy')}` : topic.name,
      dot: !busy && Boolean(unreadDate(dates, readMap[topic.id], paper)),
      submenu,
    }
  })
  return [...items, { type: 'separator' }, { label: t('newsMenu.manage'), click: manage }]
}