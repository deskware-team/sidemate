// 设置窗：720×560、左边目录、右边内容区。左边目录是「模型」「能力」「用量」「显示」「关于」。
// 窗口写法跟 app/byok/shell.mjs 一致：preload、contextIsolation、sandbox，只开一个，已开就 show + focus。
import { app, BrowserWindow, clipboard, ipcMain, Menu, dialog, safeStorage, screen, shell } from 'electron'
import { t } from '../copy/copy.mjs'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { release } from 'node:os'
import { dirname, join } from 'node:path'
import { registerFeedbackIpc } from './feedback-ipc.mjs'
import { fileURLToPath } from 'node:url'
import { bindUsageStore, createUsageStore, usageView } from '../usage/index.mjs'
import { createCounts } from '../usage/counts.mjs'
import { loadCatalog, markTested, removeEntry, removeModel as removeModelFrom, saveCatalog, stripSecrets } from '../models/catalog.mjs'
import { setDefault } from '../models/catalog.mjs'
import { createKeyring, keyBroken, maskKey } from '../models/keys.mjs'
import { GUIDES, isGuideUrl } from '../models/guides.mjs'
import { keyLooksWrong, probeDeepseek, probeEndpoint } from '../models/probe.mjs'
import { createVault } from '../byok/vault.mjs'
import { busy as tasksBusy, daemonState, interrupt as interruptTasks, planChange, refreshConfig, restart as restartDaemon, waitHotReload } from '../models/restart-service.mjs'
import { planLogout } from '../models/restart.mjs'
import { SIDEPASS_ENTRY_ID, isSidepass, normalizeCode, passUntil, searchRoute } from '../models/sidepass.mjs'
import { toolsRoute } from '../abilities/deepseek-tools.mjs'
import { checkCode, logoutSidepass, saveSidepass, withSidepass, withoutSidepass } from '../models/sidepass-login.mjs'
import { deviceIdentity, fetchConfig, fetchQuota, forgetQuota, passHeaders, wechatStart } from '../models/sidepass-account.mjs'
import { internalNow } from '../main/internal.mjs'
import { wechatWaiter } from '../models/wechat-wait.mjs'
import { addFindScope, defaultScopes, loadFindScopes, removeFindScope, resetFindScopes, scopeRows } from '../files/scopes.mjs'
import { DEFAULT_HOTKEY, hotkeyOf, hotkeyProblem, hotkeyService } from '../main/hotkey.mjs'
import { createDailySync } from '../main/daily-sync.mjs'
import { onUpdaterChange, updater } from '../main/update-wire.mjs'
import { trackMenu } from '../main/menu-state.mjs'

// 桌伴通行证须知的版本（跟首次运行那边 app/byok/shell.mjs 一致；改了须知要一起加版本，用户得重新同意）
const SIDEPASS_TERMS_VERSION = '1.1' // 12-10 删了「也不会收取任何费用」：同意过 1.0 的下次登录时再同意一次
import { refreshKeyQueue } from '../task/queue.mjs'
import { loginItemOpen, readLoginItem, setLoginItem } from '../main/login-item.mjs'
import { appPaths, appRoot, dataPaths, ensureDataDir } from '../paths.mjs'
import { listBots } from '../bots/index.mjs'

// 这台电脑上有几个 bot（0.5 起跟统计一起报，只有个数）；读不出来就不报
const botCount = () => { try { return listBots(appRoot()).length } catch { return undefined } }
import { modelFiles } from '../models/files.mjs'
import { openKeyring } from '../models/system-crypto.mjs'
import { iconPath } from '../assets/icon.mjs'
import { DOCS, MAIL, SITE_URL, SOURCE_URL, docPath, isSourceUrl } from './about.mjs'
import { CODE_ERRORS, catalogWithoutKey, chooseDefault, codeMessage, defaultAfterModel, deleteAskOf, modelRows, removeCustom, removeKey, removeModel, rowsWarning, saveDeepseekKey, setConcurrency, usableOf } from './models.mjs'
import { dialogPayload, probeInput, saveForm } from './custom.mjs'
import {
  abilitiesPaths,
  abilitiesView as buildAbilitiesView,
  abilityCounts,
  allowedRepoUrl,
  importUserSkill,
  mcpDialogPayload,
  probeForm,
  removeMcpEntry,
  removeUserSkill,
  saveMcpForm,
  saveTool,
  setMcpEnabled,
  setSkillEnabled,
} from './abilities.mjs'
import { loadMcp, mcpDisplayNames } from '../abilities/mcp.mjs'
import { parsePasted } from '../abilities/mcp-paste.mjs'
import { permissionAct, permissionsView, loadExecMode, saveExecMode } from './permissions.mjs'
import { applyZoomWindow, currentDisplay, onDisplay, setIslandScale, setFontScale } from '../main/display.mjs'
import { zoomWindowSize } from '../main/zoom.mjs'
import { stack } from '../main/stack.mjs'
import { taskbarIcon } from '../main/app-id.mjs'

const dir = dirname(fileURLToPath(import.meta.url))
let win = null
let bound = false
let usageStore = null
let keyring = null
// 内容区基准尺寸（CSS 像素）：字号档位放大的是它，超过工作区就贴工作区
const BASE_SIZE = { width: 720, height: 592 }

// 每天同步一次（检查更新 + 统计，app/main/daily-sync.mjs）：主进程起的定时和「关于」页用同一个
let syncer = null
// 问额度两次至少隔多久（传输策略，每天同步时服务器带回来的；默认 1 分钟）
const quotaGap = () => { try { return dailySync().policy().quotaMinutes * 60_000 } catch { return 60_000 } }
export function dailySync() {
  if (!syncer) {
    const vault = () => createVault({ root: appRoot() })
    syncer = createDailySync({
      file: dataPaths().sync, version: app.getVersion(),
      checkUpdates: () => vault().checkUpdates(), shareStats: () => vault().shareStats(), shareSince: () => vault().shareSince(),
      records: () => createUsageStore({ file: dataPaths().usage }).read(), device: () => deviceIdentity(dataPaths().device),
      // 分享统计数据里带上装了几个技能、配了几个外部工具服务，0.5 起还有几个 bot（都只有个数，不带名字）
      abilities: () => ({ ...abilityCounts(buildAbilitiesView(abilitiesPaths())), bots: botCount() }),
      // 每天的次数和首次运行、Windows 版本号（比如 10.0.26200）和 x64 / arm64
      counts: createCounts({ file: dataPaths().counts }),
      os: () => ({ release: release().slice(0, 32), arch: process.arch }),
      // 内部机器（团队自己的开发/测试机）：报统计时带上标记，服务器那边分开算
      internal: () => internalNow(),
    })
  }
  return syncer
}

