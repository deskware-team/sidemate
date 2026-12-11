// 小岛右键菜单摆在哪、多大（app/pet/menu.mjs 的 menuBounds / panelHeight），键盘怎么走（app/pet/menu/nav.mjs）。
// 面板左上角贴着鼠标；靠屏幕右边、下边就翻到鼠标另一边，再不行贴着工作区边往里收，不出屏；
// 字号档位放大时整个按比例放大。坐标都是逻辑坐标（Electron 的 DIP），125% / 150% 缩放、副屏在左边（负坐标）都一样算。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { MENU, menuBounds, panelHeight, petMenuItems } from '../../app/pet/menu.mjs'
import { moveTo } from '../../app/pet/menu/nav.mjs'

const withNews = petMenuItems({})
// 面板在窗里的那块（窗四周是给阴影留的透明余量）
const panelOf = (b, scale = 1) => ({
  x: b.x + Math.round(MENU.side * scale),
  y: b.y + Math.round(MENU.top * scale),
  width: b.width - Math.round(MENU.side * scale) * 2,
  height: b.height - Math.round(MENU.top * scale) - Math.round(MENU.bottom * scale),
})
const inside = (p, work) => p.x >= work.x && p.y >= work.y && p.x + p.width <= work.x + work.width && p.y + p.height <= work.y + work.height

test('面板多高：上下各留 4，一行 32，分隔线 9（设置、置顶、退出三行）', () => {
  assert.equal(panelHeight(withNews), 4 * 2 + 3 * 32 + 9)
  // 每行不矮于 32
  assert.ok(MENU.row >= 32)
})

test('页面的尺寸跟 MENU 对得上（改了一边忘了另一边，窗就裁掉菜单或多出一块）', () => {
  const css = readFileSync(new URL('../../app/pet/menu/page.css', import.meta.url), 'utf8')
  assert.match(css, new RegExp(`body \\{\\s*padding: ${MENU.top}px ${MENU.side}px ${MENU.bottom}px;`))
  assert.match(css, new RegExp(`#menu \\{\\s*width: ${MENU.width}px; padding: ${MENU.pad}px;`))
  assert.match(css, new RegExp(`\\.row \\{\\s*position: relative; height: ${MENU.row}px;`))
  assert.match(css, new RegExp(`\\.sep \\{ height: 1px; margin: ${(MENU.sep - 1) / 2}px 10px;`))
})

test('平常：面板左上角就在鼠标那儿', () => {
  const work = { x: 0, y: 40, width: 1920, height: 1000 }
  const b = menuBounds({ cursor: { x: 900, y: 52 }, items: withNews, work })
  assert.deepEqual(panelOf(b), { x: 900, y: 52, width: 148, height: panelHeight(withNews) })
})

test('靠屏幕右边：翻到鼠标左边；靠底边：翻到鼠标上面；都不出屏', () => {
  const work = { x: 0, y: 0, width: 1920, height: 1040 }
  const right = panelOf(menuBounds({ cursor: { x: 1900, y: 10 }, items: withNews, work }))
  assert.equal(right.x + right.width, 1900, '右边放不下：面板右边贴着鼠标')
  assert.equal(right.y, 10)
  const bottom = panelOf(menuBounds({ cursor: { x: 300, y: 1000 }, items: withNews, work }))
  assert.equal(bottom.y + bottom.height, 1000, '下边放不下：面板底边贴着鼠标')
  for (const cursor of [{ x: 1919, y: 1039 }, { x: 0, y: 0 }, { x: 60, y: 120 }, { x: 1919, y: 0 }]) {
    assert.ok(inside(panelOf(menuBounds({ cursor, items: withNews, work })), work), JSON.stringify(cursor))
  }
})

test('鼠标在工作区外面（全屏程序盖住任务栏时小岛挂在整块屏顶边）：收回工作区里', () => {
  const work = { x: 0, y: 48, width: 1920, height: 1032 } // 任务栏在上面
  const p = panelOf(menuBounds({ cursor: { x: 960, y: 2 }, items: withNews, work }))
  assert.deepEqual([p.x, p.y], [960, 48])
})

test('字号档位放大：面板、阴影余量一起按比例放大，位置照样贴着鼠标、不出屏', () => {
  const work = { x: 0, y: 0, width: 1280, height: 680 }
  for (const scale of [0.9, 1, 1.15, 1.3]) {
    const b = menuBounds({ cursor: { x: 640, y: 12 }, items: withNews, scale, work })
    const p = panelOf(b, scale)
    assert.equal(p.width, Math.round(148 * scale))
    assert.equal(p.height, Math.round(panelHeight(withNews) * scale))
    assert.deepEqual([p.x, p.y], [640, 12])
    const edge = panelOf(menuBounds({ cursor: { x: 1279, y: 679 }, items: withNews, scale, work }), scale)
    assert.ok(inside(edge, work), `scale ${scale}`)
  }
})

test('多块屏：副屏在左边（负坐标）、在上面，照那块屏的工作区收', () => {
  // 150% 缩放的笔记本 2560×1600 → 逻辑 1707×1067；左边一块 100% 的 1920×1080
  const left = { x: -1920, y: 0, width: 1920, height: 1040 }
  const p = panelOf(menuBounds({ cursor: { x: -10, y: 5 }, items: withNews, work: left }))
  assert.equal(p.x + p.width, -10, '副屏右边缘：翻到鼠标左边，不跑到主屏上去')
  assert.ok(inside(p, left))
  const above = { x: 200, y: -1067, width: 1707, height: 1019 }
  const q = panelOf(menuBounds({ cursor: { x: 1900, y: -1060 }, items: withNews, work: above }))
  assert.ok(inside(q, above))
  assert.equal(q.y, -1060)
})

test('键盘：上下键走、首尾相接，Tab 跟下键一样，Home / End 到头；一行都没亮时下键到第一行、上键到最后一行', () => {
  assert.equal(moveTo(5, -1, 'ArrowDown'), 0)
  assert.equal(moveTo(5, -1, 'ArrowUp'), 4)
  assert.equal(moveTo(5, 0, 'ArrowDown'), 1)
  assert.equal(moveTo(5, 4, 'ArrowDown'), 0)
  assert.equal(moveTo(5, 0, 'ArrowUp'), 4)
  assert.equal(moveTo(5, 2, 'Tab'), 3)
  assert.equal(moveTo(5, 2, 'Tab', true), 1)
  assert.equal(moveTo(5, 3, 'Home'), 0)
  assert.equal(moveTo(5, 1, 'End'), 4)
  assert.equal(moveTo(5, 1, 'a'), null)
  assert.equal(moveTo(0, -1, 'ArrowDown'), null)
})
