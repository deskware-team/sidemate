// 对话里统计图上的数字（深测办公组 P1-6）：原来折线图每个点都写一个 6 位数，2 家店 × 12 个月就是 24 个、
// 加合计 3 条线 36 个，挤在一起、压在线上；柱状图类别多的时候柱顶的数也叠。
// 现在：单线点少时照旧每个点都写；别的时候每条线只写最后一个点、最高、最低，标签之间不压、不压线、不出图；
// 柱子写不开时每组只写最高最低；每个点、每根柱子上有悬停提示（数照样看得到）。
// 用报告里那份数据（inputs\月度销售.csv）画一遍，量 ch-val 那几个字的框。

import assert from 'node:assert/strict'
import test from 'node:test'
import { barLabels, categoryStep, lineLabels, textWidth } from '../../app/task/chart-math.mjs'

// 一个够用的假 SVG / HTML DOM：建节点、属性、append、textContent
class Node {
  constructor(tag) { this.tag = tag; this.attrs = {}; this.children = []; this.text = ''; this.className = '' }
  setAttribute(k, v) { this.attrs[k] = String(v) }
  getAttribute(k) { return this.attrs[k] ?? null }
  append(...kids) { this.children.push(...kids) }
  set textContent(v) { this.text = String(v) }
  get textContent() { return this.text + this.children.map((one) => one.textContent).join('') }
  all(pred, out = []) { for (const one of this.children) { if (pred(one)) out.push(one); one.all(pred, out) } return out }
}
globalThis.document = { createElementNS: (_ns, tag) => new Node(tag), createElement: (tag) => new Node(tag) }
const { chartEl } = await import('../../app/task/chart-svg.js')

