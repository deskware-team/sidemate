// 0.5 的 bot 在主进程这边要的几样：信箱（bot 之间发信）、例行（到点做的事）、本地工具服务。
// 都挂在同一个本地服务上（app/mailbox 起的那个），bot 那段对话的每一轮把它带进会话参数（mcpServers）。
// 信送进对方 bot 的会话、例行到点在 bot 文件夹里开单独的一段，都交给外面给的函数：这里只做接线。
// 只给主进程用，不引 electron。

import { join, resolve } from 'node:path'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createMailbox } from '../mailbox/index.mjs'
import { createHosts } from '../browser/hosts.mjs'
import { createRoutines } from '../routines/engine.mjs'
import { routineFileName, routineName, routinePrompt } from '../routines/routine.mjs'
import { createFolderWatch } from '../routines/folder-watch.mjs'
import { watchLines } from '../routines/tools.mjs'
import { watchBusy } from '../pet/busy.mjs'
import { cpus } from 'node:os'
import { withPaperTitle } from '../news/entry.mjs'
import { t } from '../copy/copy.mjs'
import { botDir, botIdOfWork, botWorkDir } from './index.mjs'
import { checkFolders, readFolders } from './folders.mjs'
import { copyMaterials } from '../workspace/index.mjs'

// 盯文件夹那头隔多久对一遍「该盯哪些」（例行加了删了、文件夹收回了）：只是读一下内存里的清单，不碰磁盘上的文件夹
const WATCH_SYNC_MS = 15_000

// 定时任务跑完：这一次的文件夹里有一期新闻，第一行缺了「# 主题名 日期 新闻」就补上（../news/entry.mjs）。
// 新出的那一期文件名叫「定时任务名 日期.md」（老的那几期还叫「新闻.md」，照样能读）：模型照旧写「新闻.md」，这儿给它改成新名字。
// 读不了、改不了名就算了，只记一行日志
export function titlePaper(root, routine, { day, outputDir }, log) {
  const dir = join(botWorkDir(root, routine.botId), String(outputDir ?? ''))
  const file = join(dir, routineFileName(routine, day))
  if (!existsSync(file)) {
    const old = join(dir, t('report.file'))
    if (!existsSync(old)) return
    try {
      renameSync(old, file)
      log('paper-renamed', { routine: routine.id })
    } catch (error) {
      log('paper-rename-failed', { error: error?.message || '' })
      return
    }
  }
  let text = ''
  try { text = readFileSync(file, 'utf8') } catch { return }
  const next = withPaperTitle(text, { topic: routineName(routine.name), day })
  if (next === text) return
  try { writeFileSync(file, next, 'utf8'); log('paper-titled', { routine: routine.id }) } catch (error) { log('paper-title-failed', { error: error?.message || '' }) }
}

// 信头那一行（app/mailbox 的 promptFor 写的）：拆出是谁来的、正文是什么，界面上用
const HEAD = /^【(?:来自(?: bot)?)?「([^」]+)」[^】]*】[^\n]*\n?/
export function splitLetter(text) {
  const raw = String(text ?? '')
  const hit = HEAD.exec(raw)
  if (!hit) return { from: '', body: raw }
  return { from: hit[1], body: raw.slice(hit[0].length) }
}

