// 预览窗里的 md：照任务窗回话的样子排（标题、表格、列表、代码、引用、粗体、链接），.txt 照旧原样摆。
// 原来 md 归到「文本」原样摆，用户在「十一月报销单.md」上看到的是 # 标题、| 表格 |、**粗体** 的原文。
// 怎么摆由主进程定（model.mjs 的 textView）；页面用任务窗那份 markdownEl（app/task/markdown-view.js）。
// 链接只交主进程用系统浏览器开（只认 http(s)），本地图片只放任务文件夹里的（mdImagePath），太长的 md 原样摆。
// 页面、主进程、preload 那几行照源码断言（同 test/task/preview-btn.test.mjs）。

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { allowedPath, kindOf, MAX_MARKDOWN, mdImageInside, mdImagePath, stripBom, textView } from '../../app/preview/model.mjs'
import { markdownBlocks } from '../../app/task/markdown.mjs'
import { imageEl } from '../../app/task/image-view.js'

const read = (rel) => readFileSync(fileURLToPath(new URL(`../../app/preview/${rel}`, import.meta.url)), 'utf8')
const PAGE = read('page.js')
const SHELL = read('shell.mjs')
const PRELOAD = read('preload.cjs')
const CSS = read('page.css')
const MODEL = read('model.mjs')
const VIEWS = read('page-views.js')
const READ = read('read.mjs')

const SAMPLE = [
  '# 十一月报销单',
  '',
  '| 日期 | 项目 | 金额 |',
  '| --- | --- | ---: |',
  '| 11-03 | 打车 | **56.00** |',
  '',
  '- 餐费每人每餐不超过 **150 元**',
  '',
  '报销制度见 [公司报销制度](https://example.com/policy)，金额 $12 和 $30。',
].join('\n')

test('.md 照 Markdown 排，.txt 和别的文本原样摆；类型还是「文本」', () => {
  assert.equal(textView('十一月报销单.md', SAMPLE), 'markdown')
  assert.equal(textView('报告.MD', SAMPLE), 'markdown')
  assert.equal(textView('C:\\t\\t1\\received\\说明.md', ''), 'markdown')
  assert.equal(textView('说明.txt', SAMPLE), 'text')
  assert.equal(textView('没有扩展名', SAMPLE), 'text')
  assert.equal(textView('md', SAMPLE), 'text')
  // 左栏的类型块、上条的说明照旧是「文本」
  assert.equal(kindOf('十一月报销单.md'), 'text')
  // 排出来是标题、表格、列表、带链接的段落（就是任务窗回话那一套）
  assert.deepEqual(markdownBlocks(SAMPLE).map((one) => one.type), ['h', 'table', 'ul', 'p'])
})

test('记事本存的 md 开头带 BOM：去掉以后第一行的「# 标题」照样认成标题', () => {
  const text = '\uFEFF# 记事本存的 md\n\n| a | b |\n| --- | --- |\n| 1 | 2 |'
  // 解析器自己也去掉 BOM（任务窗、预览一样），去没去过结果一样
  assert.deepEqual(markdownBlocks(text).map((one) => one.type), ['h', 'table'])
  assert.deepEqual(markdownBlocks(stripBom(text)).map((one) => one.type), ['h', 'table'])
  assert.equal(stripBom('没有 BOM'), '没有 BOM')
  assert.equal(stripBom(''), '')
  assert.equal(stripBom(undefined), '')
  // 主进程读文字的地方（./read.mjs）按编码解开，开头的 BOM 也去掉（text.test.mjs 里试过）
  assert.match(READ, /decodeText\(await readFile\(path\)\)/)
})

test('md 太长原样摆（markdownEl 一口气同步建完再排版，2 MB 要 2 秒，窗口卡住）', () => {
  assert.equal(MAX_MARKDOWN, 200000)
  assert.equal(textView('大.md', 'a'.repeat(MAX_MARKDOWN)), 'markdown')
  assert.equal(textView('大.md', 'a'.repeat(MAX_MARKDOWN + 1)), 'text')
})

