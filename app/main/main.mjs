import { app, Notification, powerMonitor, shell } from 'electron'
import { installEditMenu } from './edit-menu.mjs'
import { APP_ID } from './app-id.mjs'
import { dropStrayShortcuts } from './stray-shortcuts.mjs'
import { appendFileSync, mkdirSync, readdirSync, rmSync, statSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runUninstallConfirm, wantsUninstallConfirm } from '../uninstall/shell.mjs'
import { abilitiesForTask, abilityFiles, withAbilities } from '../abilities/launch.mjs'
import { begin } from '../byok/shell.mjs'
import { dailySync, newsNotify, openSettings } from '../settings/shell.mjs'
import { iconPath } from '../assets/icon.mjs'
import { t } from '../copy/copy.mjs'
import { createVault } from '../byok/vault.mjs'
import { applyLoginItem } from './login-item.mjs'
import { islandClick, modelConfigured } from './first-run.mjs'
import { startupPlan } from './startup.mjs'
import { noteWake, stallKind, WAKE_QUIET_MS } from './stall.mjs'
import { runTask, setAcpRouteProvider, setDaemonEnvProvider, startDaemon, startTempSweep, stopDaemon, writeGlobalConfig, restartDaemon, daemonState } from '../dsh/index.mjs'
import { setGenerator, setNamer, setOpener } from '../news/bridge.mjs'
import { createNewsRunner } from '../news/runner.mjs'
import { createScheduler } from '../news/schedule.mjs'
import { onStatusChange as onNewsStatus } from '../news/status.mjs'
import { issueDir, loadNewsPrefs, loadTopics } from '../news/topics.mjs'
import { needsName, newsFile, renameTopic } from '../settings/news.mjs'
import { createHistory } from '../task/history.mjs'
import { startTask } from '../task/shell.mjs'
import { modelFiles } from '../models/files.mjs'
import { loadCatalog } from '../models/catalog.mjs'
import { toolsRunTask } from '../abilities/deepseek-tools.mjs'
import { acpRoute, globalPatchTexts, searchConfig } from '../models/global.mjs'
import { resolveModel } from '../models/resolve.mjs'
import { setRestartHandlers } from '../models/restart-service.mjs'
import { openKeyring } from '../models/system-crypto.mjs'
import { startPet } from '../pet/shell.mjs'
import { createGuide } from '../guide/shell.mjs'
import { createNewsEntry } from '../pet/news.mjs'
import { appPaths, appRoot, dataPaths, ensureDataDir } from '../paths.mjs'
import { deviceIdentity, passHeaders } from '../models/sidepass-account.mjs'
import { bindCounts, count } from '../usage/counts.mjs'
import { bindUsageStore, noteUsage } from '../usage/index.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '..', '..')

// Electron 的 profile 目录：%LOCALAPPDATA%\sidemate\electron\。
// 目录不存在时问 Electron 要这个路径（app.getPath）本身就会把进程打崩，所以自己算、自己建，
// 建好再 setPath。必须早于单实例锁、早于任何 getPath('userData')。
// 已经有人指到别的地方去了就不覆盖：测试用 SIDEMATE_USER_DATA 指、命令行 --user-data-dir 指、
// 或者别的程序用 app.setPath 指过的，都照它去。
function setupUserData() {
  const dir = appPaths().electron
  // 测试指的地方：照它去
  const injected = String(process.env.SIDEMATE_USER_DATA ?? '').trim()
  if (injected) {
    try {
      app.setPath('userData', injected)
    } catch {
      // 设不了就算了
    }
    return injected
  }
  // 命令行指的地方：Chromium 自己会照它去，别抢
  try {
    if (app.commandLine?.hasSwitch?.('user-data-dir')) return app.commandLine.getSwitchValue('user-data-dir')
  } catch {
    // 问不出来就照默认走
  }
  // 目录建出来再指过去：Chromium 建 profile 时目录不在会直接崩
  try {
    mkdirSync(dir, { recursive: true })
  } catch {
    // 建不出来也不能耽误桌伴起来（下面 setPath 照样做，Electron 自己会再试）
  }
  try {
    app.setPath('userData', dir)
  } catch {
    // 设不了就照 Electron 自己的默认值走
  }
  return dir
}

