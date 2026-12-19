import { app, globalShortcut, Notification, powerMonitor, shell } from 'electron'
import { createHotkey, useHotkey } from './hotkey.mjs'
import { installEditMenu } from './edit-menu.mjs'
import { APP_ID } from './app-id.mjs'
import { dropStrayShortcuts, startMenuDir } from './stray-shortcuts.mjs'
import { appendFileSync, mkdirSync, readdirSync, rmSync, statSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runUninstallConfirm, wantsUninstallConfirm } from '../uninstall/shell.mjs'
import { runBrowserHost } from '../browser/host-main.mjs'
import { abilitiesForTask, abilityFiles } from '../abilities/launch.mjs'
import { begin } from '../byok/shell.mjs'
import { dailySync, openSettings } from '../settings/shell.mjs'
import { setUpdaterHooks, updater } from './update-wire.mjs'
import { canFetch } from './updater.mjs'
import { iconPath } from '../assets/icon.mjs'
import { t } from '../copy/copy.mjs'
import { createVault } from '../byok/vault.mjs'
import { applyLoginItem } from './login-item.mjs'
import { islandClick, modelConfigured } from './first-run.mjs'
import { startupPlan } from './startup.mjs'
import { noteWake, stallKind, WAKE_QUIET_MS } from './stall.mjs'
import { runTask, setAcpRouteProvider, setDaemonEnvProvider, startDaemon, startTempSweep, stopDaemon, writeGlobalConfig, restartDaemon, daemonState } from '../dsh/index.mjs'
import { startTask } from '../task/shell.mjs'
import { modelFiles } from '../models/files.mjs'
import { acpRoute, globalPatchTexts, searchConfig } from '../models/global.mjs'
import { resolveModel } from '../models/resolve.mjs'
import { setRestartHandlers } from '../models/restart-service.mjs'
import { openKeyring } from '../models/system-crypto.mjs'
import { startPet } from '../pet/shell.mjs'
import { createNewsGate } from '../pet/news.mjs'
import { appPaths, appRoot, dataPaths, ensureDataDir } from '../paths.mjs'
import { deviceIdentity, passHeaders } from '../models/sidepass-account.mjs'
import { internalNow } from './internal.mjs'
import { bindCounts, count } from '../usage/counts.mjs'
import { bindUsageStore } from '../usage/index.mjs'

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
// 某个 bot 的内置浏览器（桌伴自己带 --browser-host 再起一个进程，app/browser/host-main.mjs）：
// 它自己定 Electron 目录、自己拿单实例锁，不走下面正常启动的任何一步
const browserHostMode = process.argv.includes('--browser-host')
if (uninstallMode) {
  try { app.setPath('userData', join(tmpdir(), 'sidemate-uninstall')) } catch { /* 设不了就照默认走 */ }
} else if (!browserHostMode) {
  setupUserData()
}

let pet = null, task = null
// 开机启动那一次（命令行带 --login）：只出小岛，不开任务窗、不播出场、不自己弹首次运行
const plan = startupPlan({ argv: process.argv })

// 小岛出场（滑下来冒「你好，我是桌伴」），只放一次。0.5 起首次运行第三屏「快速使用」已经教过怎么用，
// 出场以后不再自己弹老的新手引导（12-17 起设置 · 关于里也不再有「再看一遍新手引导」，只留「再认识一次桌伴」）
function playIntro() {
  return Promise.resolve(pet?.playIntro?.())
}

