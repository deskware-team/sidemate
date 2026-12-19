// 给 bot 的四个例行工具：工具定义和分发。主进程把 routineTools() 挂到本地工具服务上，
// 收到调用就转给 callRoutineTool。定义跟工具列表那个格式一样（name / description / inputSchema）。
// 例行是 bot 跟用户说好了以后自己建的，不给编辑表单：bot 拿这四个管自己的例行。

import { basename } from 'node:path'
import { t } from '../copy/copy.mjs'
import { folderOf, routineLine } from './routine.mjs'
import { nextAllowedRun } from './schedule.mjs'

// 下一次到点是哪天几点（回给模型照着说；12-10 r7：17:13 建「每天 17:00」，它说今天 17:00 就提醒）。算不出就空着。
// 「来了新文件就做」的（0.5.1）：说清楚什么时候会叫它
function nextWords(routine, now = Date.now()) {
  if (folderOf(routine)) return routine?.enabled === false ? '' : t('routines.nextFolder', { name: basename(folderOf(routine)) })
  const at = routine?.enabled === false ? null : nextAllowedRun(routine, now)
  if (!at) return ''
  const d = new Date(at)
  const two = (n) => String(n).padStart(2, '0')
  return t('routines.next', { month: d.getMonth() + 1, day: d.getDate(), time: `${two(d.getHours())}:${two(d.getMinutes())}` })
}

// 只做一次（12-17 P0）：模型给 in_minutes（几分钟后）或 once_at（本地时间「YYYY-MM-DD HH:MM」），
// 这里换成那一刻的时刻戳交给引擎（引擎存 once）。最早 1 分钟后，最远到明年的今天（那天 23:59）。没给就回 undefined（不是这种）
// 「明年 1 月 31 号提醒我续费」能设；「一年零一天后」设不了——rc.21 按固定的 366 天算，一年零一天正好压线，
// 伙伴回「改好了」还真的建了一条（12-18 Codex P1 /）。现在按日历算：明年的今天为止。
export function onceLimit(now = Date.now()) {
  const d = new Date(now)
  const month = d.getMonth()
  d.setFullYear(d.getFullYear() + 1)
  // 2 月 29 日：明年没有 29 号，退到 2 月 28 日
  if (d.getMonth() !== month) d.setDate(0)
  d.setHours(23, 59, 0, 0)
  return d.getTime()
}
export function onceFrom(args, now = Date.now()) {
  const minutes = args?.in_minutes
  const at = typeof args?.once_at === 'string' ? args.once_at.trim() : ''
  if ((minutes === undefined || minutes === null || minutes === '') && !at) return undefined
  let stamp = NaN
  if (minutes !== undefined && minutes !== null && minutes !== '') {
    const n = Number(minutes)
    if (!Number.isFinite(n) || n < 1) throw new Error(t('routines.badOnce'))
    stamp = now + Math.round(n) * 60_000
  } else {
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})$/.exec(at)
    if (!m) throw new Error(t('routines.badOnce'))
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), 0, 0)
    if (d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[3])) throw new Error(t('routines.badOnce'))
    stamp = d.getTime()
    if (stamp <= now) throw new Error(t('routines.oncePast'))
  }
  // 精确到分：秒数抹掉，跟「HH:MM」那种一样整分到点（几分钟后的往后进到下一整分，不早于说好的时间）
  const minute = Math.ceil(stamp / 60_000) * 60_000
  // 两种写法都拿进位以后的那一刻去比：相对时间和绝对日期用同一条线，谁也过不去
  if (minute > onceLimit(now)) throw new Error(t('routines.onceFar'))
  return minute
}
// 工具参数换成给引擎的那份：in_minutes / once_at 换成 once，自己不往下传
function withOnce(args, now) {
  // 模型自己塞的 once（时刻戳）不认：只认 in_minutes / once_at 换出来的。
  // 工具参数叫 month_day（跟 at / days / folder 一样是下划线），引擎里叫 monthDay
  const { in_minutes: _m, once_at: _a, once: _o, month_day: md, ...rest } = args && typeof args === 'object' ? args : {}
  const once = onceFrom(args, now)
  const out = once === undefined ? rest : { ...rest, once }
  // 给了 month_day 就是每月几号：days 没写的话补成 monthly（模型很可能只给 month_day + at）
  if (md !== undefined && md !== null && md !== '') { out.monthDay = md; out.days = 'monthly' }
  return out
}