// 卸载前那一问（卸载器带 --uninstall-confirm 起的）：只开那个小窗，Electron 目录放临时目录里，
// 不碰桌伴自己的目录（选了删数据的话，这个窗口一关卸载器就要删它）
const uninstallMode = wantsUninstallConfirm(process.argv)
if (uninstallMode) {
  try { app.setPath('userData', join(tmpdir(), 'sidemate-uninstall')) } catch { /* 设不了就照默认走 */ }
} else {
  setupUserData()
}

let pet = null, task = null, guide = null
// 开机启动那一次（命令行带 --login）：只出小岛，不开任务窗、不播出场、不自己弹首次运行
const plan = startupPlan({ argv: process.argv })
let news = null // 新闻后台：{ generate }
let newsEntry = null // 新闻入口：订阅菜单、未读、已读（app/pet/news.mjs）
let newsHistory = null // 新闻的对话记录：跟任务窗同一个目录，点开某份新闻要按工作区找那条

// 小岛出场放完，新用户接着走一遍新手引导（小岛带路四步，app/guide/）。出场只放一次，引导跟着只出一次
function introThenTour() {
  // 「你好，我是桌伴」冒 2 秒就收回小条，再出第 1 步（第 1 步说的是「平时收成这样一小条」，张着说不对）
  return Promise.resolve(pet?.playIntro?.()).then(() => {
    setTimeout(() => { pet?.endIntro?.(); guide?.start() }, 2000)
  })
}

// 小岛的开场只放一次：模型配好了但开场还没放过（小岛滑下来冒一行），放一次，不弹窗
function playIslandIntro(configured) {
  if (configured !== true) return
  try {
    const vault = createVault({ root: appRoot() })
    if (vault.introPlayed()) return
    vault.markIntro()
    void introThenTour()
  } catch {
    // 放不成也不耽误干活
  }
}

// 第二个桌伴被双击起来了：把已经在跑的那个叫到前面。还没准备好就什么都不做。
function focusRunning() {
  if (!app.isReady() || !task) return
  try { if (!begin()) task.open() } catch { /* 叫不回来就算了 */ }
}

// 开机启动的登记：打包了才真登记；跟现状一致就不写注册表
function syncLoginItem() {
  try {
    const vault = createVault({ root: appRoot() })
    return applyLoginItem(app, { pref: vault.openAtLogin(), execPath: process.execPath })
  } catch {
    // 登记不了不能耽误桌伴起来
    return null
  }
}

// 主进程卡顿观察：事件循环卡住超过 150ms 记一行到 data\perf.log。
// 每 5 秒看一次最大值，超过就记，然后 reset。开销很小，一直开着。
// 电脑睡眠、锁屏的时候停掉（睡着那段计时不停，醒来会量出一整段睡眠那么长的「卡顿」）；
// 醒来、解锁以后从头量，头 10 秒的不算。算不算、算哪种在 ./stall.mjs
function startStallWatch() {
  const hist = monitorEventLoopDelay({ resolution: 20 })
  hist.enable()
  let paused = false
  let quietUntil = 0
  const timer = setInterval(() => {
    const maxMs = hist.max / 1e6
    const p99Ms = hist.percentile(99) / 1e6
    hist.reset()
    const kind = stallKind(maxMs, { now: Date.now(), quietUntil, paused })
    if (!kind) return
    // 卡了 2 秒以上算「程序卡住」一次（只记次数；150ms 以上的照旧只进 perf.log）
    if (kind === 'hang') count('stable.hang')
    ensureDataDir()
    try {
      appendFileSync(dataPaths().perfLog, `${JSON.stringify({ t: Date.now(), event: 'main-stall', maxMs: Math.round(maxMs), p99Ms: Math.round(p99Ms) })}\n`)
    } catch { /* 日志写不进去也不能耽误事 */ }
  }, 5000)
  timer.unref?.()
  // 睡着、锁屏：不量，攒下的也丢掉
  const pause = () => { paused = true; hist.disable(); hist.reset() }
  // 醒来、解锁：从头量，头 10 秒的不算
  const wake = () => { hist.reset(); hist.enable(); paused = false; quietUntil = Date.now() + WAKE_QUIET_MS; noteWake() }
  for (const name of ['suspend', 'lock-screen']) powerMonitor.on(name, pause)
  for (const name of ['resume', 'unlock-screen']) powerMonitor.on(name, wake)
  app.on('before-quit', () => { clearInterval(timer); hist.disable() })
}

