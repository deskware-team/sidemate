// 浏览器宿主启动参数和坐标换算。这两个都是纯函数：不引 electron，好测。
//
// 宿主是桌伴自己再起的第二个 Electron 进程：
//   <可执行文件> [<app 入口>] --browser-host --bot <botId> --profile <目录> --downloads <目录>
// 参数不合格就在起 Electron 之前退出（退出码 2），别让一个半残的浏览器跑起来。

import { t } from '../copy/copy.mjs'

// botId 只能是小写字母、数字、连字符：它会拼进文件夹名和界面上显示
const BOT_ID = /^[a-z0-9-]+$/

function readFlag(argv, name) {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === name) return argv[i + 1] ?? ''
    if (arg.startsWith(`${name}=`)) return arg.slice(name.length + 1)
  }
  return ''
}

// 解出宿主要用的三样东西。缺参数或 botId 不合法就返回 { ok: false, error }，
// 由调用方（host-main.mjs）决定怎么退。
export function parseHostArgs(argv = []) {
  const bot = readFlag(argv, '--bot')
  const profile = readFlag(argv, '--profile')
  const downloads = readFlag(argv, '--downloads')

  const missing = []
  if (!bot) missing.push('--bot')
  if (!profile) missing.push('--profile')
  if (!downloads) missing.push('--downloads')
  if (missing.length > 0) return { ok: false, error: t('browserHost.missingArgs', { list: missing.join(' ') }) }
  if (!BOT_ID.test(bot)) return { ok: false, error: t('browserHost.badBotId', { bot }) }

  return { ok: true, bot, profile, downloads }
}

// 页面列表发出去之前先过几道尺子。网页能把网址和标题弄得很大很小都有，
// 列表太大就把主进程卡住，所以这里定死上限。
// 网址最多 2048 个字符、标题最多 200 个字符、列表最多 20 个页面。
export const MAX_URL_CHARS = 2048
export const MAX_TITLE_CHARS = 200
export const MAX_LIST_PAGES = 20
// 同时最多 5 个页面，超了不再开新的
export const MAX_PAGES = 5

// 页面窗口多大（12-16 P0）：
// - 高跟着浏览器窗口里看画面那一块的高宽比走，画面正好填满、不留白边（原来固定 1280×800，窗口比例不一样左右各空一大块）；
// - 宽是「网页按多宽排」：窗口那边按画面区的宽 ÷ 缩放算好送来（100% 就是实际大小，125% 网页按窄一些排、看着变大）。
//   不用浏览器自己的缩放（setZoomFactor）：模型用 Playwright 点网页时会点歪；改排版宽度它照常。
// 宽夹在 400–2560、高夹在 360–2400；没给宽用 1280；比例不像样回 null（不改）
export const PAGE_MIN_WIDTH = 400
export const PAGE_MAX_WIDTH = 2560
export const PAGE_MIN_HEIGHT = 360
export const PAGE_MAX_HEIGHT = 2400
export function pageSizeFor(aspect, width) {
  const a = Number(aspect)
  if (!Number.isFinite(a) || a <= 0) return null
  const given = Number(width)
  let w = Number.isFinite(given) && given > 0 ? Math.max(PAGE_MIN_WIDTH, Math.min(PAGE_MAX_WIDTH, Math.round(given))) : 1280
  let h = Math.round(w * a)
  // 高被夹住时宽按比例跟着变（等于实际缩放小一点），比例不变、画面照样填满（12-16 x17 P2：原来只夹高，矮窗放大到 200% 左右出白边）
  if (h < PAGE_MIN_HEIGHT) { h = PAGE_MIN_HEIGHT; w = Math.min(PAGE_MAX_WIDTH, Math.round(h / a)) }
  if (h > PAGE_MAX_HEIGHT) { h = PAGE_MAX_HEIGHT; w = Math.max(PAGE_MIN_WIDTH, Math.round(h / a)) }
  return { width: w, height: h }
}

// 关掉当前页以后切到哪一页（照 Chrome）：页签按打开先后排，切到它右边那一页，右边没有就左边那一页（12-16 x17 P2：原来跳到最后打开的）
export function nextAfterClose(orders, closed) {
  const list = [...orders].filter(Number.isFinite).sort((x, y) => x - y)
  return list.find((one) => one > closed) ?? list[list.length - 1] ?? null
}
// 页面列表的发送节流：最多每 250 毫秒一次
export const PAGES_INTERVAL_MS = 250
// 单个下载最大 200 MB，超了直接取消
export const DOWNLOAD_MAX_BYTES = 200 * 1024 * 1024

