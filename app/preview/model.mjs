// 预览窗的纯函数：扩展名 → 类型、文本照不照 Markdown 排、文件列表分组、每一行的说明、网页的 srcdoc、
// 分页文档往后要页、路径放不放行（含 md 里的图片）。
// 页面和主进程都用这个文件：不引 node:，也不引 electron（页面的 CSP 只放行自己目录下的脚本）。

import { t } from '../copy/copy.mjs'

// 能运行的程序和脚本（扩展名，小写、不带点）：预览里不给「打开」，也不劝用户用电脑上的程序打开；
// 主进程的 openWithSystem 也拒。双击就会跑起来的那些都算：程序、安装包、批处理、PowerShell、
// Windows 脚本宿主（.js .vbs .wsf …）、HTML 应用、快捷方式（.lnk .url 能指到任何程序）、注册表文件、控制面板项等。
// 任务窗的成品卡也用这一份（app/task 那边引 EXECUTABLE_EXTENSIONS 或 isExecutable）
export const EXECUTABLE_EXTENSIONS = Object.freeze([
  'exe', 'com', 'scr', 'pif', 'cpl', 'msi', 'msp', 'mst', 'msix', 'appx', 'appref-ms', 'application', 'gadget',
  'bat', 'cmd', 'ps1', 'psm1', 'psd1', 'ps1xml', 'psc1',
  'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh', 'ws', 'wsc', 'sct', 'hta', 'jar',
  'lnk', 'url', 'scf', 'reg', 'inf', 'msc', 'chm', 'settingcontent-ms',
])

// 扩展名 → 类型（Map 不用对象，免得 'constructor' 这种撞上）
const BY_EXT = new Map([
  ['doc', 'word'], ['docx', 'word'],
  ['ppt', 'ppt'], ['pptx', 'ppt'],
  ['xls', 'excel'], ['xlsx', 'excel'],
  ['csv', 'csv'],
  ['pdf', 'pdf'],
  ['png', 'image'], ['jpg', 'image'], ['jpeg', 'image'], ['gif', 'image'], ['webp', 'image'], ['bmp', 'image'], ['svg', 'image'],
  ['heic', 'heic'], ['heif', 'heic'],
  ['html', 'web'], ['htm', 'web'],
  ['txt', 'text'], ['md', 'text'],
  ['zip', 'zip'],
  ...EXECUTABLE_EXTENSIONS.map((one) => [one, 'program']),
])

// 类型名（界面上的那一个词）
export function kindName(kind) {
  if (kind === 'word') return t('preview.kindWord')
  if (kind === 'ppt') return t('preview.kindPpt')
  if (kind === 'excel') return t('preview.kindExcel')
  if (kind === 'csv') return t('preview.kindCsv')
  if (kind === 'pdf') return t('preview.kindPdf')
  if (kind === 'image' || kind === 'heic') return t('preview.kindImage')
  if (kind === 'web') return t('preview.kindWeb')
  if (kind === 'text') return t('preview.kindText')
  if (kind === 'zip') return t('preview.kindZip')
  if (kind === 'program') return t('preview.kindProgram')
  return t('preview.kindFile')
}

// 类型块上的那一个字（或几个字母）。认不出来的和程序写扩展名本身（最多 4 个字母），没有扩展名写「?」，
// 不再一律写「文」（看着像文本文件）
export function kindBadge(kind, name = '') {
  if (kind === 'word') return 'W'
  if (kind === 'ppt') return 'P'
  if (kind === 'excel') return 'X'
  if (kind === 'csv') return 'CSV'
  if (kind === 'pdf') return 'PDF'
  if (kind === 'image') return t('preview.badgeImage')
  if (kind === 'heic') return 'HEIC'
  if (kind === 'web') return 'HTML'
  if (kind === 'text') return t('preview.badgeText')
  if (kind === 'zip') return 'ZIP'
  const ext = extOf(name)
  return ext === '' ? '?' : ext.slice(0, 4).toUpperCase()
}

// 扩展名（小写，不带点）；没有就是 ''
export function extOf(name) {
  const text = String(name ?? '').replace(/^.*[\\/]/, '')
  const dot = text.lastIndexOf('.')
  return dot > 0 ? text.slice(dot + 1).toLowerCase() : ''
}

// 扩展名 → 类型；认不出来的算「文件」
export function kindOf(name) {
  return BY_EXT.get(extOf(name)) || 'file'
}

