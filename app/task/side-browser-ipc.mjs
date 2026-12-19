// 右边面板「浏览器」那一页的主进程这头（0.5 起）：
//   看画面：页面说要看，现在这个 bot 的宿主起着就让它出画面，一帧一帧转给页面（不为了看一眼去起宿主）；
//   人操作（点画面就算）：用户在画面上按下鼠标、滚滚轮、按键、打字，或者在地址栏回车，就自动挂上接管标记
//     （给这个 bot 的 dsh 会话挂一个标记文件，工具闸让模型的浏览器工具先等着），
//     引发进入的那第一下输入照常转给宿主，不吞掉；画面上给一条「你在操作，它先等着」，点「好了」交还；
//     收面板、换 bot、宿主退出、关桌伴都撤掉标记；正在操作时关窗也走交还（替人说一句「登好了」）。
//   页签和地址栏：整张页面列表转给页面；点页签切换、点「＋」新开一页、地址栏回车在当前页打开
//     （网址怎么判在 app/browser/address.mjs；页面传来的 url、id 主进程都再验一遍，不信页面）。
// 只给主进程用；ipcMain、窗口、对话表都从外面给，不引 electron。

import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { count } from '../usage/counts.mjs'
import { resolveAddress } from '../browser/address.mjs'

// 页面能转给宿主的输入：只认这几种，字段只留认得的（Electron 的 webContents.sendInputEvent）
const INPUT_TYPES = new Set(['mouseDown', 'mouseUp', 'mouseMove', 'mouseWheel', 'keyDown', 'keyUp', 'char'])
const MODIFIERS = new Set(['shift', 'control', 'alt', 'meta'])
// 这几种输入没在接管也照转：转过去之前先挂上标记（移动、抬起不算，光看着晃鼠标不接管）
const TAKEOVER_TRIGGERS = new Set(['mouseDown', 'mouseWheel', 'keyDown', 'char'])
export function cleanInput(event) {
  if (!event || !INPUT_TYPES.has(event.type)) return null
  const out = { type: event.type }
  for (const key of ['x', 'y', 'deltaX', 'deltaY', 'clickCount']) if (Number.isFinite(Number(event[key])) && event[key] !== undefined) out[key] = Number(event[key])
  if (['left', 'middle', 'right'].includes(event.button)) out.button = event.button
  if (typeof event.keyCode === 'string' && event.keyCode.length > 0 && event.keyCode.length <= 20) out.keyCode = event.keyCode
  if (Array.isArray(event.modifiers)) out.modifiers = event.modifiers.filter((one) => MODIFIERS.has(one))
  return out
}

// 页面列表再过一道：id 只认整数，网址、标题裁短（宿主那边已经裁过，这里不依赖它）
const cleanPages = (list) => (Array.isArray(list) ? list : [])
  .filter((one) => one && Number.isInteger(one.id))
  .map((one) => ({ id: one.id, url: String(one.url ?? '').slice(0, 2048), title: String(one.title ?? '').slice(0, 200), active: one.active === true, loading: one.loading === true, error: String(one.error ?? '').slice(0, 200) }))