// 四个工具的定义：静态的，跟哪个引擎都没关系。
export function routineTools() {
  return [
    {
      name: 'list_routines',
      description: t('routines.listDescription'),
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'add_routine',
      description: t('routines.addDescription'),
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: t('routines.nameParam') },
          task: { type: 'string', description: t('routines.taskParam') },
          at: { type: 'string', description: t('routines.atParam') },
          days: {
            anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'integer' } }],
            description: t('routines.daysParam'),
          },
          folder: { type: 'string', description: t('routines.folderParam') },
          in_minutes: { type: 'integer', description: t('routines.inMinutesParam') },
          once_at: { type: 'string', description: t('routines.onceAtParam') },
          every: { type: 'integer', description: t('routines.everyParam') },
          month_day: { type: 'integer', description: t('routines.monthDayParam') },
          run_now: { type: 'boolean', description: t('routines.runNowParam') },
        },
        required: ['task'],
      },
    },
    {
      name: 'update_routine',
      description: t('routines.updateDescription'),
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: t('routines.idParam') },
          name: { type: 'string', description: t('routines.nameParam') },
          task: { type: 'string', description: t('routines.taskParam') },
          at: { type: 'string', description: t('routines.atParam') },
          days: {
            anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'integer' } }],
            description: t('routines.daysParam'),
          },
          folder: { type: 'string', description: t('routines.folderParam') },
          in_minutes: { type: 'integer', description: t('routines.inMinutesParam') },
          once_at: { type: 'string', description: t('routines.onceAtParam') },
          every: { type: 'integer', description: t('routines.everyParam') },
          month_day: { type: 'integer', description: t('routines.monthDayParam') },
          enabled: { type: 'boolean', description: t('routines.enabledParam') },
          run_now: { type: 'boolean', description: t('routines.runNowParam') },
        },
        required: ['id'],
      },
    },
    {
      name: 'remove_routine',
      description: t('routines.removeDescription'),
      inputSchema: {
        type: 'object',
        properties: { id: { type: 'string', description: t('routines.idParam') } },
        required: ['id'],
      },
    },
  ]
}

// 上次跑得怎样的一句话（list_routines 里用）。
// 0.5.2 之前记的 blocked（卡住了）不再有了；老记录照旧说得出，当成做成了
const LAST_KEYS = {
  done: 'routines.lastDone',
  quiet: 'routines.lastQuiet',
  failed: 'routines.lastFailed',
  missed: 'routines.lastMissed',
  interrupted: 'routines.lastInterrupted',
  stopped: 'routines.lastStopped',
}

// 「来了新文件就做」那几条现在盯成什么样（app/routines/folder-watch.mjs 的 state）。
// 界面上的那套说法（侧栏定时任务卡上写的那几句）拿来给伙伴看：用户问的时候照这个说。
const WATCH_STATES = {
  watching: 'side.watchWatching',
  waiting: 'side.watchWaiting',
  held: 'side.watchHeld',
  running: 'side.watchRunning',
  missing: 'side.watchMissing',
  revoked: 'side.watchRevoked',
}

// 盯成什么样的一句话（给伙伴看的）
export function watchStateWords(state, name = '') {
  const key = WATCH_STATES[String(state ?? '')]
  return key ? t(key, { name }) : ''
}

// 最近一期是什么时候：{month} 月 {day} 日 {time}（几号几点）
function whenWords(stamp) {
  const at = Number(stamp ?? 0)
  if (!at) return ''
  const d = new Date(at)
  const two = (n) => String(n).padStart(2, '0')
  return t('watch.at', { month: d.getMonth() + 1, day: d.getDate(), time: `${two(d.getHours())}:${two(d.getMinutes())}` })
}

// 「来了新文件就做」那几条现在盯成什么样、最近一期做了哪几份：
// list_routines 的输出后面接上这些（app/bots/host.mjs 那边接的）。
// 伙伴问「怎么还没出摘要」时照这个说、别猜。
// stateOf(id)：盯的状态；lastRunOf(id)：最近一期（引擎记的）；lastFireOf(id)：最近一次交出去的是哪几份。
export function watchLines(list, { stateOf = () => '', lastRunOf = () => null, lastFireOf = () => null } = {}) {
  const rows = []
  for (const one of list || []) {
    const folder = folderOf(one)
    if (!folder) continue
    const run = lastRunOf(one.id)
    const fire = lastFireOf(one.id)
    const names = (Array.isArray(fire?.files) ? fire.files : []).map((file) => basename(String(file))).filter(Boolean)
    const when = whenWords(run?.startedAt) || String(run?.day ?? '')
    const last = !run
      ? t('watch.lastNone')
      : names.length
        ? t('watch.last', { when, n: names.length, names: names.join('、') })
        : t('watch.lastDay', { when })
    const state = stateOf(one.id)
    // 在等、压着、在做：后面补一句这是什么意思、该怎么跟用户说（别自己编理由）
    const say = ['waiting', 'held', 'running'].includes(state) ? t(`watch.say.${state}`) : ''
    rows.push([one.id, `${watchStateWords(state, basename(folder))}${say}`, last].filter(Boolean).join(' · '))
  }
  return rows.join('\n')
}

