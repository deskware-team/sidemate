// 任务窗这头的 bot 接线（0.5 起）：起信箱和例行（app/bots/host.mjs），
// 给 runTask 包上本地工具服务，信送进 runner 里对方 bot 的会话，例行到点在 bot 文件夹里开单独的一段跑。
// 从 ./shell.mjs 拆出来：那边只调 wireBots 一次。只给主进程用，不引 electron。

import { createBotHost } from '../bots/host.mjs'
import { createBotAsks } from './bot-asks.mjs'
import { HEARTBEAT_OK, folderOf, routineFull, routineTitle, routineWhen } from '../routines/routine.mjs'
import { letterOf, listMaterials, oldNewsList, routineFiles } from '../bots/materials.mjs'
import { addFolder, createFolderAsks, folderRows, readFolders, removeFolder, syncFoldersNote } from '../bots/folders.mjs'
import { createFindTool } from '../files/find-tool.mjs'
import { createReadTool } from '../files/read-tool.mjs'
import { NEWS_BOT_ID, moveNewsTopics } from '../news/migrate.mjs'
import { loadTopics } from '../news/topics.mjs'
import { botDir, botWorkDir, canRemoveBot, createBot, getBot, listBots, readCurrent, removeBot, updateBot, writeCurrent } from '../bots/index.mjs'
import { COLORS } from '../bots/templates.mjs'
import { t } from '../copy/copy.mjs'
import { mkdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import { appPaths } from '../paths.mjs'
import { payloadLayout } from '../dsh/index.mjs'
import { browserGuardReady } from '../dsh/own-plugins.mjs'
import { keyQueue } from './queue.mjs'
import { count } from '../usage/counts.mjs'

// 定时任务做完送进对话时它正在干活：隔多久再送、最多送几回（5 秒一回，十分钟）
const ROUTINE_MAIL_WAIT_MS = 5000
const ROUTINE_MAIL_TRIES = 120

// root：数据根；currentFile：现在看哪个 bot 存在哪（data\bots.json）；model(choice)：算这一轮的模型（跟任务窗同一套）；
// runTask：已经包好能力的那个；runner()：任务窗的对话表（建好以后才有）。
// chooseFolder(botId, { hint, why, name })：壳给的，弹系统的选文件夹框，回选的路径（关掉了回空串）
// findScopes()：设置里「找文件的范围」现在是哪几个文件夹（壳给，默认文档、桌面、下载）
// 返回 botList（给 runner 的 deps.bots）和 botHost（信箱、例行；给 runTask 包上本地服务）
export function wireBots({ root, currentFile, model, runTask, runner, log = () => {}, hostCommand = null, chooseFolder = null, findScopes = () => [] }) {
  // 内置浏览器：宿主怎么起（壳给的）+ Playwright MCP 用随包 node 跑随包的 cli（payload\dsh 里装着）
  const layout = payloadLayout()
  const browser = hostCommand
    ? { ...hostCommand, nodePath: layout.node, cliPath: join(layout.root, 'dsh', 'node_modules', '@playwright', 'mcp', 'cli.js') }
    : null
  const bots = {
    list: () => listBots(root),
    get: (id) => getBot(root, id),
    current: () => readCurrent(root, currentFile),
    setCurrent: (id) => writeCurrent(currentFile, id),
    // 新建了 bot：同事名单跟着换
    create: (fields) => { const bot = createBot(root, fields); host.refresh(); return bot },
    // 侧栏齿轮里改名字和颜色：只重写 IDENTITY.md 那几行；同事名单跟着换
    update: (id, patch) => { const bot = updateBot(root, id, patch); host.refresh(); return bot },
    palette: () => Object.values(COLORS),
    // 侧栏要的：这个伙伴的资料（它做的、你给它的；新闻伙伴还有「以前的新闻」）和定时任务（做什么、什么时候做、开没开）
    side: (botId) => {
      const { made, given } = listMaterials(botDir(root, botId))
      // 「来了新文件就做」的那种，下面不写什么时候做（12-12 定：不写「『录音稿』来了新文件」那行）
      const routines = host.routines.list(botId).map((one) => ({ id: one.id, title: routineTitle(one), full: routineFull(one), when: folderOf(one) ? '' : routineWhen(one), enabled: one.enabled }))
      // 以前的新闻（0.4 生成的）：只列在原地、能点开预览，不搬不拷。名字用 news.json 里记的主题名
      let old = []
      if (botId === NEWS_BOT_ID) {
        const names = new Map(loadTopics(appPaths(root).newsTopics).map((one) => [one.id, one.name || one.id]))
        old = oldNewsList(appPaths(root).news, (topicId) => names.get(topicId) || topicId)
      }
      // 用户给它选的文件夹（只读，app/bots/folders.mjs）：资料页顶上那一块
      const folders = folderRows(botDir(root, botId))
      return { made: made.map((one) => ({ ...one, letter: letterOf(one.name) })), given: given.map((one) => ({ ...one, letter: letterOf(one.name) })), old, routines, folders }
    },
    // 弹系统的选文件夹框，用户选好就记下（FOLDERS.md 跟着换）。回 { ok, path } / { ok: false, cancelled } / { ok: false, why }
    pickFolder: async (botId, { hint = '', why = '' } = {}) => {
      if (typeof chooseFolder !== 'function') return { ok: false, cancelled: true }
      const path = await chooseFolder(botId, { hint, why, name: bots.get(botId)?.name || '' })
      if (!path) return { ok: false, cancelled: true }
      const got = addFolder(botDir(root, botId), path, { root })
      log('folder-add', { bot: botId, ok: got.ok, why: got.why || '' })
      runner()?.redraw?.()
      return got.ok ? { ok: true, path: got.path } : { ok: false, why: got.why }
    },
    // 资料页文件夹右边的 ×：收回
    removeFolder: (botId, path) => { removeFolder(botDir(root, botId), path); log('folder-remove', { bot: botId }) },
    // 定时任务那一行的开关：只改这个伙伴自己的
    setRoutine: (botId, id, on) => {
      const one = host.routines.get(id)
      if (one && one.botId === botId) host.routines.update(id, { enabled: on })
    },
    // 定时任务那一行的 ×（12-08 起用户也能删，原来只有模型的 remove_routine 能删）：只删这个伙伴自己的
    removeRoutine: (botId, id) => {
      const one = host.routines.get(id)
      if (one && one.botId === botId) host.routines.remove(id)
    },
    // 侧栏齿轮里「删除这个伙伴」（12-09 u4 P1-4）：桌伴不能删。删了它的定时任务一起删、同事名单跟着换；
    // 文件夹不动（app/bots/index.mjs 的 removeBot 只放个记号），它做过的文件、对话记录都还在
    removable: (botId) => canRemoveBot(botId),
    remove: (botId) => {
      if (!removeBot(root, botId)) return false
      for (const one of host.routines.list(botId)) {
        try { host.routines.remove(one.id) } catch (error) { log('routine-remove-failed', { error: error?.message || '' }) }
      }
      host.refresh()
      return true
    },
  }
  const host = createBotHost({
    root,
    list: () => bots.list(),
    log,
    browser,
    guardReady: browserGuardReady,
    // 信箱的动静：bot 主动发了信，记到它这一轮上（回答下面挂「问了谁」）
    onMail: (event) => runner()?.noteMail?.(event),
    // 这个 bot 正在干活：信箱先不挑给它的信（等它这一轮做完 idle 再送）
    isBusy: (botId) => runner()?.botBusy?.(botId) === true,
    // 信送进对方 bot 的会话：runner 那边开一轮、等回答
    deliver: (botId, text, extra) => {
      const one = runner()
      if (!one) return Promise.resolve({ text: '', error: t('bots.wire.notReady') })
      return one.deliverTo(botId, text, extra)
    },
    // 例行到点：在 bot 文件夹里开一段单独的会话（不接主对话的 sessionId），事件一概不进界面。
    // 跟用户的对话一样排这把钥匙的队（同一把钥匙同时只能跑几个请求），一起到点的不至于一窝蜂撞上限
    runRoutine: async (routine, { runId, prompt, outputDir }) => {
      const picked = model(null)
      if (!picked?.ok) return { error: picked?.message || t('bots.wire.noModel') }
      let workspace = ''
      // 跟用户的对话一样在它的 files\ 里干：做出来的放进 files\scheduled\<id>\<日期>\
      try { workspace = botWorkDir(root, routine.botId); mkdirSync(workspace, { recursive: true }) } catch { return { error: t('bots.wire.noBot') } }
      let release = null
      if (picked.entry) {
        try { release = await keyQueue.acquire(picked.entry) } catch (error) { return { error: error?.message || String(error) } }
      }
      count('feature.routine')
      const replies = []
      const presented = [] // 这一期模型交了稿的（present）：送进对话时挂成品卡
      try {
        const handle = runTask({
          taskId: `routine-${runId}`,
          apiKey: picked.apiKey, env: picked.env, patchTexts: picked.patchTexts, model: picked.model, vendor: picked.vendor,
          mcpServers: picked.mcpServers, mcpSecrets: picked.mcpSecrets,
          workspace,
          prompt,
          files: [],
          onEvent: (event) => {
            if (event?.type === 'reply' && event.text) replies.push(event.text)
            else if (event?.type === 'present') presented.push(...(Array.isArray(event.files) ? event.files : []))
          },
        })
        const end = await handle.done
        const text = replies.length ? replies[replies.length - 1] : ''
        // 这一期做出来的文件（交了稿的在前，再加这一期那个文件夹里的）：记进往期，送进对话时挂成品卡（12-09 u4 P1-7）
        const files = routineFiles(workspace, outputDir, presented)
        return end?.status === 'done' ? { text, files } : { text, files, error: t('bots.wire.notDone', { status: end?.status || 'error' }) }
      } catch (error) {
        return { error: error?.message || String(error) }
      } finally {
        release?.()
      }
    },
    // 例行做完、有话说：送进 bot 那段对话（一封「例行」来信，bot 照常回一句，用户回来就看得到）。
    // 这一期做出了文件（12-09 u4 P1-7）：文件跟着信挂成成品卡（runner 的 deliverTo），信头后面告诉模型别再交、别念路径。
    // 它正在跟用户说话（busy）：隔一会儿再送，别把这一期丢了（原来直接丢）
    onRoutine: (event) => {
      if (event.type !== 'done' || !event.run?.text || event.run.text.trim() === HEARTBEAT_OK) return
      const files = Array.isArray(event.run.files) ? event.run.files : []
      const head = t('bots.wire.routineHead', { task: routineTitle(event.routine), day: event.run.day })
      const note = files.length ? `\n${t('bots.wire.routineFiles', { names: files.map((one) => basename(one)).join('、') })}` : ''
      const send = async (tries) => {
        const one = runner()
        const bot = bots.get(event.routine.botId)
        if (!one || !bot) return
        const got = await one.deliverTo(bot.id, `${head}${note}\n${event.run.text}`, { from: t('bots.wire.routineFrom'), said: event.run.text, files })
        if (got?.busy && tries < ROUTINE_MAIL_TRIES) setTimeout(() => void send(tries + 1).catch(() => {}), ROUTINE_MAIL_WAIT_MS).unref?.()
      }
      void send(0).catch((error) => log('routine-mail-failed', { error: error?.message || '' }))
    },
  })
  // 信箱跟对话的两处衔接：bot 一轮做完就把排着给它的信马上送；人开口了来回重新数
  bots.idle = (botId) => host.mailbox.kick?.(botId)
  bots.userSpoke = (botId) => host.mailbox.userSpoke?.(botId)
  // 0.4 升上来的第一次（0.5 第一次起来）：把老新闻主题搬成新闻 bot 的例行，只搬一次（app/news/migrate.mjs）
  moveNewsTopics({
    routines: host.routines,
    topicsFile: appPaths(root).newsTopics,
    movedFile: join(appPaths(root).data, 'news-moved.json'),
    log,
  })
  // 「要登录」卡、网页卡、提问卡（./bot-asks.mjs）：工具挂在信箱那个本地服务上，变了任务窗重画
  bots.asks = createBotAsks({ onChange: () => runner()?.redraw?.() })
  host.mailbox.addTools({ tools: bots.asks.tools(), call: (botId, name, args) => bots.asks.call(botId, name, args) })
  // ask_folder（app/bots/folders.mjs）：伙伴要看用户的某个文件夹，弹框给用户自己选；选好了、关掉了都悄悄告诉它，它接着做
  const folderAsks = createFolderAsks({
    pick: async (botId, args) => {
      const got = await bots.pickFolder(botId, args)
      const text = got.ok ? t('folders.picked', { path: got.path }) : got.cancelled ? t('folders.cancelled') : t('folders.refused', { why: t(got.why) })
      runner()?.folderBack?.(botId, text)
    },
  })
  host.mailbox.addTools({ tools: folderAsks.tools(), call: (botId, name, args) => folderAsks.call(botId, name, args) })
  // find_files（app/files/find-tool.mjs）：按内容找电脑里的文件，范围 = 设置里「找文件的范围」+ 这个伙伴的参考文件夹
  const findTool = createFindTool({
    scopes: (botId) => {
      let own = []
      try { own = readFolders(botDir(root, botId)).map((one) => one.path) } catch { own = [] }
      let set = []
      try { set = findScopes() || [] } catch { set = [] }
      return [...new Set([...set, ...own])]
    },
    log,
  })
  host.mailbox.addTools({ tools: findTool.tools(), call: (botId, name, args) => findTool.call(botId, name, args) })
  // read_document（app/files/read-tool.mjs）：Word、PPT、Excel、PDF 读成文字，按内容存在 data\parsed，读过的不再解析
  const readTool = createReadTool({
    cacheDir: join(appPaths(root).data, 'parsed'),
    python: process.platform === 'win32' ? join(layout.python, 'python.exe') : join(layout.python, 'bin', 'python3'),
    log,
  })
  host.mailbox.addTools({ tools: readTool.tools(), call: (botId, name, args) => readTool.call(botId, name, args) })
  // 起来时对一遍 FOLDERS.md（老版本、手动删过的照 folders.json 重写）
  for (const bot of bots.list()) {
    try { syncFoldersNote(bot.dir) } catch (error) { log('folders-sync-failed', { error: error?.message || '' }) }
  }
  return { botList: bots, botHost: host }
}