// 是不是能运行的程序或脚本（见 EXECUTABLE_EXTENSIONS）
export function isExecutable(name) {
  return EXECUTABLE_EXTENSIONS.includes(extOf(name))
}

// 文字类的几种读多大：txt / md 2 MB，网页单独放宽到 10 MB（模型做的看板常把数据内嵌在 html 里）；
// csv 不设上限——只读开头这么多，排出前几千行（再多也只显示前几千行）
export const TEXT_LIMIT = 2 * 1024 * 1024
export const WEB_LIMIT = 10 * 1024 * 1024
export const CSV_HEAD = 4 * 1024 * 1024
export function textLimit(kind) {
  if (kind === 'web') return WEB_LIMIT
  if (kind === 'csv') return Infinity
  return TEXT_LIMIT
}

// md 最多多少个字照 Markdown 排，再长就原样摆。markdownEl 是一口气同步建完所有节点再排版，
// 这段时间窗口是卡住的。实测（预览窗里，表格、列表很多的 md）：3.4 万字 0.14 秒、13 万字 0.24 秒、
// 34 万字 0.6 秒、67 万字 1.1 秒、135 万字（2 MB）2.1 秒，大半花在排版上；同一份 2 MB 原样摆 0.33 秒。
// 所以 20 万字（实测 19.9 万字点开 0.4–0.5 秒）以上就原样摆。
// 解析本身不再是平方级的（app/task/inline.mjs 找公式、app/task/markdown.mjs 找链接和去网址尾巴都改成整段只扫一遍，
// 20 万字的最坏写法一行也在 40 毫秒内），所以不用再按行内符号估了，只看字数
export const MAX_MARKDOWN = 200000

// 读出来的文字去掉开头的 BOM（记事本存的 UTF-8 常带一个）：不去掉，md 第一行的「# 标题」认不出来，原样露出井号
export function stripBom(text) {
  const src = String(text ?? '')
  return src.charCodeAt(0) === 0xfeff ? src.slice(1) : src
}

// 文本按什么样子摆：.md 照 Markdown 排（'markdown'，跟任务窗的回话一个样），.txt 和别的原样摆（'text'）；
// md 太长（见 MAX_MARKDOWN）也原样摆
export function textView(name, text = '') {
  if (extOf(name) !== 'md') return 'text'
  return String(text ?? '').length > MAX_MARKDOWN ? 'text' : 'markdown'
}

// 文件列表分组：成品（任务文件夹根上）和材料（received 里的）。
// 目录和 . 开头的文件不进名单（这条名单只列文件）
export function groupFiles(entries) {
  const done = []
  const material = []
  for (const one of entries || []) {
    if (!one || typeof one.name !== 'string' || one.name === '') continue
    if (one.name.startsWith('.')) continue
    if (one.material === true) material.push(one)
    else done.push(one)
  }
  return { done, material }
}

// 这个对话有没有东西可看：成品或材料有一份就算（跟左栏同一套）
export function hasFiles(groups) {
  return (groups?.done || []).length + (groups?.material || []).length > 0
}

// 挑一份看：成品里最新的那份（mtime 最大的）；没有成品就挑第一份材料
export function pickFile(groups) {
  const done = groups?.done || []
  if (done.length > 0) {
    let best = done[0]
    for (const one of done.slice(1)) {
      if (Number(one?.mtime || 0) > Number(best?.mtime || 0)) best = one
    }
    return best
  }
  return (groups?.material || [])[0] || null
}

// 按文件夹打开预览窗时挑哪一份：从左栏那份清单（按真实路径核过）里挑，规矩同 pickFile；
// 标了「文件已移动或删除」的看不了，不挑。一份都挑不到给 null（跟文件夹里没东西一样处理）
export function pickViewable(groups) {
  const material = (groups?.material || []).filter((one) => one?.missing !== true)
  return pickFile({ done: groups?.done || [], material })
}

// 顶栏那个「预览」按钮：这次对话有成品或材料才显示
export function previewShown(preview) {
  return Boolean(preview) && Number(preview.count) > 0
}

// 左栏两组各有几个文件，以及两组之间要不要画那条线（只有一组时不画）
// showDone / showMaterial：一组没有文件就整组藏起来（标题、个数、列表都不显示）
export function groupMeta(groups) {
  const done = (groups?.done || []).length
  const material = (groups?.material || []).length
  return {
    done,
    material,
    divider: done > 0 && material > 0,
    showDone: done > 0,
    showMaterial: material > 0,
  }
}