function lastWords(run) {
  if (!run) return t('routines.lastNever')
  if (run.status === 'running') return t('routines.lastRunning')
  // 没做成：带上原因（用户问「上次跑得怎样」时要知道为什么没成）
  if (run.status === 'failed') {
    const why = String(run.text ?? '').trim()
    return why ? t('routines.lastFailedWhy', { day: run.day, why }) : t('routines.lastFailed', { day: run.day })
  }
  const status = run.status === 'blocked' ? 'done' : run.status
  const key = LAST_KEYS[status]
  return key ? t(key, { day: run.day }) : t('routines.lastNever')
}

// 把四个工具接到一个引擎上。bot 只能看、改自己的例行：
// 别的 bot 的 id 一律当「没有这条」，参数不对回 isError 和一句中文。
// canWatch(botId, folder)：「来了新文件就做」的文件夹得是这个伙伴能看的（0.5.1，app/bots/folders.mjs）
export function createRoutineTools(engine, { nameOf = null, canWatch = () => false, now = () => Date.now() } = {}) {
  // 给了 folder 的：得是这个伙伴能看的文件夹
  function checkFolder(botId, args) {
    if (typeof args?.folder !== 'string' || !args.folder.trim()) return
    if (!folderOf(args) || !canWatch(String(botId ?? ''), folderOf(args))) throw new Error(t('routines.folderNotGiven'))
  }
  // 这个 bot 的这条例行：不是他的当没有。
  function own(botId, id) {
    const routine = engine.get(id)
    if (!routine || routine.botId !== String(botId ?? '')) return null
    return routine
  }

  // 别的伙伴名下的：叫得出名字就按伙伴分开说几条（「桌伴」1 条、「新闻」2 条），叫不出就只说总数（12-10 r9）
  // 名字、时间、开没开都写上：用户问「我有哪些定时任务」时照这个说，别只说条数
  function othersLine(others) {
    const groups = new Map()
    for (const one of others) {
      if (!groups.has(one.botId)) groups.set(one.botId, [])
      groups.get(one.botId).push(one)
    }
    const named = typeof nameOf === 'function' ? [...groups].map(([id, list]) => [String(nameOf(id) || ''), list]) : []
    if (!named.length || named.some(([name]) => !name)) return t('routines.othersHave', { count: others.length })
    const items = named.map(([name, list]) => t('routines.othersItem', { name, list: list.map((one) => `${routineLine(one)} · ${one.enabled ? t('routines.on') : t('routines.off')}`).join(t('routines.othersSep')) }))
    return t('routines.othersNamed', { list: items.join(t('routines.othersSep')) })
  }

  async function callRoutineTool(botId, name, args = {}) {
    try {
      if (name === 'list_routines') {
        const list = engine.list(botId)
        // 只列这个伙伴自己的；别的伙伴名下还有的说一声，别让模型说成「你一条都没有」（12-10 r8）
        const others = engine.list().filter((one) => one.botId !== String(botId ?? ''))
        const tail = others.length ? `\n${othersLine(others)}` : ''
        if (!list.length) return { text: t('routines.noneListed') + tail }
        const lines = list.map((one) => t('routines.listLine', {
          id: one.id,
          line: routineLine(one),
          onOff: one.enabled ? t('routines.on') : t('routines.off'),
          last: lastWords(engine.lastRun(one.id)),
        }))
        return { text: lines.join('\n') + tail }
      }
      if (name === 'add_routine') {
        // 不合格会抛中文错误，下面 catch 住回 isError
        checkFolder(botId, args)
        const routine = engine.add(botId, withOnce(args, now()))
        // 建好默认不跑，等下一次到点；只有明确说「现在先来一期」才当场跑
        // （「来了新文件就做」的建好不先跑：还没有新文件）
        if (args?.run_now === true && !folderOf(routine)) {
          // 当场跑一次：跑的结果从事件那条路进 bot 的对话，这儿不等它
          try { void engine.runNow(routine.id) } catch { /* 当场跑不了就算了，下个到点照跑 */ }
        }
        return { text: t('routines.added', { line: routineLine(routine), id: routine.id }) + nextWords(routine, now()) }
      }
      if (name === 'update_routine') {
        const routine = own(botId, args?.id)
        if (!routine) throw new Error(t('routines.notFound'))
        checkFolder(botId, args)
        const next = engine.update(routine.id, withOnce(args, now()))
        // 改完默认不跑；用户明确要马上看一期才当场跑（结果从事件那条路进 bot 的对话，这儿不等它）
        if (args?.run_now === true) {
          try { void engine.runNow(next.id) } catch { /* 当场跑不了就算了，下个到点照跑 */ }
        }
        return { text: t('routines.updated', { line: routineLine(next), id: next.id }) + nextWords(next, now()) }
      }
      if (name === 'remove_routine') {
        const routine = own(botId, args?.id)
        if (!routine) throw new Error(t('routines.notFound'))
        engine.remove(routine.id)
        return { text: t('routines.removed', { line: routineLine(routine) }) }
      }
      throw new Error(t('routines.noTool', { name: String(name ?? '') }))
    } catch (error) {
      return { text: error?.message || String(error), isError: true }
    }
  }

  return { routineTools, callRoutineTool }
}
