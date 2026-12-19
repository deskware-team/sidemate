// 0.4 升 0.5 的搬家：把 news.json 里 0.4 的新闻主题各变成新闻 bot 的一条例行，只搬一次。
// 纯 node 模块，不引 electron，node --test 直接测。例行引擎（app/routines/engine.mjs）从外面给，
// 搬哪几条记在 data\news-moved.json（主题 id → 例行 id）：记号在就不再搬。
// 这里不改 news.json 和 news\ 目录（装回 0.4 要照常用）；0.3 的多主题老格式由 loadTopics 先备份再改写（./topics.mjs）。

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

import { t } from '../copy/copy.mjs'
import { loadNewsPrefs, loadTopics } from './topics.mjs'

// 搬过去的那几条例行归新闻 bot（app/bots/templates.mjs 默认就有的那个）
export const NEWS_BOT_ID = 'news'
// 搬家记号的版本（以后改搬法就加一版）
const MOVED_VERSION = 1

// 一条例行的 task 怎么写：主题叫什么、用户想看什么、照 sidemate-news 技能出一期。
// 例行到点看不到现在这段对话，task 要写完整。
export function movedRoutineTask(topic) {
  return t('newsMove.task', { name: String(topic?.name ?? '').trim() || String(topic?.id ?? ''), want: String(topic?.want ?? '').trim() })
}

// 0.4 的 days 写法换成例行的：daily / weekdays 照旧，monday 换成「每周一」的数组
export function routineDays(days) {
  if (days === 'weekdays') return 'weekdays'
  if (days === 'monday') return [1]
  return 'daily'
}

// 读搬家记号：{ version, moved: { 主题id: 例行id } }。没有、坏了给 null
function readMoved(file) {
  let raw = null
  try {
    raw = JSON.parse(readFileSync(String(file ?? ''), 'utf8'))
  } catch {
    return null
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const moved = raw.moved
  if (!moved || typeof moved !== 'object' || Array.isArray(moved)) return null
  return moved
}

// 写盘：先写临时文件再改名顶上（写一半断电不留半个记号）
function writeMoved(file, moved) {
  mkdirSync(dirname(String(file ?? '')), { recursive: true })
  const temp = `${file}.tmp`
  writeFileSync(temp, `${JSON.stringify({ version: MOVED_VERSION, moved }, null, 2)}\n`, 'utf8')
  renameSync(temp, file)
}

// 搬家：routines 是例行引擎（createRoutines 那个）；topicsFile 是 news.json 的路径；movedFile 是记号的路径。
// 已经有同样 task 的例行（以前搬过、记号丢了）不重复建，直接记到名下。
// 返回 { ok, moved }：moved 是这次记下名来的主题个数。写不上记号就只记日志，下回再搬一遍（有同样 task 的拦着，不会翻倍）。
export function moveNewsTopics({ routines, topicsFile, movedFile, log = () => {} } = {}) {
  if (!routines || typeof routines.add !== 'function' || typeof routines.list !== 'function') return { ok: false, moved: 0 }
  try {
    if (readMoved(movedFile)) return { ok: true, moved: 0 }
    const topics = loadTopics(topicsFile)
    // 一个主题都没有：不建例行，也不记号（用户以后装回 0.4 订了主题再升上来，还能搬）
    if (!topics.length) return { ok: true, moved: 0 }
    const prefs = loadNewsPrefs(topicsFile)
    const taken = new Map(routines.list(NEWS_BOT_ID).map((one) => [String(one.task ?? ''), String(one.id ?? '')]))
    const moved = {}
    for (const topic of topics) {
      if (!topic || !topic.id) continue
      const task = movedRoutineTask(topic)
      // 以前搬过（记号丢了）：那一条例行还在，不重复建
      const same = taken.get(task)
      if (same) {
        moved[topic.id] = same
        continue
      }
      try {
        const one = routines.add(NEWS_BOT_ID, {
          task,
          // 卡上给人看的短名字：就用 0.4 的主题名
          name: String(topic?.name ?? '').trim(),
          // at 缺的、写错的 loadTopics 已经按 08:00 归好
          at: topic.at,
          days: routineDays(topic.days),
          // 0.4 停用了的主题：搬过来也是关着的
          enabled: topic.enabled !== false,
          catchUp: prefs.catchUp !== false,
        })
        moved[topic.id] = one.id
        taken.set(task, one.id)
      } catch (error) {
        log('news-move-add-failed', { topic: topic.id, error: error?.message || String(error) })
      }
    }
    writeMoved(movedFile, moved)
    log('news-moved', { count: Object.keys(moved).length })
    return { ok: true, moved: Object.keys(moved).length }
  } catch (error) {
    log('news-move-failed', { error: error?.message || String(error) })
    return { ok: false, moved: 0 }
  }
}