// 新闻后台的日志：一条一行流水，坏了不能误事。
function makeNewsLog(file) {
  return (event, data = {}) => {
    ensureDataDir()
    try { appendFileSync(file, `${JSON.stringify({ t: Date.now(), event, ...data })}\n`) } catch { /* 日志坏了不能误事 */ }
  }
}

// 新闻后台：runner 一份一份地生成，scheduler 到点喊它。
// 主题和整页设置在程序数据目录下的 news.json（跟设置页的「新闻」页同一个文件），
// 生成的文件在 news\<主题id>\<日期>\，上次跑的时间记在 data\news-run.json。
// 每分钟轮一次，电脑睡醒马上再轮一次。
function startNews() {
  const log = makeNewsLog(dataPaths().newsLog)
  const paths = appPaths()
  const root = paths.news
  const topicsFile = newsFile(appRoot())
  const keyring = () => openKeyring()
  // 有没有 DeepSeek 的钥匙：联网搜索靠它
  const deepSeekKey = () => {
    try { return Boolean(keyring().read('deepseek')) } catch { return false }
  }
  const runner = createNewsRunner({
    // 生成的文件都在新闻目录（news\<主题id>\<日期>），不往别处写；
    // 接着问产出的文件交到 news\<主题id>\
    root,
    outputRoot: appRoot(),
    topicsFile,
    // 识别扫描件、读打不开的网页这两个工具：跟任务窗同一个包法（app/abilities/deepseek-tools.mjs），
    // 走哪条线跟着模型页的默认模型，工作区用这一轮（新闻那期）自己的
    runTask: toolsRunTask(runTask, {
      catalog: () => loadCatalog(modelFiles().catalog),
      keyring,
      passHeaders: () => passHeaders({ device: deviceIdentity(dataPaths().device), version: app.getVersion() }),
      log,
    }),
    // 跟任务窗同一套：先算清用哪个模型（resolveModel），再并上能力（技能开关、外部工具服务）。
    // choice 是要用的条目：新闻这一轮用默认模型（传 null，跟任务窗没选模型时一样）。
    model: (choice) => {
      const ring = keyring()
      const picked = resolveModel({ choice: choice ?? null, files: modelFiles(), keyring: ring })
      return withAbilities(picked, abilitiesForTask({
        files: abilityFiles({ repo, deskRoot: appRoot() }),
        keyring: ring,
        log,
        // 联网搜索要真有 DeepSeek 的钥匙才挂
        hasSearchKey: deepSeekKey(),
      }))
    },
    // 对话记录跟任务窗记在同一个地方（各在任务/新闻自己的文件夹里），「全部对话」里能一起看到
    history: createHistory({ tasksDir: paths.tasks, newsDir: paths.news }),
    // 跑完了记下出了几条（跟排期的上次跑的时间在同一个文件）：设置页状态行写「· N 条」
    runsFile: () => dataPaths().newsRun,
    // 新闻这一轮的用量：跟任务窗记在同一个地方
    noteUsage,
    log,
    // 跑完了：记一条日志；成功了小岛那边亮红点（生成那边给的对话编号也记下，点开不用再找）
    onDone: (result) => {
      log('done', {
        topicId: result?.topicId ?? '',
        ok: result?.ok === true,
        items: result?.items ?? 0,
        message: result?.message ?? '',
        historyId: result?.historyId ?? '',
      })
      // 新闻生成了几次、成了几次（只记次数）
      count('feature.news')
      if (result?.ok === true) count('feature.newsOk')
      if (result?.ok !== true) return
      newsEntry?.onGenerated({ topicId: result.topicId, date: result.date, historyId: result.historyId })
      syncNewsAlert()
    },
  })
  const scheduler = createScheduler({
    file: dataPaths().newsRun,
    // 错过的那些天记在新闻目录里（主题那一层）
    root: paths.news,
    // 每轮都重读主题文件：改了主题、改了时间点，下一分钟就跟着变
    topics: () => loadTopics(topicsFile),
    run: async (topicId) => {
      const result = await runner.generate(topicId, { reason: 'schedule' })
      if (result && result.ok === false) throw new Error(result.message || 'news failed')
    },
  })
  const tick = () => {
    scheduler.tick()
      .then((state) => { if (state !== 'idle') log('tick', { state }) })
      .catch((error) => log('tick-failed', { error: error?.message || '' }))
  }
  tick()
  const timer = setInterval(tick, 60_000)
  // 电脑睡醒了马上轮一次，别等下一个整分钟
  powerMonitor.on('resume', tick)
  app.on('before-quit', () => clearInterval(timer))
  return runner
}

