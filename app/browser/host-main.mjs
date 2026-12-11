// 内置浏览器的宿主进程（每个 bot 一个 Electron 进程）的主进程那一侧。
//
// 两条线：
// 1. 调试管道（给模型用）：这里只 app.commandLine.appendSwitch('remote-debugging-pipe')，
//    Chromium 从 fd 3 读命令、往 fd 4 写回复。主进程再转成 Playwright 能连的地址，这一段在主进程那边。
// 2. 面板线（画面和接管，只有主进程碰得到）：这里用 net.connect 连命名管道，
//    帧和控制消息按 app/browser/frames.mjs 的分包走。
//
// 这个文件只在 Electron 主进程里跑，可以引 electron 和 node:。
// 导入时不做事：调用 runBrowserHost() 才起。
import { app, BrowserWindow, session } from 'electron'
import { existsSync, mkdirSync } from 'node:fs'
import net from 'node:net'
import { join } from 'node:path'
import { createReader, encodeFrame, encodeJson } from './frames.mjs'
import { loadableUrl } from './address.mjs'
import {
  parseHostArgs, toPageXY, frameDelayMs,
  buildPageList, createPagesSender, uniqueFileName,
  MAX_PAGES, DOWNLOAD_MAX_BYTES,
} from './host-args.mjs'

// 一个 bot 一个宿主进程、一个持久 partition
const PARTITION = 'persist:bot'
const WIDTH = 1280
const HEIGHT = 800
// 面板最多 15 帧/秒：同一页两帧之间不少于 66 毫秒
const FRAME_INTERVAL = 66
// 画面质量：面板上的画面不用太清楚
const JPEG_QUALITY = 55

function windowOptions(extra = {}) {
  return {
    width: WIDTH,
    height: HEIGHT,
    show: false,
    webPreferences: {
      partition: PARTITION,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false,
      offscreen: true,
      spellcheck: false,
      // 网页的 alert/confirm/prompt 一律不弹：不让网页借桌伴的名字在桌面上钓鱼
      disableDialogs: true,
      // 离屏渲染在窗口不显示时也要出帧，否则面板黑屏
      paintWhenInitiallyHidden: true,
    },
    ...extra,
  }
}

