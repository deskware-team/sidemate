// 预览窗跟着设置里的字号档位走（同任务窗、设置窗那一套）：
// 主进程拿 currentDisplay().fontScale、收 onDisplay 的变化，用 applyZoomFactor 放页面 zoom，
// 窗口按档位放大（不超过工作区）；左栏、顶条、纯文本、md 正文都在页面里，跟着 zoom 放大。
// 分页的图、Excel 的图、图片不跟字号：页面按 pageScale 把宽度折回去，100% 还是真实大小。
// shell.mjs 引 electron、page.js 要 DOM，这里照源码断言（同 test/task/preview-btn.test.mjs）。

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { FONT_STEPS, zoomWindowSize } from '../../app/main/zoom.mjs'

const read = (rel) => readFileSync(fileURLToPath(new URL(`../../app/${rel}`, import.meta.url)), 'utf8')
const SHELL = read('preview/shell.mjs')
const PAGE = read('preview/page.js')
const PRELOAD = read('preview/preload.cjs')

test('主进程：拿设置里的档位、收变化、放页面 zoom（跟任务窗、设置窗同一套）', () => {
  assert.match(SHELL, /import \{ applyZoomFactor, currentDisplay, onDisplay \} from '\.\.\/main\/display\.mjs'/)
  assert.match(SHELL, /fontScale = currentDisplay\(\)\.fontScale/)
  assert.match(SHELL, /onDisplay\(\(\{ fontScale: next \}\) => applyFontScale\(next\)\)/)
  // 新开的窗：按档位定尺寸、放 zoom，页面一起来就知道是几档
  assert.match(SHELL, /new BrowserWindow\(windowOptions\(fontScale\)\)/)
  assert.match(SHELL, /applyZoomFactor\(win\.webContents, fontScale\)/)
  assert.match(SHELL, /query: \{ path: file, scale: String\(fontScale\) \}/)
  // 开着的窗：zoom 跟着变、告诉页面、窗口按比例放大缩小，最小尺寸也跟着走
  const apply = SHELL.slice(SHELL.indexOf('function applyFontScale('), SHELL.indexOf('function bind('))
  assert.match(apply, /applyZoomFactor\(win\.webContents, next\)/)
  assert.match(apply, /win\.webContents\.send\('preview:scale', next\)/)
  assert.match(apply, /scale: next \/ prev/)
  assert.match(apply, /win\.setMinimumSize\(min\.width, min\.height\)/)
})

test('窗口尺寸：标准档 760×580、最小 560×420，最大一档放大 1.3 倍，超过工作区就贴工作区', () => {
  assert.match(SHELL, /const BASE_SIZE = \{ width: 760, height: 580 \}/)
  assert.match(SHELL, /const MIN_SIZE = \{ width: 560, height: 420 \}/)
  const top = Math.max(...FONT_STEPS)
  assert.equal(top, 1.3)
  assert.deepEqual(zoomWindowSize({ width: 760, height: 580, scale: top }), { width: 988, height: 754 })
  assert.deepEqual(zoomWindowSize({ width: 560, height: 420, scale: top }), { width: 728, height: 546 })
  // 小屏（1366×728 的工作区）：高贴工作区
  assert.deepEqual(zoomWindowSize({ width: 760, height: 580, scale: top, workArea: { width: 1366, height: 728 } }), { width: 988, height: 728 })
})

test('preload 和页面：收档位变化；图的宽度按档位折回去，不跟字号', () => {
  assert.match(PRELOAD, /onScale: \(fn\) => ipcRenderer\.on\('preview:scale'/)
  assert.match(PAGE, /let pageScale = Number\(new URLSearchParams\(location\.search\)\.get\('scale'\)\) \|\| 1/)
  assert.match(PAGE, /window\.preview\.onScale\(\(next\) => \{\s*pageScale = Number\(next\) \|\| 1\s*if \(zoomable\(\)\) applyZoom\(\)/)
  assert.match(PAGE, /return \(Number\(img\.dataset\.w\) \|\| 0\) \/ pageScale/)
  // 适应宽度和每张图的宽度都用折回去的那个
  assert.match(PAGE, /const one = trueWidth\(img\)/)
  assert.match(PAGE, /const width = trueWidth\(img\) \* scale/)
  // 要不要按 300 dpi 重渲：按屏幕本身的倍率算（devicePixelRatio 里含着页面 zoom）
  assert.match(PAGE, /needsHighDpi\(percentNow\(\), window\.devicePixelRatio \/ pageScale\)/)
})