// 设置窗的日志：界面上报错只说是哪一类（文件过大、配置错误……），哪个文件、哪条规矩没过记在这里。
// 跟 task.log 放在一起（程序数据目录 data\ 下的 settings.log），不写密钥。
function log(event, data = {}) {
  ensureDataDir()
  try { appendFileSync(dataPaths().settingsLog, `${JSON.stringify({ t: Date.now(), event, ...data })}\n`) } catch { /* 日志坏了不能误事 */ }
}

// 用量页「按模型」的显示名：记录里只有线路和模型 ID，照模型清单换成界面上的叫法。
// 自定义那条只有一个模型写条目名，几个模型写「条目名 模型名」；删掉了的条目给不出，用量页写模型 ID
function usageNames(catalog) {
  const names = new Map()
  for (const entry of catalog?.entries || []) {
    const route = entry.kind === 'deepseek' ? 'deepseek' : isSidepass(entry) ? '' : 'custom'
    if (!route) continue
    for (const model of entry.models || []) {
      const key = `${route}|${model.id}`
      if (!names.has(key)) names.set(key, route === 'custom' && entry.models.length > 1 ? `${entry.name} ${model.name || model.id}` : route === 'custom' ? entry.name : model.name || model.id)
    }
  }
  return (route, model) => names.get(`${route}|${model}`) || ''
}

// 没成的时候把细节记一笔，结果原样交回页面
function noted(event, back, extra = {}) {
  if (back && back.ok !== true) log(event, { message: back.message || '', detail: back.detail || '', ...extra })
  return back
}

// 照抄 app/byok/shell.mjs 的 systemCrypto：加解密都走系统的 safeStorage
function systemCrypto() {
  return {
    available: () => {
      try { return safeStorage.isEncryptionAvailable() } catch { return false }
    },
    encrypt: (text) => safeStorage.encryptString(text),
    decrypt: (buf) => safeStorage.decryptString(buf),
  }
}

// 钥匙跟清单、能力那几份文件在一起，第一次用到才建
function modelKeyring() {
  if (!keyring) {
    const files = modelFiles()
    keyring = createKeyring({ files: { catalog: files.catalog, mcp: files.mcp }, crypto: systemCrypto() })
  }
  return keyring
}