// 小岛的开场只放一次：模型配好了但开场还没放过（小岛滑下来冒一行），放一次，不弹窗
function playIslandIntro(configured) {
  if (configured !== true) return
  try {
    const vault = createVault({ root: appRoot() })
    if (vault.introPlayed()) return
    vault.markIntro()
    void playIntro()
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
  // 收摊放在 'will-quit'：'before-quit' 问话框还开着的时候别收（用户可能点了「先不退」）
  app.on('will-quit', () => { clearInterval(timer); hist.disable() })
}

// 往 data\ 下的日志文件里记一条一行的流水，坏了不能误事。
function makeDataLog(file) {
  return (event, data = {}) => {
    ensureDataDir()
    try { appendFileSync(file, `${JSON.stringify({ t: Date.now(), event, ...data })}\n`) } catch { /* 日志坏了不能误事 */ }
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
      passHeaders: passHeaders({ device: deviceIdentity(dataPaths().device), version: app.getVersion(), internal: internalNow() }),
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
  app.on('will-quit', () => clearInterval(timer))
}

// 小岛的新闻红点：新闻 bot 的例行有东西送进对话、用户还没切过去看时亮。
// 照任务窗对话表那个「后台做完了没回来看」的状态（runner 的 botUnread）。
// 任务窗那边一有动静（对话状态变了）、窗开了收了都问一遍，这里不算时间、不定时器。
// 任务窗开着时不亮、开着时来的收起来也不补（app/pet/news.mjs 的 createNewsGate，12-10）
const newsGate = createNewsGate()
function syncNewsDot() {
  pet?.newsAlert?.(newsGate(task?.botUnread?.('news') === true, task?.isOpen?.() === true))
}

// 新闻红点点下去走这一下：打开任务窗、切到新闻 bot（右键菜单 12-11 起不再列「新闻」）
function openNewsBot() {
  task?.open()
  task?.showBot?.('news')
  syncNewsDot()
}

if (uninstallMode) runUninstallConfirm()
else if (browserHostMode) void runBrowserHost()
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
    // 收拾完再起常驻的 dsh 进程（任务和例行都归它）。
    // 0.4.0 那条下线了的线路的同意记录：线路已经没了，文件留着没用，删掉
    try { rmSync(appPaths().agreement, { force: true }) } catch { /* 删不掉下次再删 */ }
    // 「开始」菜单里冒用桌伴编号的 Electron.lnk（开发时留下的）：删掉，通知和任务栏才认桌伴自己的图标
    if (app.isPackaged && process.platform === 'win32') setTimeout(() => {
      const dropped = dropStrayShortcuts({ readLink: (f) => shell.readShortcutLink(f), fs: { readdirSync, unlinkSync }, dir: startMenuDir((name) => app.getPath(name)), appId: APP_ID, exe: process.execPath })
      if (dropped.length) makeDataLog(dataPaths().perfLog)('stray-shortcut', { dropped })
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
    // 0.5.2 起有新版就在后台下好（app/main/updater.mjs），下好了再弹「点这里安装」；服务器没给安装包的才照旧弹「有新版本」
    setUpdaterHooks({
      openAbout: () => openSettings('about'),
      log: (event, data) => { try { appendFileSync(join(dirname(dataPaths().sync), 'update.log'), `${JSON.stringify({ at: new Date().toISOString(), event, ...data })}\n`) } catch { /* 记不了不管 */ } },
    })
    let kept = ''
    try { kept = updater().init().kept || '' } catch { /* 收拾不了下次再说 */ }
    const syncTick = async (startup) => {
      try {
        // 留着一份下好的安装包：起来那次真问一遍服务器（不照 sync.json），核过了才出「安装更新」
        const v = await dailySync().run(startup && kept ? { force: true } : {})
        // 自动更新只认这一回刚从服务器拿回来的（v.fresh），不认 sync.json 里存的（12-17 x21 P0）
        if (v.fresh && v.auto) void updater().offer(v.latest)
        // 能自动下的就不另弹「有新版本」（下好了会弹「点这里安装」）；版本太旧、必须更新的照旧往下走，每次启动都提醒
        //（12-17 审计 #2：原来这里直接 return，「最低版本」那道保险对 0.5.2 用户失效）
        if (v.fresh && v.auto && v.newer && !v.must && canFetch(v.latest, app.getVersion())) return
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
      onPet: (event) => {
        pet?.ingest(event)
        // 对话状态有动静（谁后台做完了）：新闻红点跟着重算
        syncNewsDot()
      },
      // 有 bot 在后台做完了一轮（新消息）：新闻红点重算。「几个在跑」那一下比这个早，那时还没记上
      onUnread: syncNewsDot,
      // 任务窗到前台了：小岛那三种状态收回去，回待命；小岛的右键菜单开着就收；新闻红点开着窗不亮
      onOpen: () => { pet?.clearHeld?.(); pet?.closeMenu?.(); syncNewsDot() },
      anchor: () => pet?.anchor?.(),
      // 任务窗收起来了：小岛再说一遍层级；收着时来的新闻还没看，红点再亮
      onHidden: () => { pet?.refreshTop?.(); syncNewsDot() },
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
    // 小岛点了：没配过模型的新用户走首次运行（贴钥匙）；配过的照常开任务窗。
    // detail：小岛停在做完了 / 要你看一眼 / 没干成时带着那一轮的 taskId，任务窗打开就切到那条对话。
    // 全局快捷键（./hotkey.mjs）按下去也走这里，跟点小岛一模一样
    const toggleTask = (detail) => {
      const configured = modelConfigured(resolveModel({ files: modelFiles(), keyring: openKeyring() }))
      const route = islandClick({ configured, login: plan.login })
      if (route === 'first-run' && begin({ playIntro, afterIntro: () => task?.open() })) return 'opened'
      playIslandIntro(configured)
      return task.toggle(detail)
    }
    // 全局快捷键叫出 / 收起任务窗（0.5.1）：默认 Ctrl+Alt+Space，设置「显示」里能改、能关
    const hotkeyVault = createVault({ root: appRoot() })
    const hotkey = createHotkey({
      shortcut: globalShortcut,
      read: () => hotkeyVault.hotkey(),
      write: (value) => hotkeyVault.setHotkey(value),
      onPress: () => {
        pet?.log?.('hotkey-press', {})
        try { toggleTask() } catch (error) { console.error(error) }
      },
      log: (event, data) => pet?.log?.(event, data),
    })
    useHotkey(hotkey)
    app.on('will-quit', () => hotkey.stop())
    pet = startPet({
      // 任务窗出来以后，小岛再说一遍层级
      openTask: (detail) => {
        task.open(detail)
        pet?.refreshTop?.()
        // 小岛抢了层级，任务窗再抢回来：任务窗在小岛上面（点小岛还是能收回去）
        task.raiseAbove?.()
      },
      toggleTask,
      openSettings,
      // 新闻红点亮着时点小岛：打开任务窗、切到新闻 bot（右键菜单 12-11 起不再列「新闻」）
      openNews: () => openNewsBot(),
      // 任务窗开着、看得见：做完了、没干成这些不上小岛、不弹通知（app/pet/state.mjs）
      taskOpen: () => task?.isOpen?.() === true,
      isBusy: () => task?.busy?.() === true,
      // 小岛的「保持在最前」：任务窗跟着
      setTaskTop: (value) => task.setOnTop(value),
      // 小岛被叫回最前时：任务窗跟着到前面
      raiseTask: () => task.raise?.(),
      // 小岛改了大小、或者被拖走了：任务窗跟着重摆到小岛正下方（缝 0）
      relayoutTask: () => task.relayout?.(),
    })
    // 新闻 bot 的对话有后台做完了还没回来看的：开机红点也亮着
    syncNewsDot()
    // 小岛、任务窗都起好了再注册快捷键（被别的程序占了只记一行，设置「显示」里会说）
    hotkey.start()
    if (process.env.SIDEMATE_OPEN === 'settings') openSettings()
    // 开机启动的登记：打包了才真登记
    syncLoginItem()
    // 开机启动那次只出小岛：不开任务窗、不播出场、不自己弹首次运行
    if (plan.firstRun && !begin({ playIntro, afterIntro: () => task?.open() })) task.open()
  })
}

app.on('window-all-closed', () => {})

// 桌伴退出时把常驻的 dsh 进程收掉。
// 放在 'will-quit'：'before-quit' 问话框还开着的时候收了，正在干的活就停了（点了「先不退」也救不回来）。
app.on('will-quit', () => {
  stopDaemon()
  // 点过「安装更新」：这会儿起安装包（跟桌伴脱钩，装完自己打开新版）
  try { updater().onWillQuit() } catch { /* 起不了下次再点 */ }
})