// 左栏每一行下面那行说明：成品写类型，材料写「类型 · 你给的」；副本清掉了、原文件也不在了的写「类型 · 文件已移动或删除」
export function rowNote(kind, material, missing) {
  if (missing === true) return t('preview.noteMissing', { kind: kindName(kind) })
  if (material === true) return t('preview.noteMaterial', { kind: kindName(kind) })
  return kindName(kind)
}

// 左栏每一行的悬停提示（系统自带的那种）：名字和说明太长时行里截成「…」，这里给全的，一行名字一行说明
export function rowTitle(name, note) {
  return [String(name ?? ''), String(note ?? '')].filter((one) => one !== '').join('\n')
}

// 上条下面那行说明：知道页数写页数，知道表数写表数，都不知道就只写「只读」
export function headNote(kind, info = {}) {
  const name = kindName(kind)
  const pages = Number(info.pages) || 0
  const sheets = Number(info.sheets) || 0
  if (pages > 0) return t('preview.notePages', { kind: name, n: pages })
  if (sheets > 0) return t('preview.noteSheets', { kind: name, n: sheets })
  return t('preview.noteReadonly', { kind: name })
}

// 文件大小写成「10 MB」「512 KB」（界面上说「文件太大（…）」用）
export function formatSize(bytes) {
  const n = Math.max(0, Number(bytes) || 0)
  if (n >= 1024 * 1024) return `${Math.round((n / 1024 / 1024) * 10) / 10} MB`
  if (n >= 1024) return `${Math.round(n / 1024)} KB`
  return `${n} B`
}

// 看不了的那一块：说明按看不了的原因分开说（info 里带着大小、上限、扩展名这些）：
// 太大（写大小和上限）、表太大、这种格式看不了（写扩展名）、空文件、能运行的程序、iPhone 照片、文件没了、服务没好、转坏了
export function cannotNote(code, info = {}) {
  if (code === 'missing') return t('preview.cannotMissing')
  if (code === 'unavailable') return t('preview.cannotUnavailable')
  if (code === 'empty') return t('preview.cannotEmpty')
  if (code === 'program') return t('preview.cannotProgram')
  if (code === 'heic') return t('preview.cannotHeic')
  if (code === 'too-large') {
    if (Number(info.size) > 0 && Number(info.limit) > 0) {
      return t('preview.cannotTooBig', { size: formatSize(info.size), limit: formatSize(info.limit) })
    }
    return info.kind === 'excel' ? t('preview.cannotSheetTooBig') : t('preview.cannotOutputTooBig')
  }
  if (code === 'format') {
    const ext = String(info.ext ?? '')
    return ext === '' ? t('preview.cannotNoExt') : t('preview.cannotFormat', { ext: ext.toUpperCase() })
  }
  if (code === 'unsupported') return t('preview.cannotUnsupported')
  return t('preview.cannotFailed')
}

// 看不了的那一块要不要「用电脑上的程序打开」那个钮：文件没了（开不了）、能运行的程序（不劝用户打开）不给
export function cannotOpens(code) {
  return code !== 'missing' && code !== 'program'
}

