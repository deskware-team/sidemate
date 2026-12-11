// 预览窗的类型、看不了的原因、能运行的程序（深测报告 #2 #10 #12 #13 #16 #19、疑似 4）：
// CSV 不再标成 Excel；SVG 用 <img> 看；HEIC 说清楚；认不出的类型块写扩展名；
// .exe / .bat / .js 这些不给「打开」、不劝打开，主进程也拒；看不了的说为什么（太大带大小、格式带扩展名、空文件）。

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  cannotNote, cannotOpens, EXECUTABLE_EXTENSIONS, formatSize, isExecutable, kindBadge, kindName, kindOf,
  MAX_SHEET_ROWS, SHEET_FIRST_ROWS, sheetRanges, sheetStartZoom, srcdocFor, textLimit, TEXT_LIMIT, WEB_LIMIT,
} from '../../app/preview/model.mjs'

const read = (rel) => readFileSync(fileURLToPath(new URL(`../../app/preview/${rel}`, import.meta.url)), 'utf8')
const SHELL = read('shell.mjs')
const PAGE = read('page.js')
const VIEWS = read('page-views.js')
const CSS = read('page.css')

test('CSV 是自己的类型（排成表），左栏不再写 Excel', () => {
  assert.equal(kindOf('名单.csv'), 'csv')
  assert.equal(kindName('csv'), 'CSV 表格')
  assert.equal(kindBadge('csv'), 'CSV')
  assert.match(SHELL, /if \(kind === 'csv'\) return \{ ok: true, view: 'csv', text: read\.text, partial: read\.partial \}/)
  assert.match(PAGE, /shown === 'csv'\) \{\s*els\.content\.append\(csvTable\(back\.text \|\| '', \{ partial: back\.partial === true \}\)\)/)
  assert.match(CSS, /\.badge\[data-kind="csv"\]/)
})

test('SVG 当图片看（<img> 里的脚本不会跑）；HEIC 说清楚是 iPhone 照片格式', () => {
  assert.equal(kindOf('图-矢量.svg'), 'image')
  assert.equal(kindOf('IMG_0001.HEIC'), 'heic')
  assert.equal(kindOf('a.heif'), 'heic')
  assert.equal(cannotNote('heic'), 'iPhone 照片格式（HEIC）这里看不了，可以用电脑上的程序打开')
  assert.match(SHELL, /if \(kind === 'heic'\) return \{ ok: false, code: 'heic', kind, name \}/)
})

test('认不出来的类型块写扩展名本身，没有扩展名写「?」，不再一律写「文」', () => {
  assert.equal(kindBadge(kindOf('坏-视频.mp4'), '坏-视频.mp4'), 'MP4')
  assert.equal(kindBadge(kindOf('没有扩展名'), '没有扩展名'), '?')
  assert.equal(kindBadge(kindOf('a.longext'), 'a.longext'), 'LONG')
  assert.equal(kindBadge(kindOf('坏-程序.exe'), '坏-程序.exe'), 'EXE')
  assert.equal(kindBadge('text', '说明.txt'), '文')
  assert.match(VIEWS, /badge\.textContent = kindBadge\(kind, one\.name\)/)
})

test('能运行的程序和脚本：类型是 program，名单导出给任务窗的成品卡用', () => {
  for (const ext of ['exe', 'bat', 'cmd', 'com', 'ps1', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'hta', 'msi', 'scr', 'lnk', 'reg', 'pif', 'url', 'jar', 'cpl']) {
    assert.ok(EXECUTABLE_EXTENSIONS.includes(ext), ext)
    assert.equal(isExecutable(`坏.${ext}`), true, ext)
    assert.equal(isExecutable(`C:\\任务\\坏.${ext.toUpperCase()}`), true, ext)
    assert.equal(kindOf(`坏.${ext}`), 'program', ext)
  }
  for (const name of ['报告.docx', '表.xlsx', '网页.html', '说明.md', '名单.csv', 'a.json', '没有扩展名', 'exe', '.exe']) {
    assert.equal(isExecutable(name), false, name)
  }
  assert.ok(Object.isFrozen(EXECUTABLE_EXTENSIONS))
  assert.equal(kindName('program'), '可运行的程序')
})

