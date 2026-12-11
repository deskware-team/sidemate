import { BrowserWindow, ipcMain, screen, shell } from 'electron'
import { t } from '../copy/copy.mjs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { INTRO_HINT } from './copy.mjs'
import { createVault } from './vault.mjs'
import { appRoot } from '../paths.mjs'
import { firstStep, guideView, modelConfigured, modelDone, needFirstRun, probeCustom, saveCustom, saveDeepseek, saveZhipu } from './first.mjs'
import { playIntroOnce } from '../pet/intro.mjs'
import { openSettings } from '../settings/shell.mjs'
import { testAndSave } from '../settings/custom.mjs'
import { GUIDES, isGuideUrl } from '../models/guides.mjs'
import { modelFiles } from '../models/files.mjs'
import { openKeyring } from '../models/system-crypto.mjs'
import { probeDeepseek, probeEndpoint } from '../models/probe.mjs'
import { resolveModel } from '../models/resolve.mjs'
import { iconPath } from '../assets/icon.mjs'
import { stack } from '../main/stack.mjs'
import { taskbarIcon } from '../main/app-id.mjs'
import { readFileSync, writeFileSync } from 'node:fs'
import { loginSidepass, saveSidepass } from '../models/sidepass-login.mjs'
import { deviceIdentity, fetchConfig, fetchQuota, passHeaders, wechatStart } from '../models/sidepass-account.mjs'
import { wechatWaiter } from '../models/wechat-wait.mjs'
import { normalizeCode, passDoneText } from '../models/sidepass.mjs'
import { appPaths, dataPaths } from '../paths.mjs'
import { DEFAULT_PLACES, defaultScopes, loadFindScopes, placePath, saveFindScopes } from '../files/scopes.mjs'
import { noteFirstRun } from '../usage/counts.mjs'
import { app } from 'electron'

// 桌伴通行证须知的版本：改了须知要加版本，用户要重新同意
const SIDEPASS_TERMS_VERSION = '1.1' // 12-10 删了「也不会收取任何费用」：同意过 1.0 的下次登录时再同意一次
// 输码没成的几种说法（码不对 / 过期 / 连不上 / 别的）
const CODE_ERRORS = {
  bad: 'firstRun.codeError_bad',
  expired: 'firstRun.codeError_expired',
  limit: 'firstRun.codeError_limit',
  removed: 'firstRun.codeError_removed',
  bound: 'firstRun.codeError_bound',
  net: 'firstRun.codeError_net',
  other: 'firstRun.codeError_other',
}
import { applyZoomWindow, currentDisplay, onDisplay } from '../main/display.mjs'
import { zoomWindowSize } from '../main/zoom.mjs'

const dir = dirname(fileURLToPath(import.meta.url))
let vault
let playIntro = async () => {}
// 首次运行走完、小岛出场放完：打开任务窗（老引导撤了以后没人教「点那双眼睛」，12-10 王老板 P1-1）
let afterIntro = () => {}
let bound = false
let firstWin
// 内容区基准尺寸（CSS 像素）：字号档位放大的是它，超过工作区就贴工作区
// 0.4.1 选模型那页多了说明和底下一行：窗口加高到 600，通行证须知那页长一点、要往下滚
const BASE_SIZE = { width: 560, height: 600 }

// 首次运行走到哪一步、选了哪条线路（分享统计数据时报一次）：只给开场还没放过的新用户记。
// 开场放过的老用户模型不可用了也会弹这个窗，那不算一次新的首次运行
function noteFirst(step, route = '') {
  try { if (!useVault().introPlayed()) noteFirstRun(step, route) } catch { /* 记不上不误事 */ }
}

// 哪种存成了就记成那种
const chose = (route) => (back) => {
  if (back?.ok === true) noteFirst('model', route)
  return back
}

// 同意了《桌伴通行证使用须知》：记在本机（须知版本和时间），不上传；写不下也不拦着用，下次进设置再补
function agreePass() {
  try {
    writeFileSync(join(appRoot(), 'sidepass-consent.json'), `${JSON.stringify({ version: SIDEPASS_TERMS_VERSION, agreedAt: new Date().toISOString() }, null, 2)}\n`)
  } catch {
    // 写不下就算了
  }
}

// 登好了那一句：有效期跟通行证页同一个数（额度接口的权益到期日，见 sidepass.mjs 的 passDoneText）。
// 查码接口回的 access_until 是码的 expired_time，码第一次用以前那是「最晚哪天开始用」，不能当到期日写（P0-1）
async function passDone(key, device) {
  const back = await fetchQuota({ key, device, version: app.getVersion() }).catch(() => null)
  return passDoneText(back?.ok ? back.quota : null)
}

function useVault() {
  if (!vault) vault = createVault({ root: appRoot() })
  return vault
}

// 默认模型配好了没有：只认钥匙串里的 DeepSeek 钥匙（key.bin 不认）。
function modelReady() {
  return modelConfigured(resolveModel({ files: modelFiles(), keyring: openKeyring() }))
}