test('只看字数：原来会卡住的几种写法（很多 $、没配上的 [、网址后面一长串句读）解析都快了，20 万字以内照样排', () => {
  // 预览这边不再按行内符号估（model.mjs 里没有 inlineCost 了）
  assert.equal(MODEL.includes('inlineCost'), false)
  const worst = {
    '$5…': '$5'.repeat(100000),
    '[a …': '[a '.repeat(66000),
    '网址 + 句读': `https://example.com/${'.'.repeat(199000)}`,
    '[[[…](不闭合': `${'['.repeat(100000)}](${'a'.repeat(99000)}`,
  }
  for (const [name, line] of Object.entries(worst)) {
    assert.ok(line.length <= MAX_MARKDOWN, name)
    assert.equal(textView('最坏.md', line), 'markdown', name)
    const start = performance.now()
    markdownBlocks(line)
    const ms = performance.now() - start
    assert.ok(ms < 200, `${name}（${line.length} 字）解析了 ${Math.round(ms)} 毫秒`)
  }
})

test('md 里的本地图片：任务文件夹里任意深度的图片都认（模型常放 images\\、charts\\），. 开头的文件夹不认', () => {
  const folder = 'C:/tasks/t1'
  const doc = 'C:/tasks/t1/十一月报销单.md'
  assert.equal(mdImagePath(folder, doc, 'images/a.png'), 'C:/tasks/t1/images/a.png')
  assert.equal(mdImagePath(folder, doc, 'charts\\x.png'), 'C:/tasks/t1/charts/x.png')
  assert.equal(mdImagePath(folder, doc, './图/第一章/图1.jpg'), 'C:/tasks/t1/图/第一章/图1.jpg')
  assert.equal(mdImagePath(folder, doc, 'received/sub/图.png'), 'C:/tasks/t1/received/sub/图.png')
  // md 在子文件夹里：按它自己的文件夹算，往上跳回任务文件夹也行，跳出去不行
  assert.equal(mdImagePath(folder, 'C:/tasks/t1/报告/说明.md', '../images/a.png'), 'C:/tasks/t1/images/a.png')
  assert.equal(mdImagePath(folder, 'C:/tasks/t1/报告/说明.md', '../../t2/a.png'), '')
  // . 开头的文件夹（.sidemate 这种）、. 开头的文件、. 和 ..：不认
  for (const url of ['.sidemate/a.png', 'images/.cache/a.png', '.a.png', 'C:/tasks/t1/./a.png', 'C:/tasks/t1/x/../a.png']) {
    assert.equal(mdImagePath(folder, doc, url), '', url)
  }
  assert.equal(mdImageInside(folder, 'C:/tasks/t1/images/a.png'), true)
  assert.equal(mdImageInside(folder, 'C:\\tasks\\T1\\Images\\A.PNG'), true)
  assert.equal(mdImageInside(folder, 'C:/tasks/t1/images/a.txt'), false)
  assert.equal(mdImageInside(folder, 'C:/tasks/t1/.sidemate/a.png'), false)
  assert.equal(mdImageInside(folder, 'C:/tasks/t10/a.png'), false)
  assert.equal(mdImageInside('', 'C:/tasks/t1/a.png'), false)
  // 只放宽 md 图片这一处：左栏列什么、能打开什么照旧（allowedPath 还是根上和 received 里）
  assert.equal(allowedPath(folder, 'C:/tasks/t1/images/a.png'), false)
  assert.equal(allowedPath(folder, 'C:/tasks/t1/received/sub/a.png'), false)
})

test('md 里的本地图片：只认任务文件夹里的图片，相对路径按 md 所在的文件夹算', () => {
  const folder = 'C:/tasks/t1'
  const doc = 'C:\\tasks\\t1\\十一月报销单.md'
  assert.equal(mdImagePath(folder, doc, '图1.png'), 'C:/tasks/t1/图1.png')
  assert.equal(mdImagePath(folder, doc, './图1.png'), 'C:/tasks/t1/图1.png')
  assert.equal(mdImagePath(folder, doc, 'received/收据.jpg'), 'C:/tasks/t1/received/收据.jpg')
  assert.equal(mdImagePath(folder, doc, 'received/../图1.png'), 'C:/tasks/t1/图1.png')
  assert.equal(mdImagePath(folder, doc, 'C:\\tasks\\t1\\图1.png'), 'C:/tasks/t1/图1.png')
  // md 里空格常写成 %20
  assert.equal(mdImagePath(folder, doc, '%E5%9B%BE%201.png'), 'C:/tasks/t1/图 1.png')
  // md 在 received 里：按 received 算
  assert.equal(mdImagePath(folder, 'C:/tasks/t1/received/说明.md', '收据.png'), 'C:/tasks/t1/received/收据.png')
  assert.equal(mdImagePath(folder, 'C:/tasks/t1/received/说明.md', '../图1.png'), 'C:/tasks/t1/图1.png')
})