// root：数据根；list()：现在有哪些 bot；deliver(botId, text, { said, from })：往这个 bot 的会话里送一句、等回答；
// runRoutine(routine, { prompt, outputDir })：在 bot 文件夹里开一段单独的会话跑例行；onRoutine(event)：例行做完、错过……
// browser（可不给）：{ command, baseArgs, nodePath, cliPath } 内置浏览器怎么起（app/browser/hosts.mjs）、
// Playwright MCP 用哪个 node 跑哪个 cli；guardReady()：dsh 的浏览器工具闸挂上了没有，没挂上就不给浏览器工具；
// onWatchState(id, state)：盯文件夹那条的 state 变了（在等、压着、暂停…，侧栏那行字跟着换）
export function createBotHost({ root, list, deliver, runRoutine, onRoutine = () => {}, onMail = () => {}, isBusy = () => false, onWatchState = () => {}, log = () => {}, browser = null, guardReady = () => false }) {
  const mailbox = createMailbox({
    dir: join(root, 'mail'),
    isBusy,
    // list_bots 每行带上那个伙伴的文件夹（12-16：伙伴之间能互相读资料、记忆、对话记录）
    folderOf: (id) => botDir(root, id),
    // 转交文件（0.5.1）：复制进对方的资料（received\，跟用户拖给它的放一起），规矩跟拖文件一样（类型、大小、读不读得了）
    attach: (_from, to, paths) => {
      const got = copyMaterials({ workspace: botWorkDir(root, to), paths })
      log('mail-attach', { to, copied: got.copied.length, skipped: got.skipped.length })
      return { copied: got.copied.map((one) => one.to), skipped: got.skipped.map((one) => one.path) }
    },
    deliver: (botId, text) => {
      const { from, body } = splitLetter(text)
      return deliver(botId, text, { from, said: body })
    },
    onEvent: (event) => {
      if (event.type === 'refused' || event.type === 'server-error') return log('mail-' + event.type, { status: event.status ?? null, bot: event.bot || '', why: event.why || event.error || '' })
      log('mail', { type: event.type, from: event.from, to: event.to, round: event.round })
      onMail(event)
    },
  })
  // 这个文件夹是不是这个伙伴能看的（「来了新文件就做」只认这几个，0.5.1）
  const canWatch = (botId, folder) => {
    try { return readFolders(botDir(root, botId)).some((one) => one.path.toLowerCase() === resolve(String(folder ?? '')).toLowerCase()) } catch { return false }
  }
  const routines = createRoutines({
    dir: join(root, 'routines'),
    // bot 被删了（用户在资源管理器里删了文件夹）：它的例行到点跳过
    exists: (botId) => list().some((bot) => bot.id === botId),
    nameOf: (botId) => list().find((bot) => bot.id === botId)?.name || '',
    canWatch,
    run: async (routine, { runId, day, outputDir, files }) => {
      // 这个定时任务自己记的（比如新闻报过的）在哪：把完整路径写给模型，它就不会去列上一层被拒
      const reported = join(botDir(root, routine.botId), 'routines', routine.id, 'reported.md')
      const back = await runRoutine(routine, { runId, day, prompt: routinePrompt(routine, { day, outputDir, files, reported }), outputDir })
      // 这一期有被拒的步骤（后台跑的会话没有人能点「允许」）：记一行，哪条例行、哪一步
      for (const one of Array.isArray(back?.denied) ? back.denied : []) {
        log('routine-perm-denied', { routine: routine.id, tool: String(one?.tool ?? ''), target: String(one?.target ?? '') })
      }
      // 这一期写出来的（成品 + 照「始终允许」写回去的）交给盯文件夹那头，算伙伴自己的、不算用户新放的。
      // 放在这儿：到点跑、文件夹触发、侧栏「试一次」、update_routine 的 run_now 都走这里（12-16 x18 P1-1：
      // 原来只有文件夹触发那条路记，「试一次」写回去的回执一分钟后又把它自己触发了一期）
      if (routine.folder) {
        const made = [...(Array.isArray(back?.files) ? back.files : []), ...(Array.isArray(back?.wrote) ? back.wrote : [])]
        try { folderWatch?.own(routine.id, made) } catch (error) { log('folder-own-failed', { routine: routine.id, error: error?.message || '' }) }
      }
      titlePaper(root, routine, { day, outputDir }, log)
      return back
    },
    onEvent: (event) => {
      log('routine', { type: event.type, routine: event.routine?.id || '', bot: event.routine?.botId || '' })
      onRoutine(event)
    },
  })
  // 盯文件夹那头（下面才建好）：list_routines 那边要问它现在盯成什么样
  let folderWatch = null
  // 例行的四个工具挂到同一个本地服务上
  // list_routines：后面接上「来了新文件就做」那几条现在盯成什么样、最近一期做了哪几份
  // （伙伴问「怎么还没出摘要」时照这个说、别猜）
  async function callRoutineTool(botId, name, args) {
    const out = await routines.callRoutineTool(botId, name, args)
    if (name !== 'list_routines' || out?.isError) return out
    const extra = watchLines(routines.list(botId), {
      stateOf: (id) => folderWatch?.state(id) || '',
      lastRunOf: (id) => routines.lastRun(id),
      lastFireOf: (id) => folderWatch?.lastFire(id) || null,
    })
    return extra ? { ...out, text: `${out.text}\n${extra}` } : out
  }
  mailbox.addTools({ tools: routines.routineTools(), call: callRoutineTool })
  // 文件夹来了新文件就做（app/routines/folder-watch.mjs）：攒一分钟一起交，那一条在跑就接着攒，电脑忙就先压着。
  // 忙不忙照小岛那套（app/pet/busy.mjs：整机 CPU 连续 10 秒高于 85% 算忙，降到 70% 以下 10 秒算好了），只在有文件夹在盯时才采
  const busyWatch = watchBusy({
    sample: () => cpus(),
    send: () => {},
    active: () => Boolean(folderWatch?.watching().length),
    setTimer: (fn, ms) => { const timer = setInterval(fn, ms); timer.unref?.(); return timer },
  })
  // 只认新增（照 chokidar 的 ignoreInitial、n8n 的 Local File Trigger）：开始盯的时候文件夹里已有的不算新来的，
  // 关着程序时放进来的、起来以后也不补做（用户要在侧栏点「试一次」）。
  folderWatch = createFolderWatch({
    list: () => routines.list(),
    canWatch,
    // 这条盯成什么样变了（在等、压着、暂停…）：叫一声，外面照这个重画侧栏
    onState: onWatchState,
    // 伙伴自己写回这个文件夹的文件不算用户新放的（0.5.2）：跑完把这一期做出来的文件交给盯文件夹那头
    fire: async (routine, files) => {
      const row = await routines.runNow(routine.id, { files })
      // 做出来的成品 + 照「始终允许」写回去的（写回被盯的这个文件夹的就在这里头，12-15 x8b）
      try { folderWatch.own(routine.id, [...(row?.files || []), ...(row?.wrote || [])]) } catch (error) { log('folder-own-failed', { routine: routine.id, error: error?.message || '' }) }
      return row
    },
    running: (id) => routines.running(id),
    busy: () => busyWatch.busy,
    log,
  })
  let watchTimer = null

  // 伙伴能看的文件夹被删了：只在状态变的时候记一行（app/bots/folders.mjs）
  const checkBotFolders = () => {
    for (const bot of list()) {
      try { checkFolders(botDir(root, bot.id), { log, bot: bot.id }) } catch (error) { log('folder-check-failed', { error: error?.message || '' }) }
    }
  }

  // 内置浏览器：每个 bot 一个宿主（用到才起、闲了就收），东西放 <数据根>\browser\<botId>\（不在 bot 文件夹里）
  const browserDir = (botId) => join(root, 'browser', botId)
  const hosts = browser
    ? createHosts({
        command: browser.command,
        baseArgs: browser.baseArgs || [],
        profileDir: (botId) => join(browserDir(botId), 'profile'),
        downloadsDir: (botId) => join(browserDir(botId), 'downloads'),
      })
    : null
  hosts?.onEvent((event) => log('browser', { type: event.type, bot: event.botId, code: event.code ?? null }))
  // 每个 bot 的口令地址：起来时先建好（只开监听，不起宿主），这样每一轮能同步拿到；进程活着期间不变
  const endpoints = new Map()
  async function warm(botId) {
    if (!hosts || endpoints.has(botId)) return
    try { endpoints.set(botId, await hosts.endpointFor(botId)) } catch (error) { log('browser-endpoint-failed', { bot: botId, error: error?.message || '' }) }
  }
  // 这个 bot 这一轮的浏览器工具服务（ACP 的 mcpServers 一项）：闸没挂上、地址还没建好就不给
  function browserServer(botId) {
    if (!hosts || !guardReady()) return null
    const url = endpoints.get(botId)
    if (!url) { void warm(botId); return null }
    return {
      name: 'browser',
      command: browser.nodePath,
      args: [browser.cliPath, '--browser', 'chromium', '--output-dir', join(browserDir(botId), 'output'), '--image-responses', 'omit'],
      // 口令只在环境变量里，不进命令行（同一台机器上别的程序看得见命令行）
      env: [{ name: 'PLAYWRIGHT_MCP_CDP_ENDPOINT', value: url }],
      secret: url,
    }
  }

  // 同事名单：新建、改名时整份换掉；新 bot 的浏览器地址也先建好
  function refresh() {
    const bots = list()
    mailbox.setBots(bots.map((bot) => ({ id: bot.id, name: bot.name, description: bot.about || '' })))
    return Promise.all(bots.map((bot) => warm(bot.id)))
  }

  // 给 runTask 包一层：工作区是某个 bot 的（它的 files\，老样子是 bot 文件夹本身），
  // 就把本地服务（信箱、例行、下一步、要登录）和这个 bot 的浏览器带进这一轮的会话参数
  function wrapRunTask(runTask) {
    return (options = {}) => {
      const botId = botIdOfWork(root, options.workspace || '')
      if (!botId) return runTask(options)
      let servers = []
      try { servers = mailbox.mcpServersFor(botId) } catch (error) { log('mail-servers-failed', { error: error?.message || '' }) }
      const web = browserServer(botId)
      const secrets = Array.isArray(options.mcpSecrets) ? [...options.mcpSecrets] : []
      // 信箱的口令也算钥匙：dsh 报错可能把整张 mcpServers 回显进日志，写日志时按这里打码
      for (const one of servers) for (const header of one.headers || []) if (/^authorization$/i.test(header.name)) secrets.push(String(header.value).replace(/^Bearer\s+/i, ''))
      if (web) {
        const { secret, ...server } = web
        servers = [...servers, server]
        secrets.push(secret)
      }
      return runTask({ ...options, mcpServers: [...(Array.isArray(options.mcpServers) ? options.mcpServers : []), ...servers], mcpSecrets: [...secrets] })
    }
  }

  // 信箱起不来（端口、权限）也要起例行：例行不靠信箱，只是那几件例行的工具用不了
  async function start() {
    try {
      await refresh()
      await mailbox.listen()
    } finally {
      routines.start()
      folderWatch.sync()
      busyWatch.sync()
      checkBotFolders()
      watchTimer = setInterval(() => { folderWatch.sync(); busyWatch.sync(); checkBotFolders() }, WATCH_SYNC_MS)
      watchTimer.unref?.()
    }
  }

  async function stop() {
    clearInterval(watchTimer)
    busyWatch.stop()
    folderWatch.stop()
    routines.stop()
    await hosts?.stopAll()
    await mailbox.close()
  }

  return { start, stop, refresh, wrapRunTask, mailbox, routines, hosts, callRoutineTool, watchState: (id) => folderWatch?.state(id) || '' }
}