test('能运行的程序：看不了的那一块不劝打开、不给「打开」钮；顶上的「打开」也不显示；主进程 openWithSystem 拒', () => {
  assert.equal(cannotNote('program'), '这是能直接运行的程序或脚本，预览里不打开它，也不建议直接打开')
  assert.doesNotMatch(cannotNote('program'), /可以用电脑上的程序打开/)
  assert.equal(cannotOpens('program'), false)
  assert.equal(cannotOpens('missing'), false)
  assert.equal(cannotOpens('format'), true)
  assert.match(VIEWS, /if \(cannotOpens\(code\)\) \{/)
  assert.match(PAGE, /els\.open\.hidden = isExecutable\(current\.path\)/)
  const open = SHELL.slice(SHELL.indexOf('async function openWithSystem('), SHELL.indexOf('async function revealWithSystem('))
  assert.match(open, /if \(isExecutable\(path\)\) \{[\s\S]*?return \{ ok: false, code: 'program' \}/)
  // 先拒程序，再去碰文件
  assert.ok(open.indexOf('isExecutable(path)') < open.indexOf('shell.openPath(path)'))
  assert.match(SHELL, /if \(kind === 'program'\) return \{ ok: false, code: 'program', kind, name \}/)
})

test('看不了的时候说为什么：太大（带大小和上限）、这种格式（写扩展名）、没有扩展名、空文件、表太大', () => {
  assert.equal(cannotNote('too-large', { size: 10 * 1024 * 1024 + 200, limit: TEXT_LIMIT }), '文件太大（10 MB），这里只看 2 MB 以内的，可以用电脑上的程序打开')
  assert.equal(cannotNote('too-large', { kind: 'excel' }), '表太大，这里转不出来，用电脑上的程序打开')
  assert.equal(cannotNote('too-large', { kind: 'word' }), '这份太大，这里转不出来，用电脑上的程序打开')
  assert.equal(cannotNote('format', { ext: 'mp4' }), '这种格式（MP4）这里看不了，可以用电脑上的程序打开')
  assert.equal(cannotNote('format', { ext: '' }), '认不出这是什么文件，可以用电脑上的程序打开')
  assert.equal(cannotNote('empty'), '这是个空文件')
  assert.equal(cannotNote('missing'), '文件已移动或删除')
  // 表太大不再说成「没转出来」
  assert.notEqual(cannotNote('too-large', { kind: 'excel' }), cannotNote('failed'))
  assert.equal(formatSize(512), '512 B')
  assert.equal(formatSize(2048), '2 KB')
  assert.equal(formatSize(2.5 * 1024 * 1024), '2.5 MB')
  // 主进程：不认的格式回扩展名；空文件、程序先挑出来；看不了也回文件名（标题条留着）
  assert.match(SHELL, /return \{ ok: false, code: 'format', ext: extOf\(name\) \}/)
  assert.match(SHELL, /if \(info\.size === 0\) return \{ ok: false, code: 'empty', kind, name \}/)
  assert.match(PAGE, /function showCannot\(\{ code, info = \{\} \}\) \{\s*setName\(nameOf\(current\.path\)\)/)
  // 「打开」写成不会误会的字
  assert.match(read('page.html'), /id="btn-open" class="btn" type="button" data-t="preview\.open"/)
})

test('文字类的上限：txt / md 2 MB，网页单独放宽到 10 MB，CSV 只读开头不设上限', () => {
  assert.equal(textLimit('text'), 2 * 1024 * 1024)
  assert.equal(textLimit('web'), 10 * 1024 * 1024)
  assert.equal(WEB_LIMIT, 10 * 1024 * 1024)
  assert.equal(textLimit('csv'), Infinity)
})

test('网页：<meta http-equiv="refresh"> 去掉（跳外网原来整块变白）；顶上一行说明、跳走了能回来', () => {
  const doc = srcdocFor('<head><meta http-equiv="refresh" content="0; url=https://example.com"><META HTTP-EQUIV=Refresh CONTENT="1"></head><p>正文</p>')
  assert.doesNotMatch(doc, /refresh/i)
  assert.match(doc, /<p>正文<\/p>/)
  assert.match(srcdocFor('<meta charset="utf-8">'), /<meta charset="utf-8">/)
  const web = VIEWS.slice(VIEWS.indexOf('export function webView('), VIEWS.indexOf('export function cannotBox('))
  assert.match(web, /note\.textContent = t\('preview\.webNote'\)/)
  assert.match(web, /if \(loads < 2\) return\s*note\.textContent = t\('preview\.webAway'\)\s*back\.hidden = false/)
  assert.match(web, /current\.replaceWith\(fresh\)/)
})

test('Excel 大表按行一段一段渲：第一段 195 行，往后每段 585 行，最多到第 2000 行', () => {
  assert.equal(SHEET_FIRST_ROWS, 195)
  assert.equal(MAX_SHEET_ROWS, 2000)
  assert.deepEqual(sheetRanges(6, 5001), ['A1:F195', 'A196:F780', 'A781:F1365', 'A1366:F1950', 'A1951:F2000'])
  assert.deepEqual(sheetRanges(40, 21), ['A1:AN21'])
  assert.deepEqual(sheetRanges(28, 200), ['A1:AB195', 'A196:AB200'])
  assert.deepEqual(sheetRanges(0, 10), [])
  assert.deepEqual(sheetRanges(3, 0), [])
  // 主进程：读得出表名和数据区、又有超过一屏的大表才分段（小表照旧整本一次渲）
  assert.match(SHELL, /if \(sheets\.some\(\(one\) => one\.rows > SHEET_FIRST_ROWS\)\)/)
  assert.match(SHELL, /view: 'sheets', sheets: list, images: first\.images/)
  // 页面：后面的段由 sheetPager 往后要，切表就停
  assert.match(PAGE, /const sheetPager = createPager\(\(path, part\) => window\.preview\.sheet\(path, part\.sheet, part\.range\)\)/)
  assert.match(PAGE, /function showSheet\(at, first = false\) \{\s*sheetPager\.stop\(\)/)
})

test('宽表适应宽度太小（40 列缩到 21%）就按 100% 看、横着滚；够读的照旧适应宽度', () => {
  assert.deepEqual(sheetStartZoom(21), { mode: 'step', value: 100 })
  assert.deepEqual(sheetStartZoom(59), { mode: 'step', value: 100 })
  assert.deepEqual(sheetStartZoom(60), { mode: 'fit', value: 100 })
  assert.deepEqual(sheetStartZoom(100), { mode: 'fit', value: 100 })
  assert.match(PAGE, /zoom = sheetStartZoom\(fitPercent\(naturalWidth\(\), els\.canvas\.clientWidth, fitLimit\(\)\)\)/)
})

test('窗口能最大化（双击顶上那一条）', () => {
  assert.match(SHELL, /maximizable: true,/)
  assert.match(PAGE, /\$\('winbar'\)\.addEventListener\('dblclick', \(\) => window\.preview\.max\(\)\)/)
  assert.match(SHELL, /ipcMain\.on\('preview:max', \(event\) => \{ if \(fromWin\(event\)\) \{ if \(win\.isMaximized\(\)\) win\.unmaximize\(\); else win\.maximize\(\) \} \}\)/)
})
