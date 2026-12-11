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
          enabled: { type: 'boolean', description: t('routines.enabledParam') },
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
const LAST_KEYS = {
  done: 'routines.lastDone',
  quiet: 'routines.lastQuiet',
  failed: 'routines.lastFailed',
  blocked: 'routines.lastBlocked',
  missed: 'routines.lastMissed',
  interrupted: 'routines.lastInterrupted',
}

function lastWords(run) {
  if (!run) return t('routines.lastNever')
  if (run.status === 'running') return t('routines.lastRunning')
  const key = LAST_KEYS[run.status]
  return key ? t(key, { day: run.day }) : t('routines.lastNever')
}

// 把四个工具接到一个引擎上。bot 只能看、改自己的例行：
// 别的 bot 的 id 一律当「没有这条」，参数不对回 isError 和一句中文。
// canWatch(botId, folder)：「来了新文件就做」的文件夹得是这个伙伴能看的（0.5.1，app/bots/folders.mjs）
export function createRoutineTools(engine, { nameOf = null, canWatch = () => false } = {}) {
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
  function othersLine(others) {
    const counts = new Map()
    for (const one of others) counts.set(one.botId, (counts.get(one.botId) || 0) + 1)
    const named = typeof nameOf === 'function' ? [...counts].map(([id, count]) => [String(nameOf(id) || ''), count]) : []
    if (!named.length || named.some(([name]) => !name)) return t('routines.othersHave', { count: others.length })
    return t('routines.othersNamed', { list: named.map(([name, count]) => t('routines.othersItem', { name, count })).join(t('routines.othersSep')) })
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
        const routine = engine.add(botId, args)
        // 「来了新文件就做」的建好不先跑（还没有新文件）
        if (args?.run_now !== false && !folderOf(routine)) {
          // 建好当场先跑一次：跑的结果从事件那条路进 bot 的对话，这儿不等它
          try { void engine.runNow(routine.id) } catch { /* 当场跑不了就算了，下个到点照跑 */ }
        }
        return { text: t('routines.added', { line: routineLine(routine), id: routine.id }) + nextWords(routine) }
      }
      if (name === 'update_routine') {
        const routine = own(botId, args?.id)
        if (!routine) throw new Error(t('routines.notFound'))
        checkFolder(botId, args)
        const next = engine.update(routine.id, args)
        return { text: t('routines.updated', { line: routineLine(next), id: next.id }) + nextWords(next) }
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
