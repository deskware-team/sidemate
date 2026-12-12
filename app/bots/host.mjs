// 0.5 的 bot 在主进程这边要的几样：信箱（bot 之间发信）、例行（到点做的事）、本地工具服务。
// 都挂在同一个本地服务上（app/mailbox 起的那个），bot 那段对话的每一轮把它带进会话参数（mcpServers）。
// 信送进对方 bot 的会话、例行到点在 bot 文件夹里开单独的一段，都交给外面给的函数：这里只做接线。
// 只给主进程用，不引 electron。

import { join, resolve } from 'node:path'
import { readFileSync, writeFileSync } from 'node:fs'
import { createMailbox } from '../mailbox/index.mjs'
import { createHosts } from '../browser/hosts.mjs'
import { createRoutines } from '../routines/engine.mjs'
import { routineName, routinePrompt } from '../routines/routine.mjs'
import { createFolderWatch } from '../routines/folder-watch.mjs'
import { watchBusy } from '../pet/busy.mjs'
import { cpus } from 'node:os'
import { withPaperTitle } from '../news/entry.mjs'
import { t } from '../copy/copy.mjs'
import { botDir, botIdOfWork, botWorkDir } from './index.mjs'
import { readFolders } from './folders.mjs'
import { copyMaterials } from '../workspace/index.mjs'

// 盯文件夹那头隔多久对一遍「该盯哪些」（例行加了删了、文件夹收回了）：只是读一下内存里的清单，不碰磁盘上的文件夹
const WATCH_SYNC_MS = 15_000

// 定时任务跑完：这一次的文件夹里有一期新闻（新闻.md），第一行缺了「# 主题名 日期 新闻」就补上（../news/entry.mjs）。
// 读不了、写不了就算了，只记一行日志
function titlePaper(root, routine, { day, outputDir }, log) {
  const file = join(botWorkDir(root, routine.botId), outputDir, t('report.file'))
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
// Playwright MCP 用哪个 node 跑哪个 cli；guardReady()：dsh 的浏览器工具闸挂上了没有，没挂上就不给浏览器工具
export function createBotHost({ root, list, deliver, runRoutine, onRoutine = () => {}, onMail = () => {}, isBusy = () => false, log = () => {}, browser = null, guardReady = () => false }) {
  const mailbox = createMailbox({
    dir: join(root, 'mail'),
    isBusy,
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
      const back = await runRoutine(routine, { runId, prompt: routinePrompt(routine, { day, outputDir, files }), outputDir })
      titlePaper(root, routine, { day, outputDir }, log)
      return back
    },
    onEvent: (event) => {
      log('routine', { type: event.type, routine: event.routine?.id || '', bot: event.routine?.botId || '' })
      onRoutine(event)
    },
  })
  // 例行的四个工具挂到同一个本地服务上
  mailbox.addTools({ tools: routines.routineTools(), call: (botId, name, args) => routines.callRoutineTool(botId, name, args) })
  // 文件夹来了新文件就做（app/routines/folder-watch.mjs）：攒一分钟一起交，那一条在跑就接着攒，电脑忙就先压着。
  // 忙不忙照小岛那套（app/pet/busy.mjs：整机 CPU 连续 10 秒高于 85% 算忙，降到 70% 以下 10 秒算好了），只在有文件夹在盯时才采
  let folderWatch = null
  const busyWatch = watchBusy({
    sample: () => cpus(),
    send: () => {},
    active: () => Boolean(folderWatch?.watching().length),
    setTimer: (fn, ms) => { const timer = setInterval(fn, ms); timer.unref?.(); return timer },
  })
  folderWatch = createFolderWatch({
    list: () => routines.list(),
    canWatch,
    fire: (routine, files) => routines.runNow(routine.id, { files }),
    running: (id) => routines.running(id),
    busy: () => busyWatch.busy,
    log,
  })
  let watchTimer = null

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
      watchTimer = setInterval(() => { folderWatch.sync(); busyWatch.sync() }, WATCH_SYNC_MS)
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

  return { start, stop, refresh, wrapRunTask, mailbox, routines, hosts }
}