// 给一个新闻主题起名字：问模型（news.askName），回来时那句话还是问的那句才换上，换上了设置页重画。
// 同一个主题正在问就不再问第二次；问完发现那句话又变了，再按新那句问一次
const naming = new Set()
async function nameNewsTopic(id) {
  if (!news || !id || naming.has(id)) return
  const file = newsFile(appRoot())
  const topic = loadTopics(file).find((one) => one.id === id)
  if (!topic || !needsName(topic)) return
  naming.add(id)
  try {
    const name = await news.askName(topic.want)
    if (name && renameTopic(file, id, name, topic.want).ok) newsNotify({})
  } catch { /* 起不了名字就留着本地规则那个 */ } finally {
    naming.delete(id)
  }
  const after = loadTopics(file).find((one) => one.id === id)
  if (after && needsName(after) && after.want !== topic.want) void nameNewsTopic(id)
}

// 新闻的对话记录：跟任务窗同一套（扫任务文件夹和新闻的每一期），按内部日期目录找那一条
function newsHistoryList(folder) {
  newsHistory ??= createHistory({ tasksDir: appPaths().tasks, newsDir: appPaths().news })
  try {
    return newsHistory.list({ kind: 'news', folder })
  } catch {
    return []
  }
}

// 设置那边改了（模型清单、能力开关、同意状态）：整份重写 dsh 的全局配置。
// dsh 的热加载盯着 <dsh 家>\cordis.patch.yml：正在说的那句用老配置，下一句用新的，不用重启进程。
// 这份文件只有这里写：任务各写各的会互相覆盖。
function refreshGlobalConfig() {
  try {
    const ring = openKeyring()
    const abilities = abilitiesForTask({
      files: abilityFiles({ repo, deskRoot: appRoot() }),
      keyring: ring,
      log: () => {},
    })
    const texts = globalPatchTexts({
      files: modelFiles(),
      keyring: ring,
      abilityTexts: abilities?.patchTexts,
      search: searchConfig(),
      passHeaders: passHeaders({ device: deviceIdentity(dataPaths().device), version: app.getVersion() }),
    })
    return writeGlobalConfig(texts)
  } catch {
    // 写不动就照旧：dsh 起来时照老配置起
  }
}