test('md 里的本地图片：任务文件夹外面、. 开头的文件夹、不是图片、带协议头的一律不给（页面摆说明文字）', () => {
  const folder = 'C:/tasks/t1'
  const doc = 'C:/tasks/t1/十一月报销单.md'
  for (const url of [
    '../outside.png', '..\\..\\Windows\\web\\a.jpg', 'C:/Users/slow/Pictures/私人.png', 'C:/tasks/t2/图.png',
    '.sidemate/图.png', '\\\\server\\share\\图.png', '/图.png', 'C:图.png',
    '图1.txt', 'received/报告.docx', '',
    'https://example.com/a.png', 'http://example.com/a.png', 'file:///C:/tasks/t1/图1.png', 'data:image/png;base64,AAAA', 'javascript:x.png',
  ]) {
    assert.equal(mdImagePath(folder, doc, url), '', url)
  }
  // md 自己在任务文件夹外面（材料指回的用户原文件）：旁边的图不放行
  assert.equal(mdImagePath(folder, 'D:/资料/说明.md', 'a.png'), '')
  assert.equal(mdImagePath('', doc, '图1.png'), '')
  assert.equal(mdImagePath(folder, '', '图1.png'), '')
})

test('主进程：.md 按 textView 定怎么摆；链接只认 http(s) 才用系统浏览器开；图片核过任务文件夹和真身', () => {
  assert.match(SHELL, /view: textView\(name, read\.text\)/)
  const link = SHELL.slice(SHELL.indexOf('function openLink('), SHELL.indexOf('function mine('))
  assert.match(link, /const href = httpUrl\(url\)/)
  assert.match(link, /if \(!href\) return/)
  assert.match(link, /shell\.openExternal\(href\)/)
  assert.match(SHELL, /import \{ httpUrl, imageKind \} from '\.\.\/task\/markdown\.mjs'/)
  const image = SHELL.slice(SHELL.indexOf('async function mdImage('), SHELL.indexOf('function openLink('))
  assert.match(image, /!\(await allowed\(doc\)\)/)
  assert.match(image, /mdImagePath\(current\.taskFolder, doc, url\)/)
  // 真实路径也得在任务文件夹里（./real.mjs 的 mdImageReal，test/preview/real.test.mjs 拿目录链接试过）
  assert.match(image, /await mdImageReal\(current\.taskFolder, target\)/)
  assert.match(image, /src: fileUrl\(real\)/)
  // 只认预览窗自己发来的
  assert.match(SHELL, /ipcMain\.handle\('preview:image', \(event, doc, url\) => \(mine\(event\) \?/)
  assert.match(SHELL, /ipcMain\.on\('preview:link', \(event, url\) => \{ if \(mine\(event\)\) openLink/)
  // 页面自己不跳转、不开新窗（中键点链接、拖进来的文件）
  assert.match(SHELL, /win\.webContents\.on\('will-navigate', \(event\) => event\.preventDefault\(\)\)/)
  assert.match(SHELL, /win\.webContents\.setWindowOpenHandler\(\(\) => \(\{ action: 'deny' \}\)\)/)
})

test('preload：md 要的两条桥（核图片、开链接）', () => {
  assert.match(PRELOAD, /image: \(doc, url\) => ipcRenderer\.invoke\('preview:image'/)
  assert.match(PRELOAD, /openLink: \(url\) => ipcRenderer\.send\('preview:link'/)
})

test('页面：markdown 用任务窗那份 markdownEl 一段一段排，某段排不出来那段退回原样摆；链接、图片走预览窗的桥', () => {
  assert.match(VIEWS, /import \{ breakableText, markdownEl \} from '\.\.\/task\/markdown-view\.js'/)
  assert.match(PAGE, /shown === 'markdown'\) \{\s*els\.content\.append\(markdownDoc\(back\.text \|\| '', mdBridge, els\.canvas\)\)/)
  const view = VIEWS.slice(VIEWS.indexOf('export function markdownDoc('), VIEWS.indexOf('export function webView('))
  assert.match(view, /el = markdownEl\(chunk, bridge\)/)
  assert.match(view, /catch \{\s*el = plainText\(chunk\)/)
  assert.match(PAGE, /openLink: \(url\) => window\.preview\.openLink\(url\)/)
  assert.match(PAGE, /image: \(url\) => window\.preview\.image\(current\.path, url\)/)
  // 网上的图不去要（不再在控制台留一条 CSP 报错），直接摆说明文字
  assert.match(PAGE, /remoteImages: false,/)
  // .txt 照旧原样摆
  assert.match(PAGE, /shown === 'text'\) \{\s*els\.content\.append\(plainText\(back\.text \|\| ''\)\)/)
  // Ctrl+C 复制不拦：键盘那段只管 Esc、Ctrl+F、Ctrl+A、上下键和 Ctrl 加减、Ctrl 0
  const keys = PAGE.slice(PAGE.indexOf('function onKey('), PAGE.indexOf('// ───────── 左栏'))
  assert.equal(/'c'|'C'|KeyC/.test(keys), false)
})

test('样子：白卡片、正文跟文本一样 12 / 20，表格、代码、引用、链接、图片、公式、流程图、统计图都有规则', () => {
  const doc = CSS.split('}').find((one) => one.includes('#content .mddoc {'))
  assert.ok(doc, 'page.css 里没有 md 卡片的规则')
  assert.match(doc, /flex:\s*1/)
  assert.match(doc, /background:\s*var\(--face\)/)
  assert.match(doc, /font-size:\s*12px; line-height:\s*20px/)
  for (const sel of ['.md h3', '.md table', '.md th, .md td', '.md code', '.md pre', '.md blockquote', '.md a', '.md hr',
    '.md .mdimg .mdpic', '.md .mdimg.mdfail', '.md .math-block', '.mm svg', '.ch-svg', '.c0', '.ch-line']) {
    assert.ok(CSS.includes(`${sel} {`), `page.css 里没有 ${sel} 的规则`)
  }
  assert.match(CSS, /--red:\s*#c53a22/)
})

// 够 image-view.js 用的一点假 DOM：建了哪些元素、设了哪些 src 都记下来
function fakeDocument() {
  const made = []
  const el = (tag) => {
    const node = {
      tag, className: '', textContent: '', children: [], listeners: {},
      classList: { add: (name) => { node.className = `${node.className} ${name}`.trim() } },
      append: (...more) => node.children.push(...more),
      addEventListener: (type, fn) => { node.listeners[type] = fn },
    }
    made.push(node)
    return node
  }
  return { made, document: { createElement: el } }
}

test('网上的图：预览窗的 bridge 给 remoteImages: false，就不建 <img>、不设 src，直接摆「[说明]」；任务窗没给照旧显示', () => {
  const saved = globalThis.document
  try {
    const off = fakeDocument()
    globalThis.document = off.document
    const wrap = imageEl('网上的图', 'https://example.com/a.png', { remoteImages: false, image: () => { throw new Error('不该问主进程') } })
    assert.equal(wrap.className, 'mdimg mdfail')
    assert.equal(wrap.textContent, '[网上的图]')
    assert.equal(off.made.some((one) => one.tag === 'img'), false)
    // 任务窗的 bridge 没有这个开关：照旧建图、设 src
    const on = fakeDocument()
    globalThis.document = on.document
    imageEl('网上的图', 'https://example.com/a.png', { openLink: () => {} })
    const img = on.made.find((one) => one.tag === 'img')
    assert.ok(img, '任务窗那边网上的图还得显示')
    assert.equal(img.src, 'https://example.com/a.png')
    // 本地的图不受这个开关影响：照旧问主进程
    let asked = ''
    globalThis.document = fakeDocument().document
    imageEl('图1', '图1.png', { remoteImages: false, image: (url) => { asked = url; return new Promise(() => {}) } })
    assert.equal(asked, '图1.png')
  } finally {
    globalThis.document = saved
  }
})