// ipcMain：主进程的；mine(event)：是不是任务窗发的；send(channel, payload)：发给任务窗；
// hosts：app/browser/hosts.mjs 的那个（没有就是没开浏览器）；currentBot()：现在看着哪个 bot；
// flagOf(botId)：这个 bot 的接管标记文件放哪（app/dsh/browser-guard-plugin.mjs 的 takeoverBotFlag）；
// flagDir：标记文件都在这个文件夹里，起来时清空（上次崩了留下的标记会让模型的浏览器工具白等十分钟）；
// onHandBack(botId)：人点「好了」、关窗交还
export function wireSideBrowser({ ipcMain, mine, send, hosts, currentBot, flagOf, flagDir = '', onHandBack = () => {}, log = () => {} }) {
  if (flagDir) { try { rmSync(flagDir, { recursive: true, force: true }) } catch { /* 删不掉：标记最多让工具等十分钟 */ } }
  if (!hosts) return { take: () => false, openUrl: () => false, close() {}, stop() {}, pause() {} }
  let viewing = '' // 现在在看哪个 bot 的画面
  let maxWidth = 960
  // 宿主照它改页面大小：aspect 看画面那一块的高 / 宽（画面填满），pageWidth 网页按多宽排（缩放：画面区宽 ÷ 缩放）；页面没说就不改
  const fit = {}
  let taking = null // 正在接管：{ botId, flag }
  const wired = new Set() // 已经接上画面回调的 bot（回调挂一次就一直在）
  const pages = new Map() // botId → 最近一次的整张页面列表（页签、open 时找同网址那页都用它）

  const state = (botId) => {
    const list = pages.get(botId) || []
    const active = list.find((one) => one.active) || null
    send('task:browser-state', { bot: botId, running: hosts.isRunning(botId), url: active?.url || '', title: active?.title || '', takeover: taking?.botId === botId, pages: list })
  }

  function wire(botId) {
    if (wired.has(botId)) return
    wired.add(botId)
    const panel = hosts.panelOf(botId)
    panel.onFrame((frame) => {
      if (viewing !== botId) return
      send('task:browser-frame', { bot: botId, width: frame.width, height: frame.height, jpeg: frame.jpeg })
    })
    panel.onPages((list) => {
      pages.set(botId, cleanPages(list))
      if (viewing === botId) state(botId)
    })
  }

  function release(why) {
    if (!taking) return
    try { rmSync(taking.flag, { force: true }) } catch { /* 删不掉：工具闸等满十分钟自己放行 */ }
    hosts.panelOf(taking.botId).takeover?.(false)
    log('browser-takeover', { on: false, bot: taking.botId, why })
    const was = taking.botId
    taking = null
    if (viewing === was) state(was)
  }

  function view(on, width, ratio, pageWidth) {
    const botId = on ? currentBot() : ''
    if (viewing && viewing !== botId) {
      hosts.panelOf(viewing).view(false)
      if (taking && taking.botId === viewing) release('switch')
    }
    viewing = botId
    // 画面最宽 2560 像素（高分屏上看得清；宿主那头不会比网页本身更宽）
    if (Number(width) > 0) maxWidth = Math.min(2560, Math.max(320, Math.round(Number(width))))
    // 页面传来的只认像样的：比例太扁、太长都夹住，网页宽夹在 400–2560（宿主那头还会再夹一遍）
    if (Number(ratio) > 0) fit.aspect = Math.min(3, Math.max(0.25, Number(ratio)))
    if (Number(pageWidth) > 0) fit.pageWidth = Math.min(2560, Math.max(400, Math.round(Number(pageWidth))))
    if (!botId) return
    wire(botId)
    // 宿主起着才要画面：没起就等它起来（started 事件）再要
    if (hosts.isRunning(botId)) hosts.panelOf(botId).view(true, maxWidth, { ...fit })
    state(botId)
  }

  hosts.onEvent((event) => {
    if (event.type === 'started' && event.botId === viewing) {
      hosts.panelOf(viewing).view(true, maxWidth, { ...fit })
      state(viewing)
    }
    if (event.type === 'exited' && taking?.botId === event.botId) release('exited')
    if (event.type === 'exited' && event.botId === viewing) state(viewing)
  })

  // 人接管：挂上标记，这个 bot 的浏览器工具先等着（用户那段对话、例行单独开的那段都等）
  function takeOver() {
    if (!viewing || !hosts.isRunning(viewing)) return false
    const flag = flagOf(viewing)
    if (!flag) return false
    try {
      mkdirSync(dirname(flag), { recursive: true })
      writeFileSync(flag, '')
    } catch (error) {
      log('browser-takeover-failed', { error: error?.message || '' })
      return false
    }
    taking = { botId: viewing, flag }
    hosts.panelOf(viewing).takeover?.(true)
    count('feature.takeover')
    log('browser-takeover', { on: true, bot: viewing })
    state(viewing)
    return true
  }

  ipcMain.on('task:browser-view', (event, payload) => { if (mine(event)) view(payload?.on === true, payload?.maxWidth, payload?.aspect, payload?.pageWidth) })
  ipcMain.on('task:browser-takeover', (event, payload) => {
    if (!mine(event) || !viewing) return
    if (payload?.on === true) { takeOver(); return }
    const was = taking?.botId || ''
    const hide = payload?.hide === true
    release(hide ? 'hide' : 'hand-back')
    // 人真点了「好了」（不是收面板、换页签）：告诉外面（它在等人登录的话，替人说一句「登好了」）
    if (was && !hide) onHandBack(was)
  })
  // 输入：会引发接管的那几种（按下、滚轮、按键）没在接管也照转——转之前先挂上标记，那一下不吞掉
  ipcMain.on('task:browser-input', (event, payload) => {
    if (!mine(event)) return
    const clean = cleanInput(payload?.event)
    if (!clean) return
    const fresh = !taking || taking.botId !== viewing
    if (fresh && !TAKEOVER_TRIGGERS.has(clean.type)) return
    if (fresh && !takeOver()) return
    hosts.panelOf(viewing).input(clean)
  })
  // 打的字（输入法组好的词也算「你在操作」）
  ipcMain.on('task:browser-text', (event, payload) => {
    if (!mine(event)) return
    const text = typeof payload?.text === 'string' ? payload.text.slice(0, 2000) : ''
    if (!text) return
    if ((!taking || taking.botId !== viewing) && !takeOver()) return
    hosts.panelOf(viewing).text(text)
  })
  // 地址栏回车：先判网址（页面传来的不可信，主进程自己再判一遍），算「你在操作」，先进入再导航
  ipcMain.on('task:browser-navigate', (event, payload) => {
    if (!mine(event) || !viewing) return
    const got = resolveAddress(payload?.text)
    if (!got.ok) return
    if (hosts.isRunning(viewing)) {
      if (!taking || taking.botId !== viewing) takeOver()
      if (taking?.botId === viewing) hosts.panelOf(viewing).navigate(got.url)
      return
    }
    // 宿主没起（闲收了）：起它、新开一页打开，起来了接着算人在操作
    hosts.panelOf(viewing).open(got.url)
    if (typeof hosts.ensure === 'function') hosts.ensure(viewing).then(() => { takeOver() }).catch(() => {})
  })
  // 页签：点哪页切哪页（接管时也切：这是人自己点的）。id 只认现有页面里的
  ipcMain.on('task:browser-activate', (event, payload) => {
    if (!mine(event) || !viewing) return
    const id = Number(payload?.id)
    if (!Number.isInteger(id) || !(pages.get(viewing) || []).some((one) => one.id === id)) return
    hosts.panelOf(viewing).activate(id)
  })
  // 页签上的「×」（12-16 P0：页签关不掉）：关掉那一页。id 只认现有页面里的；接管时也能关（人自己点的）
  ipcMain.on('task:browser-close-tab', (event, payload) => {
    if (!mine(event) || !viewing) return
    const id = Number(payload?.id)
    if (!Number.isInteger(id) || !(pages.get(viewing) || []).some((one) => one.id === id)) return
    hosts.panelOf(viewing).closePage?.(id)
  })
  // 「＋」：新开一页空白页（about:blank 只许这里用）
  ipcMain.on('task:browser-newtab', (event) => {
    if (!mine(event) || !viewing) return
    hosts.panelOf(viewing).open('about:blank')
  })

  // 网页卡点开一个网址：有一页网址相同就切过去，没有就新开一页打开（先过地址栏同一套判断）
  function openUrl(botId, input) {
    if (!botId) return false
    const got = resolveAddress(input)
    if (!got.ok) return false
    wire(botId)
    const hit = (pages.get(botId) || []).find((one) => one.url === got.url)
    if (hit) hosts.panelOf(botId).activate(hit.id)
    else hosts.panelOf(botId).open(got.url)
    return true
  }

  return {
    // 「要登录」卡上点了「我来登录」：直接看现在这个 bot 的画面、人接管（面板那页随后自己跟上）
    take() {
      if (viewing !== currentBot()) view(true, maxWidth)
      return taking?.botId === viewing || takeOver()
    },
    openUrl,
    // 看的那个窗口关了：正在操作就走交还（跟点「好了」一样，替人说一句「登好了」）；没在操作就只停画面
    close() {
      const was = taking?.botId || ''
      release('close')
      if (was) onHandBack(was)
      view(false)
    },
    // 关桌伴：接管标记撤掉，别让下次起来的模型一直等
    stop() { release('quit') },
    // 用户在对话里跟这个伙伴说话了：当他把浏览器交还了（12-16 夜自测 P1：地址栏打过字就算接管，
    // 回对话让它上网查东西，它的浏览器工具悄悄等交还、最长十分钟，任务窗一直「思考中」）。不替人说「登好了」
    free(botId) { if (taking && taking.botId === botId) release('chat') },
    // 窗口最小化 / 藏起来：只停画面（看的哪个 bot、接管都不动）；还原了再要（宿主马上重画一帧）。
    // 12-16 「最小化再点开就卡死」：最小化时画面照样一秒十几帧送过去，页面在后台被节流，还原时堆着的一下子全涌进来
    pause(yes) {
      if (!viewing || !hosts.isRunning(viewing)) return
      hosts.panelOf(viewing).view(!yes, maxWidth, { ...fit })
    },
  }
}