// 设置改了就把全局配置重写一遍：看那几个文件的时间戳，变了就重写（整份换掉）。
function watchGlobalConfig() {
  const files = modelFiles()
  // 用户技能文件夹也看：AI 装的技能（app/abilities/install.mjs）不写 ability.json，加删一个技能时文件夹的时间戳会变
  const paths = [files.catalog, files.ability, files.mcp, appPaths().skills]
  const stamp = (path) => {
    try {
      const info = statSync(path)
      return `${info.mtimeMs}:${info.size}`
    } catch {
      return ''
    }
  }
  let last = paths.map(stamp).join('|')
  const timer = setInterval(() => {
    const now = paths.map(stamp).join('|')
    if (now === last) return
    last = now
    refreshGlobalConfig()
  }, 2000)
  if (typeof timer.unref === 'function') timer.unref()
  app.on('before-quit', () => clearInterval(timer))
}

// 小岛的红点要不要亮：有没看的新闻，且整页设置里「好了说一声」没关
function syncNewsAlert() {
  if (!newsEntry || !pet) return
  const on = newsEntry.hasUnread() && loadNewsPrefs(newsFile(appRoot())).notify !== false
  pet.newsAlert(on)
}

// 打开一份新闻的对话：任务窗先垂下来，再切到那条对话。
// 切成了才算看过（已读记到 新闻-已读.json，红点跟着算）；干活中也能开，正在跑的那条留在后台接着跑。
// 对话记录找不到就退一步打开内部那个日期文件夹，别让用户点了个空。
function openNewsIssue(issue) {
  if (!issue || !newsEntry) return
  const dir = issueDir(appPaths().news, { id: issue.topicId }, issue.date)
  task?.open()
  const id = issue.historyId || newsHistoryList(dir)[0]?.id || ''
  let seen = false
  if (id) seen = task?.openHistory?.(id)?.ok === true
  else { void shell.openPath(dir); seen = true }
  if (seen) newsEntry.markRead(issue.topicId, issue.date)
  syncNewsAlert()
}