// 网页的 srcdoc：最前面加一行 CSP，里面的脚本和外链都锁住；
// <meta http-equiv="refresh"> 去掉（跳到外网会被挡成一块白，跳回来也回不来）
export function srcdocFor(html) {
  const csp = "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'\">"
  const body = String(html ?? '').replace(/<meta\b[^>]*http-equiv\s*=\s*["']?refresh["']?[^>]*>/gi, '')
  return `${csp}\n${body}`
}

// 左栏的名字太长时截中间、留结尾（「关于二〇二六…（终稿）.docx」：区分版本的字常在最后）。
// 拆成两截：前一截可以省略成「…」，后一截一直显示——扩展名加前面几个字；
// 结尾是括号里的一段（（终稿）、(v2)、【定稿】）就把这一段整个留下
export function nameParts(name) {
  const text = String(name ?? '')
  const ext = extOf(text)
  const stemEnd = ext === '' ? text.length : text.length - ext.length - 1
  const stem = text.slice(0, stemEnd)
  const bracket = /[（(【\[〔][^（(【\[〔）)】\]〕]{1,12}[）)】\]〕]$/.exec(stem)
  const keep = bracket ? bracket[0].length : Math.min(4, stem.length)
  const cut = Math.max(0, stemEnd - keep)
  if (cut === 0 || text.length <= 12) return { head: text, tail: '' }
  return { head: text.slice(0, cut), tail: text.slice(cut) }
}

// 成品按时间倒序（模型刚做好的那份在最上面）；材料照旧（按收下的顺序）
export function sortGroups(groups) {
  const done = [...(groups?.done || [])].sort((a, b) => Number(b?.mtime || 0) - Number(a?.mtime || 0))
  return { done, material: [...(groups?.material || [])] }
}

// ───────── 缩放和分页（页面上和主进程都用这几条）
//
// 缩放档位：手动缩放就落在这几档上（图片和 Excel 也能放到 200%）
export const ZOOM_STEPS = [50, 75, 100, 125, 150, 200]
// 适应宽度时减掉的内边距：画布左右各 16；Excel 的图外面还套一层 12 的白边
export const FIT_PADDING = 32
export const FIT_PADDING_SHEET = 56
// 分页文档最多显示多少页（再多就用电脑上的程序打开）
export const MAX_PAGES = 30
// 先要第几页（马上能看的那一页；总页数这时才知道）
export const FIRST_PAGES = 1
// 往后一批要几页：一页一页要，渲好一页就摆一页（原来一次要 19 页：Word、PPT 转一大批要等很久，
// 中间什么都看不见，转失败了后面的页全没了）。插件一次最多 20 张，一页一次在上限里
export const PAGE_BATCH = 1
// 屏幕上真正需要的 dpi 超过这个数，才值得按 300 dpi 重渲
export const SCREEN_DPI_BASE = 200

// 把百分数夹在能算的范围里。下限给适应宽度让路：8000 像素宽的图要缩到 7% 才放得进画布，
// 原来夹在 10%，适应宽度时右边被切掉一块
export function clampPercent(value) {
  const one = Number(value)
  if (!Number.isFinite(one)) return 100
  return Math.max(1, Math.min(400, Math.round(one)))
}

// Excel 的表适应宽度缩到这么小就没法读了（40 列的表适应宽度只有 21%）：
// 这时一进来按 100% 看，横着滚，「适应宽度」那个钮还在
export const SHEET_READABLE = 60
export function sheetStartZoom(fit) {
  return Number(fit) < SHEET_READABLE ? { mode: 'step', value: 100 } : { mode: 'fit', value: 100 }
}

// 大表按行一段一段渲（套件只认 sheet + range，见 ./xlsx.mjs）：第一段 195 行（200 dpi 下正好一张图，第一眼快），
// 往后每段 585 行（三张图），最多渲到第 2000 行，再多写「表太大，这里只显示前 2000 行」
export const SHEET_FIRST_ROWS = 195
export const SHEET_BATCH_ROWS = 585
export const MAX_SHEET_ROWS = 2000
export function sheetRanges(cols, rows, { first = SHEET_FIRST_ROWS, size = SHEET_BATCH_ROWS, max = MAX_SHEET_ROWS } = {}) {
  const last = columnLetters(cols)
  const total = Math.min(Math.floor(Number(rows)) || 0, max)
  if (last === '' || total < 1) return []
  const out = []
  let from = 1
  let step = first
  while (from <= total) {
    const to = Math.min(from + step - 1, total)
    out.push(`A${from}:${last}${to}`)
    from = to + 1
    step = size
  }
  return out
}

// 列号 → 列名（1 → A，27 → AA）
function columnLetters(number) {
  let out = ''
  for (let n = Math.floor(Number(number) || 0); n > 0; n = Math.floor((n - 1) / 26)) out = String.fromCharCode(65 + ((n - 1) % 26)) + out
  return out
}

// 适应宽度：页宽撑满画布（减去左右各 16 的内边距）。
// max 是这条看法的上限：图片和 Excel 不放大（最多 100%），分页文档可以超过 100%。
export function fitPercent(naturalWidth, canvasWidth, { padding = FIT_PADDING, max = 400 } = {}) {
  const width = Number(naturalWidth)
  const space = Number(canvasWidth)
  if (!(width > 0) || !(space > padding)) return 100
  // 往下取整：往上取整会宽出几个像素，正好放不进
  return clampPercent(Math.floor(Math.min(((space - padding) / width) * 100, max) + 1e-9))
}

// 一张图在 100% 时占多大（CSS 像素）：100% = 真实大小，
// 所以图像素 × 96 / dpi；dpi 不知道（0）就按像素本身。
export function cssSize(width, height, dpi) {
  const w = Number(width) || 0
  const h = Number(height) || 0
  const d = Number(dpi) || 0
  if (!(d > 0)) return { width: w, height: h }
  return { width: Math.round((w * 96) / d), height: Math.round((h * 96) / d) }
}

// 屏幕上真正需要的 dpi：百分数 × 屏幕倍率 × 96；超过 200 才按 300 dpi 重渲
export function needsHighDpi(percent, devicePixelRatio = 1) {
  const one = Number(percent)
  const ratio = Number(devicePixelRatio) || 1
  if (!Number.isFinite(one)) return false
  return (one / 100) * ratio * 96 > SCREEN_DPI_BASE
}

// 缩放一档：dir 是 1（放大）或 -1（缩小）；到头了返回 null
export function zoomStep(percent, dir, steps = ZOOM_STEPS) {
  const one = Number(percent)
  if (dir > 0) {
    for (const step of steps) if (step > one) return step
    return null
  }
  for (let at = steps.length - 1; at >= 0; at -= 1) if (steps[at] < one) return steps[at]
  return null
}

// 分批要页：先要前 first 页，往后每批 size 页，最多要 max 页
export function pageBatches(total, { first = FIRST_PAGES, size = PAGE_BATCH, max = MAX_PAGES } = {}) {
  const all = Math.max(0, Math.min(Math.floor(Number(total)) || 0, max))
  const out = []
  const head = Math.min(Math.max(0, first), all)
  if (head > 0) out.push(pageRange(1, head))
  let from = head + 1
  while (from <= all) {
    const to = Math.min(from + Math.max(1, size) - 1, all)
    out.push(pageRange(from, to))
    from = to + 1
  }
  return out
}

// 从 from 到 to 的页号（含两头）
export function pageRange(from, to) {
  const out = []
  for (let one = Math.max(1, from); one <= to; one += 1) out.push(one)
  return out
}

// 分页文档的后几页：一批一批往后要（同一时间只要一批），要到了交给 put 接在后面。
// fetchPages(path, pages) 返回 { ok, images }。start 换一份看、stop 收掉以后，上一份还在路上的那一批
// 回来了直接扔掉，也不再占着「正在要」：新那份马上从自己的第一批要起
// （原来上一份的批次还没回来就换到另一份，新那份一直停在第 1 页）。
// 一批要不到（回包不对、抛错）：交给 onFail（那一页写「没加载出来」给个重试），后面的照常往后要——
// 原来一批失败就整份停下，后面的页一直空着也不说
export function createPager(fetchPages) {
  let round = 0
  let pending = []
  // 正在要的那一批是第几轮的（-1：没在要）
  let busy = -1
  let target = ''
  let put = () => {}
  let fail = () => {}
  async function next() {
    if (busy === round || pending.length === 0) return
    const mine = round
    const batch = pending.shift()
    busy = mine
    let back = null
    try { back = await fetchPages(target, batch) } catch { back = null }
    // 换了一份：这一批不要了；「正在要」现在归新那份管，这里不碰
    if (mine !== round) return
    busy = -1
    if (!back || back.ok !== true) fail(batch)
    else put(back.images || [])
    await next()
  }
  return {
    start(path, batches, onImages, onFail) {
      round += 1
      target = String(path ?? '')
      pending = (Array.isArray(batches) ? batches : []).map((one) => (Array.isArray(one) ? one.slice() : one))
      put = typeof onImages === 'function' ? onImages : () => {}
      fail = typeof onFail === 'function' ? onFail : () => {}
      return next()
    },
    stop() {
      round += 1
      pending = []
    },
  }
}

// 缩放时保持画布中间那一点不动：oldTop 是缩放前的滚动位置，oldHeight / newHeight 是缩放前后的内容高度
// 顶上了就还顶着，贴底了就还贴着底；keepEdge: false 时一直按中间那一点算（横向用这个）
export function scrollTopAfterZoom(oldTop, oldHeight, newHeight, viewport, { keepEdge = true } = {}) {
  const top = Number(oldTop) || 0
  const before = Number(oldHeight) || 0
  const after = Number(newHeight) || 0
  const view = Number(viewport) || 0
  if (!(before > 0) || !(view > 0)) return 0
  if (keepEdge) {
    if (top <= 0) return 0
    if (top >= before - view) return Math.max(0, after - view)
  }
  const ratio = (top + view / 2) / before
  const max = Math.max(0, after - view)
  return Math.max(0, Math.min(max, Math.round(ratio * after - view / 2)))
}

// 路径归一：斜杠统一成 /，去掉结尾的斜杠
function norm(path) {
  return String(path ?? '').replace(/\\/g, '/').replace(/\/+$/, '')
}

function dirOf(path) {
  const at = path.lastIndexOf('/')
  return at > 0 ? path.slice(0, at) : ''
}

function baseOf(path) {
  const at = path.lastIndexOf('/')
  return at >= 0 ? path.slice(at + 1) : path
}

// 任务文件夹：父目录叫 received 的，任务文件夹是它的上一层；否则就是父目录
export function taskFolderOf(path) {
  const parent = dirOf(norm(path))
  if (parent === '') return ''
  return baseOf(parent) === 'received' ? dirOf(parent) : parent
}

// 这个路径放不放行：只放行任务文件夹根上的文件、received 里的文件，
// 加上 extra 里精确等于的哪几条（主进程从对话记录里算出来的用户原文件名单，missing 的不在里头；
// 页面传来的路径照样得一条一条对上名单，对不上的一律不放行）
export function allowedPath(taskFolder, path, extra = []) {
  const target = norm(path)
  if (target === '') return false
  for (const one of Array.isArray(extra) ? extra : []) {
    if (typeof one === 'string' && norm(one).toLowerCase() === target.toLowerCase()) return true
  }
  const folder = norm(taskFolder).toLowerCase()
  if (folder === '') return false
  if (!target.toLowerCase().startsWith(`${folder}/`)) return false
  const parts = target.slice(folder.length + 1).split('/')
  if (parts.length === 0 || parts.length > 2) return false
  if (parts.some((one) => one === '' || one === '.' || one === '..')) return false
  return parts.length === 1 || parts[0].toLowerCase() === 'received'
}

// md 里的图片能不能给：在任务文件夹里、任意深度都行（模型常把图放 images\、charts\ 这种子文件夹），
// 但路径里不能有 . 开头的一段（.sidemate 这种），也不能有 . 和 ..；还得是图片。
// 只管 md 里的图片这一处：左栏列什么、能打开什么照旧是 allowedPath（根上和 received 里）
export function mdImageInside(taskFolder, path) {
  const target = norm(path)
  const folder = norm(taskFolder).toLowerCase()
  if (folder === '' || target === '') return false
  if (!target.toLowerCase().startsWith(`${folder}/`)) return false
  const parts = target.slice(folder.length + 1).split('/')
  if (parts.some((one) => one === '' || one.startsWith('.'))) return false
  return kindOf(target) === 'image'
}

// md 里的本地图片（![说明](地址)）指的是哪个文件：相对路径按这份 md 所在的文件夹算（. 和 .. 照算），
// 绝对路径照原样；%xx 先解开（md 里空格常写成 %20）。算出来得是任务文件夹里的图片（mdImageInside，
// 不认名单里的原文件），才给路径（/ 分隔）；不然给 ''，页面摆说明文字。
// 带协议头的（https:、file:、data:…）这里一律不认。主进程拿到路径还要按真实路径再核一遍
export function mdImagePath(taskFolder, doc, url) {
  let text = String(url ?? '').trim()
  try { text = decodeURIComponent(text) } catch { /* 不是合法的 %xx：照原样 */ }
  if (text === '' || (/^[a-z][a-z0-9+.-]*:/i.test(text) && !/^[a-z]:[\\/]/i.test(text))) return ''
  const rel = norm(text)
  const absolute = /^[a-z]:\//i.test(rel) || rel.startsWith('/')
  let target = rel
  if (!absolute) {
    const parts = dirOf(norm(doc)).split('/')
    if (parts[0] === '') return ''
    for (const one of rel.split('/')) {
      if (one === '' || one === '.') continue
      if (one === '..') { if (parts.length > 1) parts.pop(); continue }
      parts.push(one)
    }
    target = parts.join('/')
  }
  return mdImageInside(taskFolder, target) ? target : ''
}
