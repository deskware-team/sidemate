// 预览窗页面上的几件事（深测报告 #9 #11 #14 #15 疑似 2、长 md 里很多流程图）。
// page.js 要 DOM，这里照源码断言（同 test/task/preview-btn.test.mjs）。

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const read = (rel) => readFileSync(fileURLToPath(new URL(`../../app/preview/${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n')
const PAGE = read('page.js')
const VIEWS = read('page-views.js')
const FIND = read('page-find.js')
const HTML = read('page.html')
const SHELL = read('shell.mjs')
const PRELOAD = read('preload.cjs')
const body = (src, head) => src.slice(src.indexOf(head), src.indexOf('\n}\n', src.indexOf(head)))

test('#9 左栏自动刷新：拿到焦点时刷、开着时每 4 秒异步刷；没变不重画；当前这份改了重新显示、删了说「文件已移动或删除」', () => {
  assert.match(PAGE, /window\.addEventListener\('focus', \(\) => \{ void refreshList\(\) \}\)/)
  assert.match(PAGE, /setInterval\(\(\) => \{ if \(!document\.hidden\) void refreshList\(\) \}, 4000\)/)
  const refresh = body(PAGE, 'async function refreshList(')
  assert.match(refresh, /if \(!force && sig === listedSig\) return/)
  assert.match(refresh, /if \(before && !after && !current\.missing\) \{\s*current\.missing = true/)
  assert.match(refresh, /showCannot\(\{ code: 'missing' \}\)/)
  assert.match(refresh, /after\.mtime !== current\.mtime \|\| after\.size !== current\.size\)\) \{\s*void select\(current\.path, \{ keepScroll: true \}\)/)
  // 同时只刷一次
  assert.match(refresh, /if \(refreshing && !force\) return/)
})

test('#9 点一个已经删掉的文件：说「文件已移动或删除」，不再说「看不了 / 没转出来」', () => {
  assert.match(SHELL, /try \{ info = await stat\(path\) \} catch \{ return \{ ok: false, code: 'missing', name \} \}/)
  assert.match(PAGE, /if \(back\?\.code === 'missing'\) \{\s*current\.missing = true\s*syncActions\(\)/)
})

test('疑似 2：点「用电脑上的程序打开」去开一个已经没了的文件 / 系统没打开，画布底下说一声', () => {
  const open = SHELL.slice(SHELL.indexOf('async function openWithSystem('), SHELL.indexOf('async function revealWithSystem('))
  assert.match(open, /return \{ ok: false, code: 'missing' \}/)
  assert.match(open, /const error = await shell\.openPath\(path\)\s*if \(error\) \{/)
  const tell = body(PAGE, 'async function tellIfFailed(')
  assert.match(tell, /if \(back\?\.code === 'missing'\) toast\(t\('preview\.openGone'\)\)/)
  assert.match(tell, /toast\(t\('preview\.openFailed'\)\)/)
  assert.match(HTML, /<p id="toast" hidden><\/p>/)
})

test('#11 一点下去标题条就换成新文件名、写「正在打开…」（Excel 多说一句要等一会）', () => {
  const select = body(PAGE, 'async function select(')
  assert.match(select, /setName\(nameOf\(path\)\)/)
  assert.match(select, /els\.note\.textContent = current\.kind === 'excel' \? t\('preview\.loadingSlow'\) : t\('preview\.loading'\)/)
  // 在等主进程回来之前就换
  assert.ok(select.indexOf('setName(nameOf(path))') < select.indexOf('await window.preview.show(path)'))
})

test('#14 选中的那一行滚到看得见；#15 左栏上下键换文件、Ctrl+F 查找、Ctrl+A 只选画布、Esc 先收查找条', () => {
  const keys = body(PAGE, 'function onKey(')
  assert.match(keys, /event\.key === 'ArrowDown' \|\| event\.key === 'ArrowUp'\) && els\.files\.contains\(document\.activeElement\)/)
  assert.match(keys, /void select\(next\.dataset\.path\)\s*next\.focus\(\)/)
  assert.match(keys, /event\.key === 'f' \|\| event\.key === 'F'\)\) \{\s*event\.preventDefault\(\)\s*finder\.open\(\)/)
  assert.match(keys, /window\.getSelection\(\)\?\.selectAllChildren\(els\.content\)/)
  assert.match(keys, /if \(finder\.isOpen\(\)\) \{ finder\.hide\(\); return \}/)
  assert.match(PAGE, /row\.tabIndex = on \? 0 : -1/)
  assert.match(VIEWS, /row\.tabIndex = -1/)
})

test('#15 Ctrl+F 用 Chromium 的页内查找；查的那一下查找条、左栏、标题条设成 inert（不把查找框自己、文件名算进去）', () => {
  assert.match(HTML, /<input id="find-input" type="text" data-t-placeholder="preview\.findPlaceholder">/)
  assert.match(PAGE, /scope: \[els\.files, els\.head\]/)
  const run = body(FIND, '  async function run(')
  assert.match(run, /for \(const el of lock\) el\.inert = true/)
  assert.match(run, /for \(const el of lock\) el\.inert = false/)
  assert.match(run, /input\.focus\(\)/)
  // 在发消息的那一份里查（单开的窗，或者嵌在任务窗面板里的那份）
  assert.match(SHELL, /contents\.findInPage\(query, \{ forward: options\?\.forward !== false, findNext: options\?\.findNext === true \}\)/)
  assert.match(SHELL, /contents\.stopFindInPage\('clearSelection'\)/)
  assert.match(SHELL, /find\(contentsOf\(event\), text, options\)/)
  assert.match(PRELOAD, /find: \(text, options\) => ipcRenderer\.send\('preview:find'/)
  assert.match(PRELOAD, /onFound: \(fn\) => ipcRenderer\.on\('preview:found'/)
})

test('长 md 一段一段往下画：滚到快看见下一段才画（流程图、公式跟着段走，不一下全画）', () => {
  const md = body(VIEWS, 'export function markdownDoc(')
  assert.match(md, /const chunks = markdownChunks\(text\)/)
  assert.match(md, /new IntersectionObserver\(/)
  assert.match(md, /\{ root, rootMargin: '0px 0px 1500px 0px' \}/)
  // 画完一段还看得见下面：重新盯一次接着画
  assert.match(md, /observer\.unobserve\(sentinel\)\s*observer\.observe\(sentinel\)/)
})