function windowOptions() {
  const size = zoomWindowSize({ ...BASE_SIZE, scale: currentDisplay().fontScale, workArea: screen.getPrimaryDisplay().workArea })
  return {
    width: size.width,
    height: size.height,
    useContentSize: true,
    center: true,
    // 不要系统标题栏：页面顶上 32 高那一条拖窗口，右上角自己画圆形关闭按钮（高度里已经算上这一条）
    frame: false,
    // 12-15 用户：窗外不要阴影（无边框窗默认带系统阴影，hasShadow 管不了，只有 thickFrame: false 去得掉）。
    // 12-16 用户：又要圆角。系统画的圆角会把阴影带回来（实测，DWM 圆角偏好怎么配都带），所以窗口透明、圆角页面自己画（page.css 末尾，跟任务窗一样）
    transparent: true,
    hasShadow: false,
    thickFrame: false,
    show: false,
    resizable: false,
    maximizable: false,
    autoHideMenuBar: true,
    backgroundColor: '#00000000',
    title: t('nav.title'),
    icon: iconPath,
    webPreferences: {
      preload: join(dir, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  }
}

// 上次看到哪一页：右键「设置」打开上次关窗时那一页。
// 跟任务窗高度一样放 Electron 的 profile 目录；读不出来就从「用量」开始（user 是通行证页）
const PAGE_IDS = ['usage', 'models', 'caps', 'display', 'about', 'user']
const pageFile = () => join(app.getPath('userData'), 'settings-page.json')
function lastPage() {
  try {
    const page = JSON.parse(readFileSync(pageFile(), 'utf8'))?.page
    return PAGE_IDS.includes(page) ? page : 'usage'
  } catch {
    return 'usage'
  }
}
function rememberPage(page) {
  if (!PAGE_IDS.includes(page)) return
  try { writeFileSync(pageFile(), `${JSON.stringify({ page })}\n`) } catch { /* 记不下就下次从「用量」开始 */ }
}

// doc：关于页里直接打开哪一篇（首次运行的《隐私与使用声明》），只认 DOCS 里的名字
function open(page, doc = '') {
  if (win && !win.isDestroyed()) {
    // 开着的窗：点名要哪一页（通知点进「关于」）就切过去；没点名就停在原处
    if (page) win.webContents.send('settings:go', page, doc)
    win.show()
    win.focus()
    return
  }
  page = page || lastPage()
  win = new BrowserWindow(windowOptions())
  // 设置窗跟任务窗平级（app/main/stack.mjs，12-16 P0）：谁被点到谁在前，置顶跟着任务窗
  stack.addPeer(win)
  taskbarIcon(win)
  // 字号跟着设置走；Ctrl 滚轮那路缩放关掉，只认四档
  applyZoomWindow(win, { ...BASE_SIZE, scale: currentDisplay().fontScale })
  // 尺寸定下来以后摆到屏幕正中
  win.center()
  win.once('ready-to-show', () => win.show())
  win.loadFile(join(dir, 'page.html'), { query: doc ? { page, doc } : { page } })
}

function readDoc(name) {
  const one = DOCS.find((doc) => doc.name === name)
  if (!one) return { ok: false, title: '', text: '' }
  const path = docPath(one.name, { packaged: app.isPackaged, appPath: app.getAppPath(), execPath: process.execPath })
  try {
    return { ok: true, title: one.title, text: readFileSync(path, 'utf8') }
  } catch {
    return { ok: false, title: one.title, text: '' }
  }
}

// 页面说「确认过了」：照旧做，不问
function confirmed(options) {
  return options && typeof options === 'object' && options.confirmed === true
}

// 这次改动要不要重起 dsh：有人正在跑就先问一句。
// 返回 { plan, ask }：ask 不是空就说明要先问用户一句（还没保存）
function askBefore(change, isConfirmed) {
  const { plan } = planChange(modelFiles(), modelKeyring(), change)
  if (plan.action !== 'ask' || isConfirmed === true) return { plan, ask: null }
  const text = plan.ask === 'delete' ? t('modelPage.deleteAsk') : t('modelPage.restartAsk')
  return { plan, ask: { kind: plan.ask, text, stage: 'before' } }
}

// 删完东西（删模型、删条目）：写一遍全局配置（dsh 的热加载盯着那个文件）。
// 没人跑任务的时候按计划重起一次（钥匙变了、acp 那行要换模型）；有人跑着就不动它，等下次重起。
// 真有任务在用被删的模型（刚才问过、用户点了「继续删除」）才停掉那一个。
async function afterDelete(plan) {
  if (plan?.hit?.length > 0) interruptTasks(plan.hit)
  refreshConfig()
  if ((plan?.reasons?.length ?? 0) > 0 && !tasksBusy()) restartDaemon()
  return { ask: null }
}

// 保存完了：整份重写全局配置（dsh 的热加载盯着那个文件）。
// 要重起就中断正在跑的会话、重起常驻进程；删模型只停用它的那些。
// 热加载没成（开着会话却一直没收到刷新）也走重起这条路。
async function afterSave(plan) {
  const before = daemonState().configStamp
  const written = refreshConfig()
  if (plan.hit.length > 0) interruptTasks(plan.hit)
  else if (plan.reasons.length > 0) interruptTasks(null)
  if (plan.reasons.length > 0) {
    restartDaemon()
    return { ask: null }
  }
  if (written?.changed !== true) return { ask: null }
  // 只在「加了新路线」的时候等那一声：实测 dsh 只在路线集合变了的时候报 config_option_update，
  // 改参数、加模型它不报（但热加载照样生效，下一句就用新配置）。
  if (plan.expectReport !== true) return { ask: null }
  const hot = await waitHotReload(before, 10_000)
  if (hot.ok) return { ask: null }
  // 有人正在跑：先问一句，取消了就不重起（新配置等下次重起生效）
  if (tasksBusy()) return { ask: { kind: 'restart', text: t('modelPage.restartAsk'), stage: 'after' } }
  interruptTasks(null)
  restartDaemon()
  return { ask: null }
}

function bind() {
  if (bound) return
  bound = true
  // 切到哪一页记下来，下次没点名就开这一页
  ipcMain.on('settings:page-seen', (_event, page) => rememberPage(String(page ?? '')))
  // 字号档位变了（设置页、任务窗 Ctrl 加减都算）：开着的设置窗立刻变
  onDisplay(({ fontScale }) => applyZoomWindow(win, { ...BASE_SIZE, scale: fontScale }))
  // 显示页那两组档位：读当前值、点了存下去（开着的窗都跟着变）
  ipcMain.handle('settings:zoom', () => currentDisplay())
  // 叫出任务窗的全局快捷键（0.5.1，app/main/hotkey.mjs）：现在是什么、改成什么（'' 是关掉、null 是恢复默认）
  ipcMain.handle('settings:hotkey', () => hotkeyService()?.state() ?? null)
  // input：页面上按下去的那一下（key、code、四个修饰键，主进程换成组合键）；'' 是关掉、null 是用回默认
  ipcMain.handle('settings:hotkey-set', (_event, input) => {
    const service = hotkeyService()
    if (!service) return null
    if (input === null) return service.set(DEFAULT_HOTKEY)
    if (input === '') return service.set('')
    const accel = hotkeyOf(input && typeof input === 'object' ? input : {})
    if (!accel) return { ...service.state(), bad: true, problem: 'shape' }
    // 有毛病的（系统键、常用编辑键）不记，红字说清为什么
    const problem = hotkeyProblem(accel)
    if (problem) return { ...service.state(), bad: true, problem }
    return service.set(accel)
  })
  ipcMain.handle('settings:zoom-set', (_event, kind, value) => {
    if (kind === 'island') setIslandScale(value)
    else if (kind === 'font') setFontScale(value)
    return currentDisplay()
  })
  // 用量记录跟 byok 那份是同一个文件（都在程序数据目录 data\ 下）
  usageStore = bindUsageStore(dataPaths().dir)
  // 按模型那几行写显示名（DeepSeek、用户给自定义起的名字），不写模型 ID；外部工具写用户起的名字
  ipcMain.handle('settings:usage', () => usageView(usageStore ? usageStore.read() : [], Date.now(), {
    nameOf: usageNames(loadCatalog(modelFiles().catalog)),
    serverNames: mcpDisplayNames(loadMcp(modelFiles().mcp)),
    botNames: Object.fromEntries((() => { try { return listBots(appRoot()) } catch { return [] } })().map((one) => [one.id, one.name])),
  }))
  ipcMain.handle('settings:about', () => ({
    version: app.getVersion(),
    docs: DOCS,
    site: SITE_URL,
  }))
  ipcMain.handle('settings:doc', (_event, name) => readDoc(name))
  ipcMain.handle('settings:open-source', () => {
    if (isSourceUrl(SOURCE_URL)) shell.openExternal(SOURCE_URL)
  })
  ipcMain.handle('settings:open-site', () => {
    if (typeof SITE_URL === 'string' && SITE_URL) shell.openExternal(SITE_URL)
  })
  ipcMain.handle('settings:copy-mail', () => { clipboard.writeText(MAIL); return true })
  // 「已删伙伴的文件」：把伙伴的存档文件夹打开给用户看（删掉的伙伴做过的文件还在它的文件夹里）
  ipcMain.handle('settings:bots-files', () => {
    const dir = join(appRoot(), 'bots')
    try { mkdirSync(dir, { recursive: true }) } catch { /* 建不了就交给打开 */ }
    void shell.openPath(dir)
    return { ok: true }
  })
  // 开机启动：开关显示系统里实际的状态（任务管理器里禁了就是关）；不是打包版就看偏好
  function loginItemView() {
    const pref = createVault({ root: appRoot() }).openAtLogin()
    if (app.isPackaged !== true) return { open: pref === undefined ? true : pref, packaged: false }
    const state = readLoginItem(app, { execPath: process.execPath })
    return { open: loginItemOpen(state), packaged: true }
  }
  ipcMain.handle('settings:login-item', () => loginItemView())
  ipcMain.handle('settings:login-item-toggle', (_event, on) => {
    const want = on === true
    // 存偏好 + 重新登记
    createVault({ root: appRoot() }).setOpenAtLogin(want)
    setLoginItem(app, { openAtLogin: want, execPath: process.execPath })
    return loginItemView()
  })
  // 模型页：每次都现读清单和钥匙状态，页面只管摆上去
  function modelsView() {
    const files = modelFiles()
    return {
      // 给页面的清单不带密文（密文存在 model.json 里，不出主进程）
      catalog: stripSecrets(loadCatalog(files.catalog)),
      hasKey: (id) => modelKeyring().has(id),
      brokenKey: (id) => keyBroken(modelKeyring(), id),
      // 存着的密钥在界面上只露头尾四个
      maskedKey: (id) => maskKey(modelKeyring().read(id)),
    }
  }
  function modelsAnswer(ok, message) {
    const rows = modelRows(modelsView())
    return { ok, message, rows, warning: rowsWarning(rows) }
  }
  ipcMain.handle('settings:models', () => modelsAnswer(true, ''))
  ipcMain.handle('settings:choose-default', async (_event, id, options) => {
    const files = modelFiles()
    const catalog = loadCatalog(files.catalog)
    const entry = (catalog.entries || []).find((one) => one && one.id === id)
    const model = entry && (entry.models || [])[0]
    if (entry && model) {
      // 换默认模型：acp 那一行（能不能收图片）跟着变的话，得重起 dsh
      const picked = setDefault(catalog, { entry: id, model: model.id, effort: null })
      if (picked.ok) {
        const guard = askBefore({ catalog: picked.catalog }, confirmed(options))
        if (guard.ask) return { ...modelsAnswer(true, ''), ask: guard.ask }
        const back = chooseDefault(files, id, modelsView())
        const after = await afterSave(guard.plan)
        // 换了默认模型：正在干活的对话这一轮还用旧的、下一轮换新的（12-15 起任务窗里不再出那行提示，审）
        return { ...back, ...(after.ask ? { ask: after.ask } : {}) }
      }
    }
    return chooseDefault(files, id, modelsView())
  })
  // DeepSeek 钥匙框的「测试」：只测不存；钥匙原文只到这里，不回传页面、不进日志
  ipcMain.handle('settings:deepseek-probe', async (_event, key) => {
    const probed = await probeDeepseek({ key: String(key ?? '') })
    // detail：服务商回的原话（英文、request_id），页面收进能展开的「详情」
    return { ok: probed.ok === true, message: String(probed.message ?? ''), detail: String(probed.raw ?? '') }
  })
  // 「保存」：测没测通都存（空着不行）；options.tested 是页面上最后一次测试的结果，没通就回一句灰字
  ipcMain.handle('settings:deepseek-save', async (_event, key, options) => {
    const text = String(key ?? '').trim()
    if (!text) return modelsAnswer(false, t('probe.empty'))
    if (keyLooksWrong(text)) return modelsAnswer(false, t('probe.keyFormat'))
    // 钥匙换了：常驻的 dsh 进程只在起的时候读一次环境变量，得重起
    const guard = askBefore({ keys: { deepseek: text } }, confirmed(options))
    if (guard.ask) return { ...modelsAnswer(true, ''), ask: guard.ask }
    const saved = saveDeepseekKey(modelKeyring(), text, { tested: options?.tested })
    if (!saved.ok) return modelsAnswer(false, saved.message)
    // 测没测通记在 DeepSeek 那条上：没测通的错密钥不能接住删掉的默认（P1-1）
    try { saveCatalog(modelFiles().catalog, markTested(loadCatalog(modelFiles().catalog), 'deepseek', options?.tested)) } catch { /* 记不上不误事 */ }
    const after = await afterSave(guard.plan)
    return { ...modelsAnswer(true, saved.message), ...(after.ask ? { ask: after.ask } : {}) }
  })
  ipcMain.handle('settings:remove-key', async (_event, id, options) => {
    // 删的是默认那条的钥匙：默认跟着换（removeKey 里同一套），重不重起按换过以后的清单算
    const next = catalogWithoutKey(loadCatalog(modelFiles().catalog), String(id), modelsView())
    const guard = askBefore({ catalog: next, keys: { [String(id)]: null } }, confirmed(options))
    if (guard.ask) return { ...modelsAnswer(true, ''), ask: guard.ask }
    const back = removeKey(modelFiles(), modelKeyring(), id, modelsView())
    const after = await afterSave(guard.plan)
    return { ...back, ...(after.ask ? { ask: after.ask } : {}) }
  })
  ipcMain.handle('settings:remove-custom', async (_event, id, options) => {
    const files = modelFiles()
    const removed = removeEntry(loadCatalog(files.catalog), String(id), { usable: usableOf(modelsView()) })
    if (!removed.ok) return modelsAnswer(false, removed.errors[0])
    // 删条目：连这把钥匙一起没了；正在用它的任务会被打断
    // 只在真有任务在用被删的模型时问一句；没人用就直接删（见 app/settings/models.mjs 的 deleteAskOf）
    const { plan } = planChange(files, modelKeyring(), { catalog: removed.catalog, keys: { [String(id)]: null }, deleting: true })
    const ask = deleteAskOf(plan, confirmed(options))
    if (ask) return { ...modelsAnswer(true, ''), ask }
    const back = removeCustom(files, modelKeyring(), id, modelsView())
    await afterDelete(plan)
    return back
  })
  // 删一个模型（条目留着）：正在用它的任务会被打断
  ipcMain.handle('settings:remove-model', async (_event, entryId, modelId, options) => {
    const files = modelFiles()
    const removed = removeModelFrom(loadCatalog(files.catalog), String(entryId), String(modelId))
    if (!removed.ok) return modelsAnswer(false, removed.errors[0])
    // 删掉的正好是默认那个模型：默认换到还能用的那条（不然清单里的默认指着没了的模型，任务起不来）
    const next = defaultAfterModel(removed.catalog, String(entryId), String(modelId), modelsView())
    const { plan } = planChange(files, modelKeyring(), { catalog: next, deleting: true })
    const ask = deleteAskOf(plan, confirmed(options))
    if (ask) return { ...modelsAnswer(true, ''), ask }
    saveCatalog(files.catalog, next)
    const back = modelsAnswer(true, '')
    await afterDelete(plan)
    return back
  })
  // 改一把密钥的并发上限：0 表示不限
  ipcMain.handle('settings:concurrency', (_event, id, value) => {
    const back = setConcurrency(modelFiles(), id, value, modelsView())
    // 上限改了：排着的那些立刻能上
    refreshKeyQueue()
    return back
  })
  // 热加载没成、用户点了「继续保存」：现在就重起常驻的 dsh
  ipcMain.handle('settings:restart', () => {
    interruptTasks(null)
    restartDaemon()
    return modelsAnswer(true, '')
  })

  // ───── 用户页：桌伴通行证 ─────
  // 登录、退出都是「先存，再看要不要重起 dsh」：钥匙变了常驻的 dsh 得重起才认；有任务在跑就留一句话，
  // 页面接着调 settings:user-apply 拿走它去问用户（stage: after，点了才重起）。微信扫码的凭据只给一次，所以不能「取消就不存」。
  let pendingAsk = null
  const device = () => deviceIdentity(dataPaths().device)
  async function userView() {
    const files = modelFiles()
    const ring = modelKeyring()
    const logged = (loadCatalog(files.catalog).entries || []).some(isSidepass) && ring.has(SIDEPASS_ENTRY_ID)
    // 没登录：「微信扫码登录」那个按钮听服务器开关的，问不到就不显示
    if (!logged) { forgetQuota(); return { loggedIn: false, wechat: (await fetchConfig()).wechatLogin } }
    const key = ring.read(SIDEPASS_ENTRY_ID)
    const login = String(key || '').startsWith('sm-') ? 'wechat' : 'code'
    // 额度和微信扫码开关一次问（开这一页问一次，不自己刷新）
    const back = await fetchQuota({ key, device: device(), version: app.getVersion(), internal: internalNow(), minGapMs: quotaGap() })
    if (!back.ok) log('pass-quota', { kind: back.kind })
    // 体验码登录的：小程序上线了（同一个开关）就介绍小程序，让他把码兑换进微信账号。
    // passUntil：权益到期日（码还没开始用是 0）；codeTail：手里那张码的最后 4 位（码本身不出主进程）
    const codeTail = login === 'code' ? String(key || '').slice(-4) : ''
    return { loggedIn: true, login, codeTail, passUntil: back.ok ? passUntil(back.quota) : 0, quota: back.ok ? back.quota : null, error: back.ok ? null : back.kind, wechat: back.ok ? back.quota.wechatLogin === true : undefined }
  }
  async function passChanged(plan) {
    forgetQuota()
    if (plan.action === 'ask') {
      pendingAsk = { kind: plan.ask, text: plan.ask === 'delete' ? t('modelPage.deleteAsk') : t('modelPage.restartAsk'), stage: 'after' }
      return
    }
    const after = await afterSave(plan)
    pendingAsk = after.ask || null
  }
  async function passLogin(key) {
    const files = modelFiles()
    const ring = modelKeyring()
    const name = t('firstRun.passTitle')
    const next = withSidepass(loadCatalog(files.catalog), { name, keyring: ring })
    const { plan } = planChange(files, ring, { catalog: next, keys: { [SIDEPASS_ENTRY_ID]: key } })
    const saved = saveSidepass({ files, keyring: ring, key, name })
    if (!saved.ok) return { ok: false, message: t(CODE_ERRORS.other) }
    await passChanged(plan)
    return { ok: true }
  }
  ipcMain.handle('settings:user', () => userView())
  ipcMain.handle('settings:user-terms', () => {
    let text = ''
    try { text = readFileSync(join(dir, '..', 'legal', 'sidepass-terms.md'), 'utf8') } catch { text = '' }
    let agreed = false
    try { agreed = JSON.parse(readFileSync(join(appRoot(), 'sidepass-consent.json'), 'utf8'))?.version === SIDEPASS_TERMS_VERSION } catch { agreed = false }
    return { text, agreed }
  })
  // 同意须知：跟首次运行记在同一个文件（版本、时间），不上传
  ipcMain.handle('settings:user-agree', () => {
    try { writeFileSync(join(appRoot(), 'sidepass-consent.json'), `${JSON.stringify({ version: SIDEPASS_TERMS_VERSION, agreedAt: new Date().toISOString() }, null, 2)}\n`) } catch { /* 写不进下次再问 */ }
    return { ok: true }
  })
  ipcMain.handle('settings:user-code', async (_event, code) => {
    const checked = await checkCode(code, { headers: passHeaders({ device: device(), version: app.getVersion(), internal: internalNow() }) })
    // 输错时说清可能错在哪（跟首次运行同一套字，app/byok/code-hint.mjs）；别的错各有自己那一句
    if (!checked.ok) return noted('pass-code', { ok: false, message: codeMessage(code, checked) }, { kind: checked.kind })
    return passLogin(normalizeCode(code))
  })
  // 「管理我的电脑」那张小程序码（随包的固定码，打开小程序首页）
  ipcMain.handle('settings:user-wxacode', () => {
    try { return `data:image/png;base64,${readFileSync(join(dir, '..', 'assets', 'wxacode.png')).toString('base64')}` } catch { return '' }
  })
  ipcMain.handle('settings:user-wechat-start', async (_event, options) => {
    // 体验码登录着点「绑到微信」：把这台电脑上的码带过去，小程序那边绑好时一起放进微信账号（只带 sk- 开头的体验码）
    const now = modelKeyring().read(SIDEPASS_ENTRY_ID)
    const carry = options?.carry === true && String(now || '').startsWith('sk-') ? now : ''
    const back = await wechatStart({ device: device(), version: app.getVersion(), carry })
    if (!back.ok) return noted('pass-wechat', back, { kind: back.kind })
    // 等绑好在主进程里做（app/models/wechat-wait.mjs）：弹窗那头停了、关了也照等，绑好就登录上，再叫设置窗刷新
    wechatWaiter.watch(back, {
      onBound: (key) => passLogin(key),
      onDone: (status) => { if (status === 'bound' && win && !win.isDestroyed()) win.webContents.send('settings:wechat-done') },
    })
    // 小程序码拿不到（个人主体小程序还没认证，服务器回 null）：用随包那张固定的小程序码，扫进去手动输设备码
    let fallbackQr = ''
    try { fallbackQr = `data:image/png;base64,${readFileSync(join(dir, '..', 'assets', 'wxacode.png')).toString('base64')}` } catch { fallbackQr = '' }
    const { poll: _token, ...view } = back
    return { ...view, fallbackQr }
  })
  // 页面只问主进程现在怎样了（不联网）
  ipcMain.handle('settings:user-wechat-poll', () => ({ status: wechatWaiter.status() }))
  ipcMain.handle('settings:user-apply', async () => {
    const ask = pendingAsk
    pendingAsk = null
    return { ok: true, user: await userView(), ...(ask ? { ask } : {}) }
  })
  ipcMain.handle('settings:user-logout', async () => {
    const files = modelFiles()
    const ring = modelKeyring()
    const { plan } = planChange(files, ring, { catalog: withoutSidepass(loadCatalog(files.catalog), { keyring: ring }), keys: { [SIDEPASS_ENTRY_ID]: null }, deleting: true })
    logoutSidepass({ files, keyring: ring })
    // 退出这条路不问「编辑模型会中断已有会话」：退出已经做完了，那一句撤不回来（点「取消」也退定了）。
    // 退出就是换掉这条线路：正在跑的活停掉（界面上说「改了模型设置」），常驻进程重起。
    forgetQuota()
    await afterSave(planLogout(plan))
    pendingAsk = null
    return { ok: true, user: await userView() }
  })

  // 问题反馈和诊断信息：收诊断、选截图、提交、我的反馈、导出到桌面，在 ./feedback-ipc.mjs
  registerFeedbackIpc({ log, device, modelKeyring, searchOn: () => Boolean(currentSearchRoute()) })
  // 「关于」页检查更新那张卡：现在的状态、马上问一次（开着分享统计数据的，统计一起报）、两个开关、去官网。
  // 回的每一份都带上「分享统计数据」开没开（这个开关在这张卡里，默认开）
  // dl：安装包下成什么样（0.5.2 起有新版就在后台下，app/main/update-wire.mjs）；手动「检查更新」查到新版也下
  const updateView = (v) => ({ ...v, share: createVault({ root: appRoot() }).shareStats(), dl: updater().state() })
  // 只认这一回刚从服务器拿回来的（fresh），不认 sync.json 里存的（12-17 x21 P0）；服务器说没新版也交给它，好把认过的作废
  const fetchNew = (v) => { if (v?.fresh) void updater().offer(v.latest); return v }
  onUpdaterChange(() => { if (win && !win.isDestroyed()) win.webContents.send('settings:update-state', updateView(dailySync().view())) })
  ipcMain.handle('settings:update', () => updateView(dailySync().view()))
  ipcMain.handle('settings:update-check', async () => updateView(fetchNew(await dailySync().run({ force: true }))))
  ipcMain.handle('settings:update-install', () => updater().install())
  ipcMain.handle('settings:update-auto', async (_event, on) => {
    createVault({ root: appRoot() }).setCheckUpdates(on !== false)
    return updateView(on !== false ? fetchNew(await dailySync().run()) : dailySync().view())
  })
  // 分享统计数据：存开关；打开了马上发一次（跟每天同步是同一个请求）
  ipcMain.handle('settings:user-share', async (_event, on) => {
    createVault({ root: appRoot() }).setShareStats(on === true)
    if (on === true) void dailySync().run({ force: true, wantLatest: false })
    return updateView(dailySync().view())
  })
  ipcMain.handle('settings:update-get', () => {
    const url = dailySync().view().latest?.url
    shell.openExternal(typeof url === 'string' && /^https:\/\/deskware\.cn\//.test(url) ? url : SITE_URL)
  })
  // 密钥获取教程：只放行 guides.mjs 表里的官方地址；传 zhipu 就开智谱那篇
  ipcMain.handle('settings:open-guide', (_event, which) => {
    const guide = which === 'zhipu' ? GUIDES.zhipu : GUIDES.deepseek
    const url = guide.docs.url
    if (isGuideUrl(url)) shell.openExternal(url)
  })
  // 「加一个自定义模型」弹窗：打开要的表单、只测不存的探针、测试并保存
  // 改已有条目时带上「存过密钥没有」（只说是非，不给密钥）：密钥框的占位字照它写
  ipcMain.handle('settings:custom-form', (_event, id, options) => {
    const payload = dialogPayload(loadCatalog(modelFiles().catalog), id, options)
    let hasKey = false
    try { hasKey = Boolean(id) && modelKeyring().has(String(id)) } catch { hasKey = false }
    return payload && typeof payload === 'object' ? { ...payload, hasKey } : payload
  })
  ipcMain.handle('settings:probe', async (_event, form) => probeEndpoint(probeInput(form, modelKeyring())))
  // 「加一个自定义模型」弹窗的「保存」：不再先测，测没测通都存（options.tested 没通就回一句灰字）；
  // 存之前算一下这次改动要不要重起 dsh，有人正在跑就先问用户一句（问过了就照旧存）
  ipcMain.handle('settings:save-custom', async (_event, form, options) => {
    const isConfirmed = confirmed(options)
    let plan = null
    const back = await saveForm(modelFiles(), modelKeyring(), form, {
      tested: options?.tested === 'ok' ? 'ok' : options?.tested === 'failed' ? 'failed' : '',
      guard: async (change) => {
        const got = planChange(modelFiles(), modelKeyring(), change)
        plan = got.plan
        if (plan.action !== 'ask' || isConfirmed === true) return null
        const text = plan.ask === 'delete' ? t('modelPage.deleteAsk') : t('modelPage.restartAsk')
        return { ask: { kind: plan.ask, text, stage: 'before' } }
      },
    })
    if (back.ask) return back
    if (back.ok !== true) return noted('custom-save-failed', back)
    const after = await afterSave(plan || { reasons: [], hit: [] })
    // 行照模型页同一份重算：DeepSeek 那行的打码跟别的时候一样（P2-7）
    return { ...back, ...modelsAnswer(true, back.message), ...(after.ask ? { ask: after.ask } : {}) }
  })
  // 能力页要的：有没有 DeepSeek 的钥匙
  function hasDeepseekKey() {
    try {
      return openKeyring().has('deepseek')
    } catch {
      return false
    }
  }
  // 有没有开着的外部工具服务：搜索工具靠它
  // 联网搜索现在走哪家：跟着默认模型（能力页右边那句字）；读不出就当搜不了
  // route：searchRoute（联网搜索）或 toolsRoute（识别扫描件、读打不开的网页：不换别的密钥）
  function currentSearchRoute(route = searchRoute) {
    try {
      const ring = openKeyring()
      return route({ catalog: loadCatalog(modelFiles().catalog), hasKey: (id) => ring.has(id) })
    } catch {
      return null
    }
  }

  function hasSearchTool() {
    try {
      return loadMcp(abilitiesPaths().mcpFile).some((one) => one && one.enabled !== false)
    } catch {
      return false
    }
  }
  // 「找文件的范围」（0.5.1，app/files/scopes.mjs）：存在 ability.json，默认文档、桌面、下载（真实位置问 Electron）
  const findDefaults = () => defaultScopes((place) => app.getPath(place), { documents: t('findScope.documents'), desktop: t('findScope.desktop'), downloads: t('findScope.downloads') })
  function findScopeView() {
    const defaults = findDefaults()
    return scopeRows(loadFindScopes(abilitiesPaths().stateFile, defaults.paths), defaults.names)
  }
  // 能力页：技能、联网搜索、MCP 都在程序数据目录下的 ability.json、mcp.json 和 skills\
  function abilitiesPage(extra = {}) {
    return {
      ...buildAbilitiesView(abilitiesPaths(), {
        hasKey: hasDeepseekKey(),
        searchRoute: currentSearchRoute(),
        toolsRoute: currentSearchRoute(toolsRoute),
        findScopes: findScopeView(),
      }),
      ...extra,
    }
  }
  ipcMain.handle('settings:abilities-list', () => abilitiesPage())
  // 「找文件的范围」小窗：列、加（弹系统的选文件夹框）、移除；回最新的一份（加不上时带一句 why）
  ipcMain.handle('settings:find-scopes', () => ({ scopes: findScopeView() }))
  ipcMain.handle('settings:find-scope-add', async () => {
    const parent = win && !win.isDestroyed() ? win : null
    if (!parent) return { scopes: findScopeView() }
    const chosen = await dialog.showOpenDialog(parent, { title: t('findScope.pickTitle'), properties: ['openDirectory'] })
    if (chosen.canceled || !chosen.filePaths.length) return { scopes: findScopeView() }
    const got = addFindScope(abilitiesPaths().stateFile, chosen.filePaths[0], findDefaults().paths)
    log('find-scope-add', { ok: got.ok, why: got.why || '' })
    return { scopes: findScopeView(), why: got.ok ? '' : t(got.why) }
  })
  ipcMain.handle('settings:find-scope-remove', (_event, path) => {
    removeFindScope(abilitiesPaths().stateFile, String(path ?? ''), findDefaults().paths)
    log('find-scope-remove', {})
    return { scopes: findScopeView() }
  })
  // 「恢复默认」：范围回到默认那几个（文档、桌面、下载的真实位置）
  ipcMain.handle('settings:find-scope-reset', () => {
    resetFindScopes(abilitiesPaths().stateFile, findDefaults().paths)
    log('find-scope-reset', {})
    return { scopes: findScopeView() }
  })
  ipcMain.handle('settings:abilities-skill-toggle', (_event, source, id, on) => {
    setSkillEnabled(abilitiesPaths().stateFile, source, id, on === true)
    return abilitiesPage()
  })
  // 「＋ 导入技能」：先弹「选文件夹… / 选 .zip…」小菜单，选完再开系统选文件框，交给导入检查
  ipcMain.handle('settings:abilities-import', async () => {
    const parent = win && !win.isDestroyed() ? win : null
    if (!parent) return { canceled: true, ok: false, problems: [] }
    const kind = await new Promise((resolve) => {
      let done = false
      const finish = (value) => {
        if (!done) {
          done = true
          resolve(value)
        }
      }
      // 登记菜单开着：不然任务窗每半秒往前提一次会盖住它
      trackMenu(Menu.buildFromTemplate([
        { label: t('skills.pickFolder'), click: () => finish('dir') },
        { label: t('skills.pickZip'), click: () => finish('zip') },
      ])).popup({ window: parent, callback: () => finish('') })
    })
    if (!kind) return { canceled: true, ok: false, problems: [] }
    const picked = kind === 'dir'
      ? await dialog.showOpenDialog(parent, { title: t('skills.pickFolderTitle'), properties: ['openDirectory'] })
      : await dialog.showOpenDialog(parent, {
          title: t('skills.pickZipTitle'),
          properties: ['openFile'],
          filters: [{ name: t('skills.zipFilter'), extensions: ['zip'] }],
        })
    const from = picked.filePaths && picked.filePaths[0]
    if (!from) return { canceled: true, ok: false, problems: [] }
    const back = importUserSkill(abilitiesPaths().userDir, from, abilitiesPaths().stateFile)
    // 本机的 cpSync 遇上中文目的路径会报成功但没拷连去，导入完核一眼再报给页面
    const landed = back.ok === true && existsSync(join(abilitiesPaths().userDir, back.id))
    const lost = back.ok === true && !landed
    const result = {
      ...back,
      ok: landed,
      problems: lost ? [t('skills.readFailed')] : back.problems,
      detail: lost ? `copy reported ok but ${back.id} is missing` : back.detail,
    }
    noted('skill-import-failed', result, { id: back.id || '' })
    return { ...result, canceled: false, view: abilitiesPage() }
  })
  ipcMain.handle('settings:abilities-skill-remove', (_event, id) => {
    const back = noted('skill-remove-failed', removeUserSkill(abilitiesPaths().userDir, id))
    return { ...back, view: abilitiesPage() }
  })
  // 联网搜索、读网页、本地网络这几个开关只存状态（能力.json 的 tools 字段）
  ipcMain.handle('settings:abilities-tool-toggle', (_event, tool, on) => {
    const back = saveTool(abilitiesPaths().stateFile, tool, on === true)
    return abilitiesPage({ ok: back.ok })
  })
  ipcMain.handle('settings:abilities-mcp-toggle', (_event, id, on) => {
    setMcpEnabled(abilitiesPaths().mcpFile, id, on === true)
    return abilitiesPage()
  })
  // 「加一个 MCP」弹窗要的那份：表单和有没有旧钥匙（只说是非，不给钥匙）
  ipcMain.handle('settings:abilities-mcp-form', (_event, id) =>
    mcpDialogPayload(abilitiesPaths().mcpFile, id, modelKeyring()))
  ipcMain.handle('settings:abilities-parse', (_event, text) => {
    const back = parsePasted(String(text ?? ''))
    if (back.problems.length) log('mcp-paste-problems', { detail: back.problems.map((one) => one.detail).join('; ') })
    return back
  })
  // 「测试」：只测不存；钥匙原文只在这一下 IPC 和探针里，不回页面、不进日志
  ipcMain.handle('settings:abilities-probe', async (_event, form) => {
    const back = await probeForm(abilitiesPaths().mcpFile, form, modelKeyring())
    if (back.ok !== true) log('mcp-probe-failed', { kind: back.kind || '', code: back.code || '', status: back.status || 0 })
    return {
      ok: back.ok === true,
      tools: (Array.isArray(back.tools) ? back.tools : []).map((one) => (one && typeof one === 'object' ? String(one.name ?? '') : '')),
      message: String(back.message ?? ''),
    }
  })
  // 「保存」：测没测通都存，test 是页面上最后一次测试的结果（没测过是 null）
  ipcMain.handle('settings:abilities-mcp-save', (_event, form, test) => {
    const back = noted('mcp-save-failed', saveMcpForm(abilitiesPaths().mcpFile, form, test, modelKeyring()))
    return { ...back, view: abilitiesPage() }
  })
  ipcMain.handle('settings:abilities-mcp-remove', (_event, id) => {
    const back = removeMcpEntry(abilitiesPaths().mcpFile, id, modelKeyring())
    return { ...back, view: abilitiesPage() }
  })
  // 「打开文件夹」：把技能目录打开给用户看（他自己往里放技能文件）
  ipcMain.handle('settings:abilities-open-folder', () => {
    const dir = abilitiesPaths().userDir
    try { mkdirSync(dir, { recursive: true }) } catch { /* 建不了就交给打开 */ }
    void shell.openPath(dir)
    return { ok: true }
  })
  // 第二行里的仓库地址：用系统浏览器打开。只放行 GitHub 仓库的地址，别的地址不开
  ipcMain.handle('settings:abilities-open-repo', (_event, url) => {
    const target = allowedRepoUrl(url)
    if (target === '') return { ok: false, message: t('abilities.repoOnly') }
    shell.openExternal(target)
    return { ok: true }
  })
  // 能力 · 权限：每个伙伴目录里的放行清单和允许过一次的（./permissions.mjs）；收回、改成始终允许、删除记录，回来重画这一块
  ipcMain.handle('settings:perms', () => permissionsView(appRoot()))
  ipcMain.handle('settings:perms-act', (_event, kind, bot, id) => {
    if (permissionAct(appRoot(), kind, bot, id, { log })) log('perm-act', { kind: String(kind ?? ''), bot: String(bot ?? '') })
    return permissionsView(appRoot())
  })
  // 权限页顶那三档「伙伴在我电脑上跑命令」（照常 / 每次都问 / 从不）：存 ability.json 的 execMode；
  // bot 范围插件和任务窗那头每次判断时现读，改了下一条命令就生效，不用重起
  ipcMain.handle('settings:exec-mode', () => ({ execMode: loadExecMode(abilitiesPaths().stateFile) }))
  ipcMain.handle('settings:exec-mode-set', (_event, mode) => {
    const saved = saveExecMode(abilitiesPaths().stateFile, String(mode ?? ''))
    log('exec-mode-set', { mode: saved })
    return { execMode: saved }
  })
}

// page 不给（右键菜单、托盘）：打开上次看的那一页。doc：关于页里直接打开哪一篇
export function openSettings(page = '', { doc = '' } = {}) {
  bind()
  const wanted = PAGE_IDS.includes(page) ? page : ''
  open(wanted, wanted === 'about' && DOCS.some((one) => one.name === doc) ? doc : '')
}