export async function runBrowserHost({ argv = process.argv, env = process.env } = {}) {
  const args = parseHostArgs(argv)
  if (!args.ok) {
    console.error(`[browser-host] ${args.error}`)
    app.exit(2)
    return
  }

  const pipePath = env.SIDEMATE_PANEL_PIPE
  const token = env.SIDEMATE_PANEL_TOKEN
  // 口令读完立刻从环境里删掉：网页里的脚本、模型都碰不到宿主的环境变量
  for (const key of ['SIDEMATE_PANEL_PIPE', 'SIDEMATE_PANEL_TOKEN']) {
    delete env[key]
    delete process.env[key]
  }
  if (!pipePath || !token) {
    console.error('[browser-host] 缺少面板线的配置')
    app.exit(2)
    return
  }

  mkdirSync(args.profile, { recursive: true })
  app.setPath('userData', args.profile)
  // 调试走管道，不开 TCP 调试端口
  app.commandLine.appendSwitch('remote-debugging-pipe')
  // 同一个 userData 只能起一个宿主
  if (!app.requestSingleInstanceLock()) {
    console.error('[browser-host] 另一个宿主占着这个 profile')
    app.exit(3)
    return
  }
  // Mac 上宿主是第二个 Electron 进程，会在 Dock 里多一个图标
  app.dock?.hide()

  const pages = new Map() // webContents.id → { id, wc, title, url, order }
  let order = 0
  let activeId = null
  let viewOn = false
  let maxWidth = WIDTH
  let socket = null
  let connected = false
  const pending = []
  let paintTarget = null
  let sendTimer = null
  let quitting = false
  const lastShot = new Map() // 页面 id → 最近一帧的宽高（换算坐标用，图不留）
  let pendingFrame = null // 最新一帧（编好的 JPEG），等发
  let lastSendAt = 0
  let takeoverOn = false // 人在接管：当前页锁住，后台页不许抢

  // hello 是第一包：还没连上就先攒着，连上先发 hello 再把攒的补上
  const send = (message) => {
    const packet = encodeJson(message)
    if (connected) socket.write(packet)
    else pending.push(packet)
  }

  // 页面列表：网址和标题都裁短，列表最多 20 个，最多每 250 毫秒发一次。
  // 网页可以把 hash 设成 1.9 MB 再一直改标题，不节流的话主进程一秒能收 1.9 GB。
  const pagesSender = createPagesSender({
    read: () => buildPageList([...pages.values()], activeId),
    send: (pages) => send({ type: 'pages', pages }),
  })
  const sendPages = () => pagesSender.changed()

  const activePage = () => (activeId !== null ? pages.get(activeId) : null) || null

  // 画面只从当前 active 的那一页出：active 换了就换监听
  function setPaintTarget(wc) {
    if (paintTarget && paintTarget.wc === wc) return
    if (paintTarget) {
      paintTarget.wc.off('paint', paintTarget.listener)
      paintTarget = null
    }
    if (!wc) return
    const listener = (_event, _dirty, image) => onPaint(wc, image)
    wc.on('paint', listener)
    paintTarget = { wc, listener }
  }

  function setActive(wc) {
    const nextId = wc ? wc.id : null
    const changedPage = nextId !== activeId
    activeId = nextId
    if (viewOn) {
      setPaintTarget(wc)
      // 换了页就让它马上重画一帧，面板立刻有画面，不会黑着
      wc?.invalidate?.()
    }
    if (changedPage) sendPages()
  }

  // 只有人或者模型明确开出来的那一下（新弹窗）才切当前页。
  // 人在接管的时候锁住不切：后台页一刷新就把面板抢过去，密码可能打进别的页。
  function focusPage(wc) {
    if (!wc || takeoverOn) return
    setActive(wc)
  }

  function pickActive() {
    const left = [...pages.values()].sort((a, b) => b.order - a.order)
    const next = left[0] || null
    setActive(next ? next.wc : null)
  }

  // 只在页面真的画了的时候才编码、才发：
  // paint → 缩放 → 编 JPEG → 记成最新的一帧。
  // 页面不动就没有 paint，也就不用编码（原来每 70 毫秒重编一次，静态页面也一直费 CPU）。
  function onPaint(wc, image) {
    if (!viewOn || !wc || wc.id !== activeId) return
    const size = image.getSize()
    if (!size || !size.width || !size.height) return
    const width = Math.min(maxWidth, size.width)
    const height = Math.max(1, Math.round((size.height * width) / size.width))
    const jpeg = image.resize({ width, height }).toJPEG(JPEG_QUALITY)
    lastShot.set(wc.id, { width, height })
    pendingFrame = { id: wc.id, width, height, jpeg }
    flushFrame()
  }

  // 发帧：同一页两帧之间不少于 FRAME_INTERVAL。
  // 这点时间差里又来了新的一帧，只记下最新的那张，到点发最新的（停下来那一刻的画面不能是旧的）。
  function flushFrame() {
    if (!viewOn || !pendingFrame) return
    // 换了页就把旧页的待发帧丢掉：面板要的是当前这一页的画面
    if (pendingFrame.id !== activeId) { pendingFrame = null; return }
    const wait = frameDelayMs(Date.now(), lastSendAt, FRAME_INTERVAL)
    if (wait > 0) {
      if (!sendTimer) {
        sendTimer = setTimeout(() => { sendTimer = null; flushFrame() }, wait)
      }
      return
    }
    if (!connected) return
    lastSendAt = Date.now()
    const frame = pendingFrame
    pendingFrame = null
    socket.write(encodeFrame({ width: frame.width, height: frame.height, jpeg: frame.jpeg }))
  }

  // 画面上的坐标换回页面坐标
  function toPagePoint(wc, point) {
    const win = BrowserWindow.fromWebContents(wc)
    const [pageWidth, pageHeight] = win ? win.getContentSize() : [WIDTH, HEIGHT]
    const frame = lastShot.get(wc.id) || { width: pageWidth, height: pageHeight }
    return toPageXY(point, { frameWidth: frame.width, frameHeight: frame.height, pageWidth, pageHeight })
  }

  function handleInput(event) {
    const page = activePage()
    if (!page || !event) return
    const payload = { ...event }
    if (typeof payload.x === 'number' && typeof payload.y === 'number') {
      const point = toPagePoint(page.wc, { x: payload.x, y: payload.y })
      payload.x = point.x
      payload.y = point.y
    }
    page.wc.sendInputEvent(payload)
  }

  // 「＋」和地址栏（宿主没起时）开的新页：人自己开的，切过去（接管时也切，这是人开的不是后台抢页）
  function openFromPanel(url) {
    const safe = loadableUrl(url)
    if (!safe || BrowserWindow.getAllWindows().length >= MAX_PAGES) return
    const win = openWindow(safe)
    setActive(win.webContents)
  }

  function handleMessage(message) {
    if (!message || typeof message !== 'object') return
    if (message.type === 'view') {
      viewOn = !!message.on
      if (Number(message.maxWidth) > 0) maxWidth = Number(message.maxWidth)
      if (viewOn) {
        const page = activePage()
        setPaintTarget(page ? page.wc : null)
        // 面板刚打开：让这一页马上重画一帧，面板立刻有画面
        page?.wc.invalidate?.()
        flushFrame()
      } else {
        setPaintTarget(null)
        pendingFrame = null
        if (sendTimer) { clearTimeout(sendTimer); sendTimer = null }
      }
      return
    }
    if (message.type === 'input') {
      handleInput(message.event)
      return
    }
    if (message.type === 'text') {
      const page = activePage()
      if (page) page.wc.insertText(String(message.text ?? ''))
      return
    }
    if (message.type === 'takeover') {
      // 人在接管：当前页锁住
      takeoverOn = !!message.on
      return
    }
    // 人自己点的页签：切过去（接管时也切：这是人主动切的，不是后台抢页）
    if (message.type === 'activate') {
      const page = pages.get(Number(message.id))
      if (page) setActive(page.wc)
      return
    }
    if (message.type === 'open') {
      openFromPanel(String(message.url ?? 'about:blank'))
      return
    }
    // 地址栏回车：在当前页打开（loadURL 失败就是网页自己那个报错页，不往上抛）
    if (message.type === 'navigate') {
      const page = activePage()
      const url = loadableUrl(message.url)
      if (page && url) page.wc.loadURL(url).catch(() => {})
      return
    }
    if (message.type === 'close') {
      app.quit()
    }
  }

  function registerPage(wc) {
    // 离屏渲染的帧率上限 15：页面一直在动时 CPU 跟着它走，面板 10–15 帧就够
    wc.setFrameRate?.(15)
    // target=_blank / window.open：弹窗跟原来一样（离屏、隐藏、同一个 partition），
    // 但同时最多 5 个页面，超了不开新的
    wc.setWindowOpenHandler(() => {
      if (BrowserWindow.getAllWindows().length >= MAX_PAGES) return { action: 'deny' }
      return { action: 'allow', overrideBrowserWindowOptions: windowOptions() }
    })
    const entry = { id: wc.id, wc, title: wc.getTitle() || '', url: wc.getURL() || '', order: ++order }
    pages.set(wc.id, entry)
    wc.on('did-navigate', () => { entry.url = wc.getURL(); sendPages() })
    wc.on('did-navigate-in-page', () => { entry.url = wc.getURL(); sendPages() })
    wc.on('did-finish-load', () => {
      entry.url = wc.getURL()
      entry.title = wc.getTitle()
      // 后台页加载完不抢当前页
      sendPages()
    })
    wc.on('page-title-updated', (_event, title) => { entry.title = title; sendPages() })
    wc.on('destroyed', () => {
      pages.delete(wc.id)
      lastShot.delete(wc.id)
      if (activeId === wc.id) { activeId = null; pickActive() }
      sendPages()
    })
    sendPages()
  }

  // 最后一个窗口被关了就补一个空白页：模型关掉最后一个页签后就再没有页面可用了
  function watchWindow(win) {
    win.on('closed', () => {
      if (quitting) return
      const left = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed())
      if (left.length === 0) openWindow()
    })
  }

  function openWindow(url = 'about:blank') {
    const win = new BrowserWindow(windowOptions())
    const wc = win.webContents
    registerPage(wc)
    // 第一个页面就是当前页
    if (activeId === null) setActive(wc)
    wc.on('did-create-window', (child) => {
      registerPage(child.webContents)
      watchWindow(child)
      // 用户或者模型点出来的那一下：切过去
      focusPage(child.webContents)
      sendPages()
    })
    watchWindow(win)
    win.loadURL(url).catch(() => {})
    return win
  }

  function wireSession(ses) {
    // 摄像头、定位、通知……一律拒
    ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
    ses.setPermissionCheckHandler(() => false)
    // 不让页面读本机文件（file:///…）
    ses.protocol.handle('file', () => new Response('blocked by host', {
      status: 403,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    }))
    ses.on('will-download', (_event, item) => {
      mkdirSync(args.downloads, { recursive: true })
      // 超过 200 MB 直接取消，别把用户硬盘塞满
      if (item.getTotalBytes() > DOWNLOAD_MAX_BYTES) {
        item.cancel()
        return
      }
      // 同名不覆盖：加 (1)、(2) 后缀
      const name = uniqueFileName(item.getFilename(), (one) => existsSync(join(args.downloads, one)))
      const file = join(args.downloads, name)
      item.setSavePath(file)
      item.on('updated', (_ev, state) => {
        // 大小一开始不知道的，收到超过上限就取消
        if (state === 'progressing' && item.getReceivedBytes() > DOWNLOAD_MAX_BYTES) item.cancel()
      })
      // 下载完成是在 done 上，不是 updated 上
      item.on('done', (_ev, state) => {
        if (state === 'completed') send({ type: 'download', name, path: file })
      })
    })
  }

  app.on('before-quit', () => { quitting = true })
  // 窗口全关了也不退：bot 的浏览器一直在
  app.on('window-all-closed', () => {})

  await app.whenReady()

  wireSession(session.fromPartition(PARTITION))
  openWindow('about:blank')

  // 面板线：连不上或者断了，宿主自己收工（主进程不在了，宿主不留着）
  const reader = createReader(
    (message) => { if (message.kind === 'json') handleMessage(message.message) },
    (error) => { console.error(`[browser-host] 面板线乱了：${error.message}`); app.quit() },
  )
  socket = net.connect(pipePath)
  socket.on('connect', () => {
    connected = true
    socket.write(encodeJson({ type: 'hello', token, bot: args.bot }))
    while (pending.length > 0) socket.write(pending.shift())
    flushFrame()
  })
  socket.on('data', (chunk) => reader.push(chunk))
  socket.on('error', (error) => { console.error(`[browser-host] 面板线连不上：${error.message}`); app.quit() })
  socket.on('close', () => { app.quit() })
}