const EAST = [111796, 104324, 89337, 153883, 111389, 148207, 98301, 112998, 134564, 98260, 94964, 157504]
const SOUTH = [117347, 110699, 124750, 90845, 111280, 138099, 120624, 108784, 158304, 100375, 115353, 89585]
const TOTAL = EAST.map((v, i) => v + SOUTH[i])
const MONTHS = Array.from({ length: 12 }, (_, i) => `${i + 1}月`)
const MONTHS_ISO = Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, '0')}`)

const svgOf = (spec) => chartEl(spec).all((one) => one.tag === 'svg')[0]
// 图上写的数（ch-val）：照估的字宽量成框（基线往上 0.8 个字高、往下 0.25 个）
function valueBoxes(svg) {
  return svg.all((one) => one.tag === 'text' && one.attrs.class === 'ch-val').map((one) => {
    const x = Number(one.attrs.x)
    const y = Number(one.attrs.y)
    const w = textWidth(one.text, 10)
    return { text: one.text, left: x - w / 2, right: x + w / 2, top: y - 8, bottom: y + 2.5 }
  })
}
const overlap = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
function crosses(box, a, b) {
  const steps = 200
  for (let k = 0; k <= steps; k += 1) {
    const x = a.x + ((b.x - a.x) * k) / steps
    const y = a.y + ((b.y - a.y) * k) / steps
    if (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom) return true
  }
  return false
}
function lineSegments(svg) {
  const out = []
  for (const one of svg.all((n) => n.tag === 'polyline')) {
    const pts = one.attrs.points.split(' ').map((p) => { const [x, y] = p.split(',').map(Number); return { x, y } })
    for (let i = 1; i < pts.length; i += 1) out.push([pts[i - 1], pts[i]])
  }
  return out
}
function assertClean(svg, name) {
  const boxes = valueBoxes(svg)
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) assert.equal(overlap(boxes[i], boxes[j]), false, `${name}：${boxes[i].text} 和 ${boxes[j].text} 叠在一起`)
    for (const [a, b] of lineSegments(svg)) assert.equal(crosses(boxes[i], a, b), false, `${name}：${boxes[i].text} 压在线上`)
    assert.ok(boxes[i].left >= 56 && boxes[i].right <= 640 && boxes[i].top >= 0 && boxes[i].bottom <= 210, `${name}：${boxes[i].text} 出了图`)
  }
  return boxes
}

test('报告里那张：2 家店 × 12 个月的折线图，写出来的数不叠、不压线、不出图；每条线的最后一个点都写了', () => {
  for (const categories of [MONTHS, MONTHS_ISO]) {
    const svg = svgOf({ type: 'line', title: '各月销售额', unit: '元', categories, series: [{ name: '东湖店', data: EAST }, { name: '南站店', data: SOUTH }] })
    const boxes = assertClean(svg, '两条线')
    assert.ok(boxes.length >= 2 && boxes.length <= 6, `写了 ${boxes.length} 个`)
    const texts = boxes.map((one) => one.text)
    assert.ok(texts.includes('157,504'), '东湖店最后一个点（也是最高）')
    assert.ok(texts.includes('89,585'), '南站店最后一个点（也是最低）')
  }
})

test('重跑那张：加上合计 3 条线，照样不叠、不压线', () => {
  const svg = svgOf({ type: 'line', categories: MONTHS, series: [{ name: '东湖店', data: EAST }, { name: '南站店', data: SOUTH }, { name: '合计', data: TOTAL }] })
  const boxes = assertClean(svg, '三条线')
  assert.ok(boxes.length >= 3 && boxes.length <= 9, `写了 ${boxes.length} 个`)
  assert.ok(boxes.some((one) => one.text === '247,089'), '合计的最后一个点写了')
})

test('每个点上有悬停提示：哪个月、哪家店、多少（不写在图上的数悬停也看得到）', () => {
  const svg = svgOf({ type: 'line', categories: MONTHS, series: [{ name: '东湖店', data: EAST }, { name: '南站店', data: SOUTH }] })
  const dots = svg.all((one) => one.tag === 'circle')
  assert.equal(dots.length, 24)
  assert.equal(dots[3].all((one) => one.tag === 'title')[0].text, '4月 · 东湖店：153,883')
  const bars = svgOf({ type: 'bar', categories: ['东湖店', '南站店'], series: [{ name: '', data: [3, 4] }] }).all((one) => one.tag === 'rect')
  assert.equal(bars[1].all((one) => one.tag === 'title')[0].text, '南站店：4')
})

test('单线、点不多：照旧每个点上头都写（位置跟原来一样，点上方 8）', () => {
  const svg = svgOf({ type: 'line', categories: ['一季度', '二季度', '三季度', '四季度'], series: [{ name: '营收', data: [120, 180, 150, 210] }] })
  const texts = svg.all((one) => one.tag === 'text' && one.attrs.class === 'ch-val')
  assert.deepEqual(texts.map((one) => one.text), ['120', '180', '150', '210'])
  const dots = svg.all((one) => one.tag === 'circle')
  texts.forEach((one, i) => {
    assert.equal(Number(one.attrs.x), Number(dots[i].attrs.cx))
    assert.equal(Number(one.attrs.y), Number(dots[i].attrs.cy) - 8)
  })
})

test('柱状图：类别多、两组时柱顶的数写不开，只写每组最高最低，不叠、不压别的柱子；类别少时照旧每根都写', () => {
  const svg = svgOf({ type: 'bar', categories: MONTHS, series: [{ name: '东湖店', data: EAST }, { name: '南站店', data: SOUTH }] })
  const boxes = valueBoxes(svg)
  assert.ok(boxes.length >= 2 && boxes.length <= 4, `写了 ${boxes.length} 个`)
  const rects = svg.all((one) => one.tag === 'rect').map((one) => ({ left: Number(one.attrs.x), right: Number(one.attrs.x) + Number(one.attrs.width), top: Number(one.attrs.y), bottom: Number(one.attrs.y) + Number(one.attrs.height) }))
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) assert.equal(overlap(boxes[i], boxes[j]), false)
    assert.equal(rects.some((r) => overlap(boxes[i], r)), false, `${boxes[i].text} 压在柱子上`)
  }
  assert.ok(boxes.some((one) => one.text === '158,304'))
  const few = svgOf({ type: 'bar', categories: ['东湖店', '南站店', '北门店'], series: [{ name: '本周', data: [2160, 1980, 1200] }] })
  assert.deepEqual(valueBoxes(few).map((one) => one.text), ['2,160', '1,980', '1,200'])
})

test('横轴上的名字写不开时隔一个写一个；写得开就都写', () => {
  assert.equal(categoryStep(MONTHS, 47.5, 11), 1)
  assert.equal(categoryStep(MONTHS_ISO, 47.5, 11), 2)
  const svg = svgOf({ type: 'line', categories: MONTHS_ISO, series: [{ name: '东湖店', data: EAST }] })
  const cats = svg.all((one) => one.tag === 'text' && one.attrs.class === 'ch-cat').map((one) => one.text)
  assert.deepEqual(cats, ['2026-01', '2026-03', '2026-05', '2026-07', '2026-09', '2026-11'])
})

test('算位置的纯函数：放不下就不写，不硬塞', () => {
  // 两个点挤在一块、框又小：能放几个放几个，放下的互相不压
  const lines = [[{ x: 100, y: 50, value: 123456 }, { x: 104, y: 52, value: 123457 }], [{ x: 100, y: 54, value: 223456 }, { x: 104, y: 56, value: 223457 }]]
  const placed = lineLabels(lines, { bounds: { left: 60, right: 160, top: 0, bottom: 70 } })
  for (let i = 0; i < placed.length; i += 1) {
    for (let j = i + 1; j < placed.length; j += 1) {
      const a = placed[i]
      const b = placed[j]
      const wa = textWidth(a.text, 10)
      const wb = textWidth(b.text, 10)
      assert.equal(overlap({ left: a.x - wa / 2, right: a.x + wa / 2, top: a.y - 8, bottom: a.y + 2.5 }, { left: b.x - wb / 2, right: b.x + wb / 2, top: b.y - 8, bottom: b.y + 2.5 }), false)
    }
  }
  assert.deepEqual(lineLabels([], { bounds: { left: 0, right: 10, top: 0, bottom: 10 } }), [])
  assert.deepEqual(barLabels([], { bounds: { left: 0, right: 10, top: 0, bottom: 10 } }), [])
})