// 裁短：超长的截掉后面那截
export function clampText(text, max) {
  const s = String(text ?? '')
  return s.length > max ? s.slice(0, max) : s
}

// 页面列表：按开的顺序排好，网址和标题裁短，最多 20 个
export function buildPageList(entries, activeId) {
  return [...entries]
    .sort((a, b) => a.order - b.order)
    .slice(0, MAX_LIST_PAGES)
    .map((p) => ({
      id: p.id,
      url: clampText(p.url, MAX_URL_CHARS),
      title: clampText(p.title, MAX_TITLE_CHARS),
      active: p.id === activeId,
      // 正在加载（12-16 P0：地址栏回车以后什么动静都没有）：页签上一个跳动的小点、地址栏底下一条细线
      loading: p.loading === true,
      // 打不开（loadErrorText 那句）：浏览器窗口画面上写出来
      error: clampText(p.error, MAX_TITLE_CHARS),
    }))
}

// 网页打不开时画面上那句（did-fail-load 的错误码 → 人话）。-3 是被新的跳转打断，不算打不开，回空串
export function loadErrorText(code, url = '') {
  const n = Number(code)
  if (!Number.isFinite(n) || n === -3 || n === 0) return ''
  let host = ''
  try { host = new URL(String(url)).host } catch { host = '' }
  host = host || String(url || '').slice(0, 80)
  let why
  if (n === -105 || n === -137) why = t('browserHost.whyNotFound')
  else if (n === -106) why = t('browserHost.whyOffline')
  else if (n === -7 || n === -118) why = t('browserHost.whyTimeout')
  else if (n === -100 || n === -101 || n === -102 || n === -104 || n === -109 || n === -324) why = t('browserHost.whyRefused')
  else if (n <= -200 && n > -300) why = t('browserHost.whyCert')
  else why = t('browserHost.whyOther', { code: n })
  return t('browserHost.loadFailed', { host, why })
}

// 页面列表怎么发：内容没变不发；变了最多每 intervalMs 毫秒发一次，
// 最后那一次一定要发出去（尾沿：停下来那一刻的状态不能丢）。
export function createPagesSender({ read, send, intervalMs = PAGES_INTERVAL_MS, now = () => Date.now() }) {
  let lastKey = null
  let lastAt = 0
  let pending = false
  let timer = null

  const fire = () => {
    // 先把等着的那个收掉：不然它等会儿又发一次，发送间隔就不准了
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    if (!pending) return
    pending = false
    lastAt = now()
    const pages = read()
    const key = JSON.stringify(pages)
    if (key === lastKey) return // 内容没变，不发
    lastKey = key
    send(pages)
  }

  return {
    // 有变化了就调用它：能马上发就马上发，否则等一会儿（最多 intervalMs 一次）
    changed() {
      pending = true
      const wait = intervalMs - (now() - lastAt)
      if (wait <= 0) {
        fire()
        return
      }
      if (timer === null) timer = setTimeout(fire, wait)
    },
    // 收尾：把最后那一次发出去
    flush() {
      fire()
    },
    stop() {
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      pending = false
    },
  }
}

// 同名不覆盖：a.txt → a (1).txt → a (2).txt
export function uniqueFileName(filename, exists = () => false) {
  const name = String(filename ?? '')
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot) : ''
  let out = name
  let n = 1
  while (exists(out)) {
    out = `${stem} (${n})${ext}`
    n += 1
  }
  return out
}

// 面板画面是缩过的：画面上一个点要换算回页面上的坐标。
// 画面宽 960、页面宽 1280 时，画面上 (286, 93) 是页面上的 (381, 124)。
// 发画面帧的节流：同一页两帧之间不少于 interval 毫秒。
// 刚发过一帧就返回还要等多少毫秒；不用等了返回 0。
export function frameDelayMs(now, lastSentAt, interval) {
  return Math.max(0, interval - (now - lastSentAt))
}

export function toPageXY(point, { frameWidth, frameHeight, pageWidth, pageHeight }) {
  const sx = frameWidth > 0 ? pageWidth / frameWidth : 1
  const sy = frameHeight > 0 ? pageHeight / frameHeight : 1
  return {
    x: Math.round((Number(point.x) || 0) * sx),
    y: Math.round((Number(point.y) || 0) * sy),
  }
}