function windowOptions() {
  const size = zoomWindowSize({ ...BASE_SIZE, scale: currentDisplay().fontScale, workArea: screen.getPrimaryDisplay().workArea })
  return {
    // 内容区 560 宽；页面内容 409 高，教程页文字多一行，留到 410（字号档位放大）
    width: size.width,
    height: size.height,
    useContentSize: true,
    center: true,
    // 不要系统标题栏：页面顶上那一条拖窗口，右上角自己画圆形关闭按钮
    frame: false,
    show: false,
    resizable: false,
    maximizable: false,
    autoHideMenuBar: true,
    backgroundColor: '#f5f1e8',
    title: t('firstRun.titlebar'),
    icon: iconPath,
    webPreferences: {
      preload: join(dir, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  }
}

function open({ replay = false } = {}) {
  if (firstWin && !firstWin.isDestroyed()) {
    firstWin.show()
    firstWin.focus()
    return
  }
  if (!replay) noteFirst('opened')
  firstWin = new BrowserWindow(windowOptions())
  stack.addFront(firstWin)
  taskbarIcon(firstWin)
  // 字号跟着设置走；Ctrl 滚轮那路缩放关掉，只认四档
  applyZoomWindow(firstWin, { ...BASE_SIZE, scale: currentDisplay().fontScale })
  // 尺寸定下来以后摆到屏幕正中
  firstWin.center()
  firstWin.once('ready-to-show', () => firstWin.show())
  firstWin.loadFile(join(dir, 'page.html'), { query: { view: replay ? 'replay' : 'first' } })
}

// 设置 · 关于「再看一遍新手引导」（12-11）：开这个窗，只放第三屏「快速使用」那段小动画，
// 不走选模型、不放小岛开场；看完点「知道了」或「跳过」关窗。老用户也走这里，所以先把 IPC 接上
export function replayIntro() {
  bind()
  open({ replay: true })
}

function bind() {
  if (bound) return
  bound = true
  // 字号档位变了：开着的首次运行窗立刻变
  onDisplay(({ fontScale }) => applyZoomWindow(firstWin, { ...BASE_SIZE, scale: fontScale }))
  ipcMain.handle('byok:boot', () => {
    const store = useVault()
    const resolved = resolveModel({ files: modelFiles(), keyring: openKeyring() })
    const ready = modelConfigured(resolved)
    return {
      hint: INTRO_HINT,
      // 已经有能用的模型：第二页的「下一步」能直接点，旁边说一句配好了哪个（快速使用退回第二页时页面再问一遍）
      ready,
      done: modelDone(resolved),
      step: firstStep({ ready, introPlayed: store.introPlayed() }),
    }
  })
  // 第一页底下的《隐私与使用声明》：开设置窗「关于」页里的那一篇（不是关于页首页）
  ipcMain.handle('byok:open-privacy', () => openSettings('about', { doc: 'PRIVACY.md' }))
  // 第一屏「伙伴可以按内容找你电脑里的文件」那三个勾（0.5.1，app/files/scopes.mjs）：现在勾着哪几个、勾上 / 勾掉一个
  const findDefaults = () => defaultScopes((place) => app.getPath(place))
  ipcMain.handle('byok:find-scopes', () => {
    if (process.platform !== 'win32') return { supported: false }
    const list = loadFindScopes(appPaths().ability, findDefaults().paths).map((one) => one.toLowerCase())
    const places = {}
    for (const place of DEFAULT_PLACES) {
      const path = placePath((one) => app.getPath(one), place).toLowerCase()
      places[place] = Boolean(path) && list.includes(path)
    }
    return { supported: true, places }
  })
  ipcMain.handle('byok:find-scope-set', (_event, place, on) => {
    if (!DEFAULT_PLACES.includes(place)) return false
    const path = placePath((one) => app.getPath(one), place)
    if (!path) return false
    const file = appPaths().ability
    const list = loadFindScopes(file, findDefaults().paths).filter((one) => one.toLowerCase() !== path.toLowerCase())
    saveFindScopes(file, on === true ? [...list, path] : list)
    return true
  })
  // DeepSeek：先测后存，钥匙只在主进程过手，不回传页面
  ipcMain.handle('byok:save-deepseek', (_event, key) =>
    Promise.resolve(saveDeepseek({ files: modelFiles(), keyring: openKeyring(), key, probe: probeDeepseek })).then(chose('deepseek')),
  )
  // 智谱：测试并保存一条自定义条目，再把默认换到 glm-4.7-flash
  ipcMain.handle('byok:save-zhipu', (_event, key) =>
    Promise.resolve(saveZhipu({ files: modelFiles(), keyring: openKeyring(), key, test: testAndSave, probe: probeEndpoint })).then(chose('custom')),
  )
  // 桌伴通行证：须知全文，和「同意以后输码」
  ipcMain.handle('byok:pass-terms', () => {
    try {
      return readFileSync(join(dir, '..', 'legal', 'sidepass-terms.md'), 'utf8')
    } catch {
      return ''
    }
  })
  ipcMain.handle('byok:pass-login', async (_event, code) => {
    const device = deviceIdentity(dataPaths().device)
    const back = await loginSidepass({ files: modelFiles(), keyring: openKeyring(), code, name: t('firstRun.passTitle'), headers: passHeaders({ device, version: app.getVersion() }) })
    if (!back.ok) return { ok: false, message: t(CODE_ERRORS[back.kind] || CODE_ERRORS.other) }
    agreePass()
    noteFirst('model', 'sidepass')
    return { ok: true, message: await passDone(normalizeCode(code), device) }
  })
  // 微信扫码：服务器开关开着才走这一屏；跟设置窗「用户」页同一套接口
  ipcMain.handle('byok:pass-config', () => fetchConfig())
  ipcMain.handle('byok:wechat-start', async () => {
    const back = await wechatStart({ device: deviceIdentity(dataPaths().device), version: app.getVersion() })
    if (!back.ok) return back
    // 等绑好在主进程里做（app/models/wechat-wait.mjs）：页面那头停了也照等。
    // 小程序那边绑好了：拿到这台电脑的凭据，跟体验码一样存成通行证（凭据只在主进程过手），再叫页面往下走
    wechatWaiter.watch(back, {
      onBound: (key) => {
        const saved = saveSidepass({ files: modelFiles(), keyring: openKeyring(), key, name: t('firstRun.passTitle') })
        if (!saved.ok) return { ok: false }
        agreePass()
        noteFirst('model', 'sidepass')
        return { ok: true }
      },
      onDone: (status) => { if (status === 'bound' && firstWin && !firstWin.isDestroyed()) firstWin.webContents.send('byok:wechat-done') },
    })
    // 小程序码拿不到（个人主体小程序还没认证，服务器回 null）：用随包那张固定的小程序码，扫进去手动输设备码
    let fallbackQr = ''
    try { fallbackQr = `data:image/png;base64,${readFileSync(join(dir, '..', 'assets', 'wxacode.png')).toString('base64')}` } catch { fallbackQr = '' }
    const { poll: _token, ...view } = back
    return { ...view, fallbackQr }
  })
  // 页面只问主进程现在怎样了（不联网）
  ipcMain.handle('byok:wechat-poll', () => ({ status: wechatWaiter.status() }))
  // 自己配置：表单直接在首次运行这一页。「测试」只测不存；
  // 「保存」测没测通都存、设为默认（跟设置窗同一套），tested 是页面上最后一次测试的结果
  ipcMain.handle('byok:probe-custom', (_event, input) => probeCustom({ input, probe: probeEndpoint }))
  ipcMain.handle('byok:save-custom', (_event, input, tested) =>
    Promise.resolve(saveCustom({ files: modelFiles(), keyring: openKeyring(), input, tested: tested === 'ok' ? 'ok' : tested === 'failed' ? 'failed' : '' })).then(chose('custom')),
  )
  // 「配好了」：设置里选的默认模型能用才算数。没配好只说「配置未完成」：
  // 用户选的是自定义，默认还停在 DeepSeek 时，不能回一句「DeepSeek 密钥未填写」
  ipcMain.handle('byok:check-custom', () => {
    const resolved = resolveModel({ files: modelFiles(), keyring: openKeyring() })
    return resolved.ok === true ? { ok: true } : { ok: false, message: t('firstRun.customNotReady') }
  })
  // 密钥获取教程：文字来自 guides.mjs，链接打开前再过一遍 isGuideUrl
  ipcMain.handle('byok:guide', (_event, which) =>
    guideView(which === 'zhipu' ? GUIDES.zhipu : GUIDES.deepseek),
  )
  ipcMain.handle('byok:open-url', (_event, url) => {
    if (isGuideUrl(url)) shell.openExternal(url)
  })
  ipcMain.handle('byok:open-settings', () => openSettings('models'))
  ipcMain.handle('byok:intro', async () => {
    const store = useVault()
    // 只放这一次：放过就记着，不再来一遍
    const played = store.introPlayed()
    store.markIntro()
    // 首次运行走完：开场之前放过的（老用户）不记
    if (!played) noteFirstRun('done')
    await playIntroOnce(played, playIntro)
    if (!played) { try { afterIntro() } catch { /* 开不了窗也不挡首次运行收尾 */ } }
    return INTRO_HINT
  })
  ipcMain.handle('byok:close', () => {
    if (firstWin && !firstWin.isDestroyed()) firstWin.close()
  })
}

export function begin(options = {}) {
  if (options.playIntro) playIntro = options.playIntro
  if (options.afterIntro) afterIntro = options.afterIntro
  bind()
  const store = useVault()
  if (!needFirstRun({ ready: modelReady(), introPlayed: store.introPlayed() })) return false
  open()
  return true
}
