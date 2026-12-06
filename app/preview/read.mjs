// 预览窗读文件的几件事（只给主进程用：引 node:；全是异步的，不卡主进程）：
// 文字类的读成字（认编码、按类型的上限、空文件单说）、网页里的本地图片读出来内联、PDF 数页数、渲出来的临时图用完删掉。

import { createReadStream } from 'node:fs'
import { open, readFile, rm, stat } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import { CSV_HEAD, extOf, mdImagePath, textLimit } from './model.mjs'
import { mdImageReal } from './real.mjs'
import { decodeText } from './text.mjs'

// 读成字（txt / md / html / csv）：认编码（./text.mjs 的 decodeText）；
// 回 { ok: true, text, encoding, size, partial } 或 { ok: false, code, size?, limit? }：
// 文件没了 missing、空文件 empty、超过这种类型的上限 too-large（带大小和上限，界面上说清楚）。
// csv 不设上限：太大的只读开头一截（partial），页面只排前几千行
export async function readTextFile(path, kind) {
  let info
  try {
    info = await stat(path)
  } catch {
    return { ok: false, code: 'missing' }
  }
  if (!info.isFile()) return { ok: false, code: 'unsupported' }
  if (info.size === 0) return { ok: false, code: 'empty' }
  const limit = textLimit(kind)
  if (info.size > limit) return { ok: false, code: 'too-large', size: info.size, limit }
  try {
    if (kind === 'csv' && info.size > CSV_HEAD) {
      const handle = await open(path, 'r')
      try {
        const buffer = Buffer.alloc(CSV_HEAD)
        const { bytesRead } = await handle.read(buffer, 0, CSV_HEAD, 0)
        return { ok: true, ...decodeText(buffer.subarray(0, bytesRead), { partial: true }), size: info.size, partial: true }
      } finally {
        await handle.close()
      }
    }
    return { ok: true, ...decodeText(await readFile(path)), size: info.size, partial: false }
  } catch {
    return { ok: false, code: 'unreadable' }
  }
}

// 网页里的本地图片：网页用 srcdoc 装、CSP 只放 img-src data:，<img src="图.png"> 原来一律不显示。
// 组 srcdoc 前把 <img> 的 src（相对路径、file:/// 地址）按网页所在文件夹算，过 md 图片同一套放行规矩
// （model.mjs 的 mdImagePath、./real.mjs 的 mdImageReal），放行的读出来改成 data: 内联；网上的、不放行的、超上限的原样留着，CSP 照旧挡住。
// 上限按 srcdoc 里实际多出来的算（同一张出现几次算几次）：每张 5 MB、合计 20 MB、最多 50 处——
// base64 以后约 27 MB，加上最大 10 MB 的网页本身，走一趟 IPC、装进 iframe 还是一两秒内的事；模型做的看板里的图一般几百 KB。
// shortcut: 只管 <img src>；CSS 里的 url()、srcset、<picture> 的 <source>、src 里的 HTML 实体（&amp;）都不管，用户碰上了再照同一套规矩加
export const WEB_IMAGE_MAX = 5 * 1024 * 1024
export const WEB_IMAGES_TOTAL = 20 * 1024 * 1024
export const WEB_IMAGES_COUNT = 50
const IMG_SRC = /(<img\b[^>]*?\ssrc\s*=\s*)("[^"]*"|'[^']*'|[^\s"'>]+)/gi
const MIME = new Map([['png', 'image/png'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'], ['gif', 'image/gif'], ['webp', 'image/webp'], ['bmp', 'image/bmp'], ['svg', 'image/svg+xml']])

export async function inlineWebImages(taskFolder, doc, html) {
  const src = String(html ?? '')
  let out = ''
  let last = 0
  let used = 0
  let count = 0
  for (const hit of src.matchAll(IMG_SRC)) {
    if (count >= WEB_IMAGES_COUNT) break
    const value = hit[2]
    const image = await localImage(taskFolder, doc, /^["']/.test(value) ? value.slice(1, -1) : value, Math.min(WEB_IMAGE_MAX, WEB_IMAGES_TOTAL - used))
    if (!image) continue
    used += image.bytes.length
    count += 1
    const at = hit.index + hit[1].length
    out += `${src.slice(last, at)}"data:${image.type};base64,${image.bytes.toString('base64')}"`
    last = at + value.length
  }
  return out + src.slice(last)
}

// 一处 src 指的本地图片：放行、又不超过 room 个字节才读出来，别的给 null。
// file:///C:/… 去掉协议头当绝对路径算；别的协议头（https:、data:、file://服务器/…）mdImagePath 一律不认
async function localImage(taskFolder, doc, url, room) {
  const target = mdImagePath(taskFolder, doc, url.trim().replace(/^file:\/\/\/(?=[a-z]:)/i, ''))
  if (target === '') return null
  const real = await mdImageReal(taskFolder, target)
  if (real === '') return null
  try {
    if ((await stat(real)).size > room) return null
    const bytes = await readFile(real)
    return bytes.length > room ? null : { bytes, type: MIME.get(extOf(real)) }
  } catch {
    return null
  }
}

// PDF 有几页（套件渲不出来、退回 PDF 查看器时底条上写「共 N 页」用）：一块一块地读、数页对象，
// 不再整份同步读进主进程（几百 MB 的加密扫描件会让所有窗口一起停一下）；太大的不数（当不知道）
const PAGE_OBJECT = /\/Type\s*\/Page[^s]/g
export async function pdfPageCount(path, { max = 200 * 1024 * 1024 } = {}) {
  try {
    if ((await stat(path)).size > max) return 0
    let count = 0
    let carry = ''
    for await (const chunk of createReadStream(path, { encoding: 'latin1', highWaterMark: 1024 * 1024 })) {
      const text = carry + chunk
      PAGE_OBJECT.lastIndex = 0
      for (let hit = PAGE_OBJECT.exec(text); hit; hit = PAGE_OBJECT.exec(text)) {
        // 整个落在上一块留下的尾巴里的，上一块已经数过
        if (hit.index + hit[0].length > carry.length) count += 1
      }
      carry = text.slice(-32)
    }
    return count
  } catch {
    return 0
  }
}

// 预览渲出来的图放在 sidemate-preview-XXXXXX 目录里（app/dsh/steer-plugin.mjs 的预览方法每渲一次建一个）。
// 预览窗记下自己用过哪些目录：换一份看（新的一份渲出来之前）、窗口关掉时删掉
// （原来从来不删，测了 45 分钟攒下 290 MB；桌伴被强关时留下的由 app/dsh/temp-sweep.mjs 起来时收）。
// 只认这个名字的目录，别的路径一律不删
const PREVIEW_DIR = /^sidemate-preview-[A-Za-z0-9]{6}$/

export function createTempDirs(remove = (dir) => rm(dir, { recursive: true, force: true })) {
  const dirs = new Set()
  return {
    // 渲出来的这几张图在哪个目录：记下来
    track(images) {
      for (const one of Array.isArray(images) ? images : []) {
        const dir = dirname(String(one?.file ?? ''))
        if (PREVIEW_DIR.test(basename(dir))) dirs.add(dir)
      }
    },
    // 记下的全删掉（删不掉的不管，下次桌伴起来时收）
    async clear() {
      const all = [...dirs]
      dirs.clear()
      await Promise.all(all.map((dir) => Promise.resolve().then(() => remove(dir)).catch(() => {})))
      return all
    },
    size: () => dirs.size,
  }
}
