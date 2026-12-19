// 任务窗这头的 bot 接线（0.5 起）：起信箱和例行（app/bots/host.mjs），
// 给 runTask 包上本地工具服务，信送进 runner 里对方 bot 的会话，例行到点在 bot 文件夹里开单独的一段跑。
// 从 ./shell.mjs 拆出来：那边只调 wireBots 一次。只给主进程用，不引 electron。

import { createBotHost, titlePaper } from '../bots/host.mjs'
import { createBotAsks } from './bot-asks.mjs'
import { createQuietGuard } from './quiet-reply.mjs'
import { HEARTBEAT_OK, folderOf, routineFull, routineLetter, routineTitle, routineWhen } from '../routines/routine.mjs'
import { failedLetter, notePrompt, routinesNoteFile } from '../routines/routines-note.mjs'
import { letterOf, listMaterials, oldNewsList, routineFiles } from '../bots/materials.mjs'
import { addFolder, createFolderAsks, folderRows, readFolderOuts, readFolders, removeFolder, syncFoldersNote } from '../bots/folders.mjs'
import { createFindTool } from '../files/find-tool.mjs'
import { createReadTool } from '../files/read-tool.mjs'
import { createSaveSkillTool } from '../abilities/save-skill.mjs'
import { NEWS_BOT_ID, moveNewsTopics } from '../news/migrate.mjs'
import { loadTopics } from '../news/topics.mjs'
import { botDir, botIdOfWork, botWorkDir, canRemoveBot, createBot, getBot, listBots, readCurrent, removeBot, updateBot, writeCurrent } from '../bots/index.mjs'
import { COLORS } from '../bots/templates.mjs'
import { t } from '../copy/copy.mjs'
import { existsSync, mkdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import { appPaths } from '../paths.mjs'
import { payloadLayout } from '../dsh/index.mjs'
import { browserGuardReady } from '../dsh/own-plugins.mjs'
import { keyQueue } from './queue.mjs'
import { backgroundAllows } from './grants.mjs'
import { noteWrote } from '../bots/made-outside.mjs'
import { count } from '../usage/counts.mjs'

// 定时任务做完送进对话时它正在干活：隔多久再送、最多送几回（5 秒一回，十分钟）
const ROUTINE_MAIL_WAIT_MS = 5000
const ROUTINE_MAIL_TRIES = 120

// 上次跑得怎样（侧栏那张卡上写）：状态、什么时候
function lastOf(run) {
  if (!run) return null
  return { status: String(run.status ?? ''), at: Number(run.startedAt) || 0 }
}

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
      // 「来了新文件就做」的那种，下面不写什么时候做（12-12 定：不写「『录音稿』来了新文件」那行），
      // 改写它现在盯成什么样（0.5.2：在盯 / 在等 / 压着 / 在做 / 暂停，app/routines/folder-watch.mjs 的 state）
      // last 是上次跑得怎样（侧栏那张卡上写「上次：今天 08:00 · 做好了」）
      const routines = host.routines.list(botId).map((one) => ({ id: one.id, title: routineTitle(one), full: routineFull(one), when: folderOf(one) ? '' : routineWhen(one), enabled: one.enabled, state: folderOf(one) ? host.watchState(one.id) : '', folderName: folderOf(one) ? basename(folderOf(one)) : '', last: lastOf(host.routines.lastRun(one.id)), running: host.routines.running(one.id) }))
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
    // 定时任务正在跑，用户点「停下」：停掉这一期（不算失败、不重试，下一次到点照常）
    stopRoutine: (botId, id) => {
      const one = host.routines.get(id)
      if (!one || one.botId !== String(botId ?? '')) return false
      return Boolean(host.routines.stop(String(id ?? '')))
    },
    // 定时任务不在跑，用户点「试一次」：马上按这条跑一期（手动跑的不吃掉当天正常到点的那次），只跑这个伙伴自己的
    runRoutineNow: (botId, id) => {
      const one = host.routines.get(id)
      if (!one || one.botId !== String(botId ?? '')) return false
      // 「来了新文件就做」那种、盯的文件夹不在了或者不给它看了：不跑。原来照跑，后台伙伴找不到文件夹，
      // 就自己用命令到处翻（上一层、桌面、文档、桌伴数据根，12-15 x8a P1）。侧栏那行写着「暂停：…」，钮也不给
      const watch = host.watchState?.(String(id ?? '')) || ''
      if (watch === 'missing' || watch === 'revoked') return false
      if (one.folder && !existsSync(one.folder)) return false
      try { void host.routines.runNow(String(id ?? '')) } catch { /* 跑不了就算了，下个到点照跑 */ }
      return true
    },
    // 侧栏齿轮里「删除这个伙伴」（12-09 u4 P1-4）：桌伴不能删。删了它的定时任务一起删、同事名单跟着换；
    // 文件夹不动（app/bots/index.mjs 的 removeBot 只放个记号），它做过的文件、对话记录都还在
    removable: (botId) => canRemoveBot(botId),
    remove: (botId) => {
      if (!canRemoveBot(botId)) return false
      // 它的定时任务先从例行里去掉（照例行的引擎删，引擎才知道不用再排它；removeBot 里也从 routines.json 里去掉）
      for (const one of host.routines.list(botId)) {
        try { host.routines.remove(one.id) } catch (error) { log('routine-remove-failed', { error: error?.message || '' }) }
      }
      if (!removeBot(root, botId)) return false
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
    // 盯文件夹那条的状态变了（来了新文件在等、电脑忙压着、文件夹没了暂停…）：侧栏定时任务卡上那行字跟着换，
    // 照侧栏现有的刷新办法重画一遍（数据每次画都现读，不开自己的定时器）
    onWatchState: () => runner()?.redraw?.(),
    // 信送进对方 bot 的会话：runner 那边开一轮、等回答
    deliver: (botId, text, extra) => {
      const one = runner()
      if (!one) return Promise.resolve({ text: '', error: t('bots.wire.notReady') })
      return one.deliverTo(botId, text, extra)
    },
    // 例行到点：在 bot 文件夹里开一段单独的会话（不接主对话的 sessionId），事件一概不进界面。
    // 跟用户的对话一样排这把钥匙的队（同一把钥匙同时只能跑几个请求），一起到点的不至于一窝蜂撞上限
    runRoutine: async (routine, { runId, day, prompt, outputDir }) => {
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
      // 这一期模型说的话：流式先吐半截，可能只是 HEARTBEAT_OK 的前缀（./quiet-reply.mjs）
      const guard = createQuietGuard()
      const presented = [] // 这一期模型交了稿的（present）：送进对话时挂成品卡
      const wrote = [] // 照「始终允许」写到外面的文件（完整路径）
      try {
        const handle = runTask({
          taskId: `routine-${runId}`,
          apiKey: picked.apiKey, env: picked.env, patchTexts: picked.patchTexts, model: picked.model, vendor: picked.vendor,
          mcpServers: picked.mcpServers, mcpSecrets: picked.mcpSecrets,
          workspace,
          prompt,
          files: [],
          // 后台跑的这一期：没有人能点「允许」，要审批的事直接拒（app/dsh/permission.mjs）；
          // 用户点过「始终允许」的同一类事照放、动桌伴替伙伴记着的照拦——跟前台同一套（./grants.mjs，12-15 x7d）
          background: true,
          allow: (perm) => {
            const { ok, outside } = backgroundAllows(perm, { workspace, root, botHome: botDir(root, routine.botId), routineId: routine.id, log })
            // 照放行写到外面的（比如写回被盯的收件夹）：记下来，盯文件夹那头不把它当用户新放的（12-15 x8b）
            if (ok && outside) wrote.push(outside)
            return ok
          },
          onEvent: (event) => {
            if (event?.type === 'reply' && event.text) guard.push(event.text)
            else if (event?.type === 'present') presented.push(...(Array.isArray(event.files) ? event.files : []))
            // 写到资料外面的（比如写回被盯的收件夹）：记一笔，资料列表照样列（app/bots/made-outside.mjs，12-16 ）
            else if (event?.type === 'wrote') noteWrote(botDir(root, routine.botId), workspace, event.path)
          },
        })
        // 这一期正在跑的句柄（按例行 id 存着）：用户点「停下」时靠它取消
        try { host.routines.setCancel(routine.id, () => handle.cancel()) } catch { /* 停不了就算了 */ }
        const end = await handle.done
        // 说的就是「没什么好说的」（含只吐了半截的）：记成 quiet，这一期不送信
        const text = guard.quiet() ? HEARTBEAT_OK : guard.last()
        // 这一期做出来的文件：先给文件起名字（这一期的那份新闻改名成「定时任务名 日期.md」），再收
        titlePaper(root, routine, { day, outputDir }, log)
        // 这一期做出来的文件（交了稿的在前，再加这一期那个文件夹里的）：记进往期，送进对话时挂成品卡（12-09 u4 P1-7）
        const files = routineFiles(workspace, outputDir, presented)
        // 这一期被拒的步骤（后台跑的会话没有人能点「允许」）：交给上层记进这一期的结果
        const denied = Array.isArray(end?.denied) ? end.denied : []
        return end?.status === 'done' ? { text, files, denied, wrote } : { text, files, denied, wrote, error: t('bots.wire.notDone', { status: end?.status || 'error' }) }
      } catch (error) {
        return { error: error?.message || String(error) }
      } finally {
        release?.()
      }
    },
    // 例行做完、有话说：送进 bot 那段对话（一封「例行」来信，bot 照常回一句，用户回来就看得到）。
    // 这一期做出了文件（12-09 u4 P1-7）：文件跟着信挂成成品卡（runner 的 deliverTo），信头后面告诉模型别再交、别念路径。
    // 送信那一轮带上 quiet：bot 回一句「没什么好说的」（HEARTBEAT_OK）就不画气泡、不进对话记录，信和成品卡照常在。
    // 它正在跟用户说话（busy）：隔一会儿再送，别把这一期丢了（原来直接丢）
    onRoutine: (event) => {
      // 例行的动静（开始跑、做完、失败、已停止、错过）都重画一遍侧栏：「正在做 / 停下」得跟着进出
      runner()?.redraw?.()
      // 这一期被拒的步骤：信末尾补一句，告诉用户有一步要他点允许（被拒的是哪一步在 tell 里）
      const tell = String(event.run?.tell || '')
      const text = String(event.run?.text || '')
      const quiet = text.trim() === HEARTBEAT_OK
      // 没做成的那一期也跟用户说一声（原来只送做成的，失败了在对话里一句都没有）
      if (event.type !== 'done' && event.type !== 'failed' && !tell) return
      if (!text && !tell) return
      if (quiet && !tell) return
      const files = Array.isArray(event.run.files) ? event.run.files : []
      const letter = event.type === 'failed' ? failedLetter(event) : routineLetter(event, files)
      const send = async (tries) => {
        const one = runner()
        const bot = bots.get(event.routine.botId)
        if (!one || !bot) return
        // 没有要伙伴去做的事（没有 tell）：模型回什么都不要（正文已作为气泡显示，12-18：提醒被回了两遍）
        const got = await one.deliverTo(bot.id, letter.text, { from: letter.from, said: letter.said, files, quiet: true, routine: routineTitle(event.routine), mute: !tell })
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
  // find_files（app/files/find-tool.mjs）：按内容找电脑里的文件，范围 = 设置里「找文件的范围」+ 这个伙伴的参考文件夹；
  // 撤销过的（收回名单）扣掉：范围盖着的也不给找
  const findTool = createFindTool({
    scopes: (botId) => {
      let own = []
      try { own = readFolders(botDir(root, botId)).map((one) => one.path) } catch { own = [] }
      let set = []
      try { set = findScopes() || [] } catch { set = [] }
      return [...new Set([...set, ...own])]
    },
    excluded: (botId) => {
      let out = []
      try { out = readFolderOuts(botDir(root, botId)).map((one) => one.path) } catch { out = [] }
      return out
    },
    log,
  })
  host.mailbox.addTools({ tools: findTool.tools(), call: (botId, name, args) => findTool.call(botId, name, args) })
  // read_document（app/files/read-tool.mjs）：Word、PPT、Excel、PDF 读成文字，按内容存在 data\parsed，读过的不再解析
  const readTool = createReadTool({
    cacheDir: join(appPaths(root).data, 'parsed'),
    python: process.platform === 'win32' ? join(layout.python, 'python.exe') : join(layout.python, 'bin', 'python3'),
    log,
    root,
  })
  host.mailbox.addTools({ tools: readTool.tools(), call: (botId, name, args) => readTool.call(botId, name, args) })
  // save_skill（app/abilities/save-skill.mjs）：伙伴把用户认可的做事做法存成一份技能，存到用户技能目录
  //（「能力」页里能看到、能关、能删；技能目录变了主进程会重写 dsh 的全局配置，下一轮就看得见）
  const saveSkillTool = createSaveSkillTool({ root, log })
  host.mailbox.addTools({ tools: saveSkillTool.tools(), call: (botId, name, args) => saveSkillTool.call(botId, name, args) })
  // 起来时对一遍 FOLDERS.md（老版本、手动删过的照 folders.json 重写）
  for (const bot of bots.list()) {
    try { syncFoldersNote(bot.dir) } catch (error) { log('folders-sync-failed', { error: error?.message || '' }) }
  }
  // 每一轮给这个伙伴带一份「现在的定时任务」：清单变了下一轮多说一句（app/routines/routines-note.mjs）
  const withRoutines = (fn) => (options = {}) => {
    const botId = botIdOfWork(root, options.workspace || '')
    if (!botId) return fn(options)
    const list = host.routines.list(botId)
    const prompt = notePrompt(options.prompt, { file: routinesNoteFile(root, botId), list, hint: t('deskHint') })
    return fn({ ...options, prompt })
  }
  return { botList: bots, botHost: { ...host, wrapRunTask: (fn) => host.wrapRunTask(withRoutines(fn)) } }
}
