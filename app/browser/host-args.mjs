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
    }))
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