if (uninstallMode) runUninstallConfirm()
else if (!app.requestSingleInstanceLock()) app.quit()
else {
  // 全局右键编辑菜单：输入框、选中的字、链接都能弹中文菜单
  installEditMenu()
  app.on('second-instance', (_event, argv) => {
    // 开机启动又起了一个：已经在跑的那个什么都不用做
    if (Array.isArray(argv) && argv.includes('--login')) return
    focusRunning()
  })
  app.whenReady().then(() => {
    // 每天的次数（任务结果、功能用量、稳定性、首次运行）记在 data\counts.json，分享统计数据时跟用量一起发
    bindCounts(dataPaths().counts)
    // 用量记录（token、每一轮的结果）也在这里绑：不能等设置窗第一次打开才绑，不然开机自启后没开过设置的那些任务一轮都记不上
    bindUsageStore(dataPaths().dir)
    // 事件循环卡顿观察：一直开着
    startStallWatch()
    // dsh 每轮干完留下的临时目录：起来时收拾一次。
    // 收拾完再起常驻的 dsh 进程（一个进程跑所有任务和新闻）。
    // 0.4.0 那条下线了的线路的同意记录：线路已经没了，文件留着没用，删掉
    try { rmSync(appPaths().agreement, { force: true }) } catch { /* 删不掉下次再删 */ }
    // 「开始」菜单里冒用桌伴编号的 Electron.lnk（开发时留下的）：删掉，通知和任务栏才认桌伴自己的图标
    if (app.isPackaged && process.platform === 'win32') setTimeout(() => {
      const dropped = dropStrayShortcuts({ readLink: (f) => shell.readShortcutLink(f), fs: { readdirSync, unlinkSync }, dir: join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs'), appId: APP_ID, exe: process.execPath })
      if (dropped.length) makeNewsLog(dataPaths().perfLog)('stray-shortcut', { dropped })
    }, 5_000).unref?.()
    // 全局配置（模型路线、联网、技能开关）先写好：dsh 起来时照这份配置起。
    refreshGlobalConfig()
    watchGlobalConfig()
    // acp 那一行的模型：已配好的模型里第一个能看图的；没有就默认模型。
    // 这一条连接能不能收图片是连接级的，所以常驻进程起的时候就得定好。
    setAcpRouteProvider(() => acpRoute({ files: modelFiles(), keyring: openKeyring() }))
    void startTempSweep().then(() => { void startDaemon() })
    // 每天同步一次（检查更新和统计数据一次发，不分散；app/main/daily-sync.mjs）：
    // 起来一分钟后一次，之后每小时看一眼、离上次满 20 小时才真发。「自动检查更新」「分享统计数据」都关着就不连服务器。
    // 有新版本弹一次系统通知（同一版只弹一次；低于最低版本的每次启动都弹），点了打开「设置 · 关于」
    const syncTick = async (startup) => {
      try {
        const v = await dailySync().run()
        if (!dailySync().shouldNotify(v, { startup }) || !Notification.isSupported()) return
        const note = new Notification({ title: t('sidemate'), body: t(v.must ? 'aboutPage.updateMustNotice' : 'aboutPage.updateNotice', { version: v.latest.version }), icon: iconPath })
        note.on('click', () => openSettings('about'))
        note.show()
      } catch { /* 下一个钟头再说 */ }
    }
    setTimeout(() => void syncTick(true), 60_000).unref?.()
    setInterval(() => void syncTick(false), 3600_000).unref?.()
    // 各家线路的模型钥匙交给常驻进程：一个进程上跑好几个会话，几条线路的钥匙都得在。
    // 外部工具服务（mcp- 开头的那些）不进环境变量：它们的钥匙随建会话的参数走。
    setDaemonEnvProvider(() => {
      const out = {}
      try {
        const ring = openKeyring()
        const deepseek = ring.read('deepseek')
        if (deepseek) out.DEEPSEEK_API_KEY = deepseek
        Object.assign(out, ring.env(ring.list().filter((id) => !String(id).startsWith('mcp-'))))
      } catch {
        // 读不出来就当没有钥匙：这一轮按没配密钥算
      }
      return out
    })
    task = startTask({
      onPet: (event) => pet?.ingest(event),
      // 任务窗到前台了：小岛那三种状态收回去，回待命
      onOpen: () => pet?.clearHeld?.(),
      anchor: () => pet?.anchor?.(),
      // 任务窗收起来了：小岛再说一遍层级
      onHidden: () => pet?.refreshTop?.(),
    })
    // 设置那边改了模型/钥匙：要不要重起 dsh、要不要先问用户一句，由那边算
    // （规则在 app/models/restart.mjs，这里只把桌伴这头的动作接进去）
    setRestartHandlers({
      busy: () => task?.busy?.() === true,
      inUse: () => task?.inUse?.() ?? [],
      interrupt: (choices) => task?.interrupt?.(choices) ?? 0,
      restart: () => restartDaemon(),
      // 设置那边每次存完都会重写全局配置：顺手让任务窗的模型小签跟上
      refresh: () => {
        const out = refreshGlobalConfig()
        task?.modelsChanged?.()
        return out
      },
      daemonState: () => daemonState(),
      modelsChanged: () => task?.modelsChanged?.(),
    })
    newsEntry = createNewsEntry({ root: () => appRoot(), low: () => appPaths().news, topicsFile: () => newsFile(appRoot()) })
    pet = startPet({
      // 任务窗出来以后，小岛再说一遍层级
      openTask: (detail) => {
        if (detail?.paths?.length || detail?.images?.length) guide?.saw('drop') // 新手引导：拖了文件就算这一步做了
        task.open(detail)
        pet?.refreshTop?.()
        // 小岛抢了层级，任务窗再抢回来：任务窗在小岛上面（点小岛还是能收回去）
        task.raiseAbove?.()
      },
      // 小岛点了：没配过模型的新用户走首次运行（贴钥匙）；配过的照常开任务窗。
      // detail：小岛停在做完了 / 要你看一眼 / 没干成时带着那一轮的 taskId，任务窗打开就切到那条对话
      toggleTask: (detail) => {
        const configured = modelConfigured(resolveModel({ files: modelFiles(), keyring: openKeyring() }))
        const route = islandClick({ configured, login: plan.login })
        if (route === 'first-run' && begin({ playIntro: introThenTour })) return 'opened'
        playIslandIntro(configured)
        guide?.saw('click') // 新手引导：点了小岛就算这一步做了
        return task.toggle(detail)
      },
      openSettings,
      // 新闻入口：菜单数据在这边现算；红点亮不亮看用户手头忙不忙；点一下开最新那份
      news: newsEntry,
      isBusy: () => task?.busy?.() === true,
      openNews: (pick) => {
        // 菜单点的是某一天（topicId + date），红点点的开最新那份；都换成整份信息再去开
        const issue = pick?.topicId
          ? newsEntry.issueOf(pick.topicId, String(pick.date ?? '')) ?? pick
          : pick ?? newsEntry.latest()
        openNewsIssue(issue)
      },
      // 右键新闻订阅里「更多…」：任务窗开「全部对话」整页，筛到新闻订阅、只看这个主题
      openNewsHistory: (topicId) => task?.showHistory?.({ kind: 'news', topic: String(topicId ?? '') }),
      // 小岛的「保持在最前」：任务窗跟着
      setTaskTop: (value) => task.setOnTop(value),
      // 小岛被叫回最前时：任务窗跟着到前面
      raiseTask: () => task.raise?.(),
      // 小岛改了大小、或者被拖走了：任务窗跟着重摆到小岛正下方（缝 0）
      relayoutTask: () => task.relayout?.(),
    })
    guide = createGuide({ anchor: () => pet?.anchor?.(), trayBounds: () => pet?.trayBounds?.(), taskBounds: () => task?.bounds?.(), tucked: () => pet?.tucked?.() === true, log: (event, data) => pet?.log?.(event, data) }) // 引导走到哪、怎么收的记进 pet.log
    news = startNews()
    // 设置页「现在生成」走这个口子：后台起来了，把生成的办法交给桥
    setGenerator((id) => news.generate(id, { reason: 'now' }))
    // 设置页「看看」：跟右键菜单点开某一天走同一条路
    setOpener((id, date) => openNewsIssue(newsEntry?.issueOf(id, date)))
    // 起名字：那句话变了（或者老数据的名字不是照那句话起的），后台问模型要一个，回来存盘、设置页重画
    setNamer((id) => nameNewsTopic(id))
    // 点了「立即生成」的那一份在跑：小岛做出干活的样子；跑完了回去（定时生成安安静静跑）
    onNewsStatus(({ running }) => pet?.newsWorking?.(running && running.reason === 'now' ? running.name : ''))
    // 起来一会儿以后，把名字不是照那句话起的那几项补起名字（0.4 测试版升上来的旧名字就在这里换掉）
    setTimeout(() => {
      for (const topic of loadTopics(newsFile(appRoot()))) if (needsName(topic)) nameNewsTopic(topic.id)
    }, 30_000).unref?.()
    // 之前生成好还没看的：开机红点也亮着，再眨两下让人看见
    syncNewsAlert()
    if (process.env.SIDEMATE_OPEN === 'settings') openSettings()
    // 开机启动的登记：打包了才真登记
    syncLoginItem()
    // 开机启动那次只出小岛：不开任务窗、不播出场、不自己弹首次运行
    if (plan.firstRun && !begin({ playIntro: introThenTour })) task.open()
  })
}

app.on('window-all-closed', () => {})

// 桌伴退出时把常驻的 dsh 进程收掉
app.on('before-quit', () => {
  stopDaemon()
})
