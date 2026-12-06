// 网页预览里的本地图片：网页用 srcdoc 装、CSP 只放 img-src data:，<img src="图.png"> 原来一律不显示。
// 主进程组 srcdoc 时把 <img src>（相对路径、file:/// 地址）按网页所在文件夹算，过 md 图片同一套放行规矩，
// 放行的读出来改成 data: 内联（app/preview/read.mjs 的 inlineWebImages）；网上的、不放行的、超上限的原样留着。

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { srcdocFor } from '../../app/preview/model.mjs'
import { inlineWebImages, WEB_IMAGE_MAX, WEB_IMAGES_COUNT, WEB_IMAGES_TOTAL } from '../../app/preview/read.mjs'

const read = (rel) => readFileSync(fileURLToPath(new URL(`../../app/preview/${rel}`, import.meta.url)), 'utf8')
const roots = []
test.after(() => {
  for (const dir of roots) { try { rmSync(dir, { recursive: true, force: true }) } catch { /* 删不掉留给系统清 */ } }
})

// 一个任务文件夹：根上的图、子文件夹里的图、.sidemate 里的图、不是图的、charts 是指到别处的目录链接；任务文件夹外面也放一张
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-pv-web-'))
  roots.push(root)
  const task = join(root, '任务')
  const elsewhere = join(root, '别处')
  mkdirSync(join(task, 'images'), { recursive: true })
  mkdirSync(join(task, '.sidemate'), { recursive: true })
  mkdirSync(elsewhere, { recursive: true })
  writeFileSync(join(task, '图1.png'), 'png-1')
  writeFileSync(join(task, 'images', '图2.jpg'), 'jpg-2')
  writeFileSync(join(task, '图标.svg'), '<svg/>')
  writeFileSync(join(task, '.sidemate', '秘.png'), 'secret')
  writeFileSync(join(task, '说明.txt'), 'text')
  writeFileSync(join(elsewhere, '秘密.png'), 'secret')
  writeFileSync(join(root, '外面.png'), 'outside')
  symlinkSync(elsewhere, join(task, 'charts'), 'junction')
  return { root, task, doc: join(task, '看板.html') }
}

const data = (type, text) => `data:${type};base64,${Buffer.from(text).toString('base64')}`
const srcs = (html) => [...html.matchAll(/<img\b[^>]*?\ssrc\s*=\s*"([^"]*)"/gi)].map((one) => one[1])

test('相对路径、子文件夹、%xx、file:/// 地址的本地图：放行的改成 data: 内联（类型按扩展名）', async () => {
  const { task, doc } = setup()
  const html = [
    '<img src="图1.png">',
    "<img alt='x' src='images/图2.jpg' width=10>",
    '<IMG SRC=./图1.png>',
    '<img src="%E5%9B%BE1.png">',
    `<img src="${pathToFileURL(join(task, '图1.png')).href}">`,
    '<img class="i" src = "图标.svg">',
  ].join('\n')
  const got = await inlineWebImages(task, doc, html)
  assert.deepEqual(srcs(got), [
    data('image/png', 'png-1'), data('image/jpeg', 'jpg-2'), data('image/png', 'png-1'),
    data('image/png', 'png-1'), data('image/png', 'png-1'), data('image/svg+xml', '<svg/>'),
  ])
  // 别的属性原样留着
  assert.match(got, /<img alt='x' src="data:image\/jpeg;base64,[^"]+" width=10>/)
})

test('网上的、任务文件夹外面的、. 开头文件夹里的、链接到别处的、不是图的、没有的：原样留着（CSP 照旧挡住）', async () => {
  const { root, task, doc } = setup()
  const keep = [
    '<img src="https://example.com/a.png">',
    '<img src="http://example.com/a.png">',
    '<img src="../外面.png">',
    `<img src="${pathToFileURL(join(root, '外面.png')).href}">`,
    '<img src="file://server/share/a.png">',
    '<img src=".sidemate/秘.png">',
    '<img src="charts/秘密.png">',
    '<img src="说明.txt">',
    '<img src="没有.png">',
    '<img src="data:image/png;base64,AAAA">',
    '<img src="">',
    // 只管 <img src>：data-src、srcset 不碰
    '<img data-src="图1.png">',
    '<img srcset="图1.png 2x">',
    '<p>图1.png</p>',
  ].join('\n')
  assert.equal(await inlineWebImages(task, doc, keep), keep)
  // 网页自己在任务文件夹外面（材料指回的用户原文件）：旁边的图不放行
  assert.equal(await inlineWebImages(task, join(root, '原网页.html'), '<img src="外面.png">'), '<img src="外面.png">')
})

test('上限：每张 5 MB、合计 20 MB（同一张出现几次算几次）、最多 50 处；超了的原样留着，后面小的照样内联', async () => {
  const { task, doc } = setup()
  assert.equal(WEB_IMAGE_MAX, 5 * 1024 * 1024)
  assert.equal(WEB_IMAGES_TOTAL, 20 * 1024 * 1024)
  assert.equal(WEB_IMAGES_COUNT, 50)
  writeFileSync(join(task, '大.png'), Buffer.alloc(WEB_IMAGE_MAX + 1))
  writeFileSync(join(task, '四兆.png'), Buffer.alloc(4 * 1024 * 1024))
  const big = await inlineWebImages(task, doc, '<img src="大.png"><img src="图1.png">')
  assert.deepEqual(srcs(big), ['大.png', data('image/png', 'png-1')])
  // 4 MB 的出现 6 次：前 5 次正好 20 MB，第 6 次超了
  const total = await inlineWebImages(task, doc, '<img src="四兆.png">'.repeat(6))
  assert.deepEqual(srcs(total).map((one) => one.startsWith('data:image/png;base64,')), [true, true, true, true, true, false])
  const many = await inlineWebImages(task, doc, '<img src="图1.png">'.repeat(WEB_IMAGES_COUNT + 3))
  assert.equal(srcs(many).filter((one) => one.startsWith('data:')).length, WEB_IMAGES_COUNT)
  assert.deepEqual(srcs(many).slice(WEB_IMAGES_COUNT), ['图1.png', '图1.png', '图1.png'])
})

test('主进程：网页先内联本地图再套 CSP（CSP 不改，还是只放 img-src data:）；读图全是异步的', () => {
  const SHELL = read('shell.mjs')
  assert.match(SHELL, /if \(kind === 'web'\) return \{ ok: true, view: 'web', srcdoc: srcdocFor\(await inlineWebImages\(current\.taskFolder, path, read\.text\)\) \}/)
  assert.match(srcdocFor(''), /img-src data:;/)
  assert.equal(/Sync\(/.test(read('read.mjs')), false)
})
