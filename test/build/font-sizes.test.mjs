// 字号统一：正文 14 号、小字 12 号，就这两档（任务窗已经这样了）
//
// 这里把首次运行窗口、设置窗、任务窗的 css 扫一遍：所有 font-size
// （含 var(--fs-*) 变量的值、font 简写里写的号）只能是 12px 或 14px。
// 白名单里的是窗口标题号和数据展示的大数字（用量的总数、体验码那种）。
//
// 顺带算一下给人读的小字的对比度（WCAG）：底色上的字至少 4.5:1。

import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))

// 要扫的 css
const FILES = [
  'app/byok/page.css',
  'app/settings/page.css',
  'app/settings/about.css',
  'app/settings/feedback.css',
  'app/settings/usage.css',
  'app/settings/code-boxes.css',
  'app/task/task.css',
]

// 白名单：文件 → { 选择器: 允许的字号 }
const ALLOW = {
  'app/byok/page.css': {
    h1: '22px', // 首次运行窗口的大标题
    '#about h1': '22px',
    '.sample-code': '18px', // 物料卡上那串码的样子（图片里的字）
    '.wx-code': '26px', // 要照着输的设备码
  },
  'app/settings/page.css': {
    h1: '18px', // 设置页标题
    '#doc-title': '18px',
    '.pass-big .pct': '30px', // 本周已用的百分比
    '.wx-code': '26px', // 要照着输的设备码
  },
  'app/settings/code-boxes.css': {
    '.code-boxes input.code-box': '17px', // 输体验码的四格，等宽数字
  },
  'app/settings/usage.css': {
    '#usage-detail .um-total': '32px', // 用量页的大数字
  },
  'app/task/task.css': {
    // 0.4 的「全部对话」整页（0.5 里打不开了，留着不动）
    '#allpage .apsearch input': '13px',
    '#allpage .apback': '16px', // 返回箭头
    // 图表里的刻度、数值（画在图里的字）
    '.ch-tick': '11px',
    '.ch-unit': '11px',
    '.ch-cat': '11px',
    '.ch-val': '10px',
    '.ch-pct': '11px',
  },
}

function stripComments(t) {
  return t.replace(/\/\*[\s\S]*?\*\//g, '')
}

// 把 css 拆成 { 选择器, 里面的声明 }；@media 里面的规则照样收进来
function parseRules(text) {
  const out = []
  let i = 0
  while (i < text.length) {
    const open = text.indexOf('{', i)
    if (open < 0) break
    const sel = text.slice(i, open).trim()
    let depth = 1
    let j = open + 1
    while (j < text.length && depth) {
      if (text[j] === '{') depth++
      else if (text[j] === '}') depth--
      j++
    }
    const body = text.slice(open + 1, j - 1)
    if (sel.startsWith('@')) out.push(...parseRules(body))
    else out.push({ sel, body })
    i = j
  }
  return out
}

function decls(body) {
  const out = []
  for (const decl of body.split(';')) {
    const idx = decl.indexOf(':')
    if (idx < 0) continue
    out.push({ prop: decl.slice(0, idx).trim(), value: decl.slice(idx + 1).trim() })
  }
  return out
}

// 变量表：--fs-small: 12px 这种
function collectVars(files) {
  const vars = new Map()
  for (const f of files) {
    for (const rule of parseRules(stripComments(f.text))) {
      for (const d of decls(rule.body)) {
        if (!d.prop.startsWith('--')) continue
        const m = d.value.match(/(\d+(?:\.\d+)?)px/)
        if (m) vars.set(d.prop, m[1] + 'px')
      }
    }
  }
  return vars
}

// 一条规则里的字号：font-size 的值，和 font 简写里写的号
function ruleSizes(rule, vars) {
  const out = []
  for (const d of decls(rule.body)) {
    let size = null
    if (d.prop === 'font-size') size = d.value
    else if (d.prop === 'font') {
      const m = d.value.match(/(\d+(?:\.\d+)?)px/)
      if (m) size = m[1] + 'px'
    }
    if (!size) continue
    if (!/px$/.test(size) && !/^var\(/.test(size)) continue // inherit 之类的跟着上面走，不管
    const vm = size.match(/var\((--[a-z0-9-]+)\)/)
    if (vm) size = vars.get(vm[1]) || size
    out.push(size)
  }
  return out
}

test('字号只有 12 和 14（白名单里的标题号、大数字除外）', () => {
  const files = FILES.map((rel) => ({ rel, text: fs.readFileSync(path.join(ROOT, rel), 'utf8') }))
  const vars = collectVars(files)
  const problems = []
  const used = new Set()
  for (const f of files) {
    const allow = ALLOW[f.rel] || {}
    for (const rule of parseRules(stripComments(f.text))) {
      for (const size of ruleSizes(rule, vars)) {
        for (const sel of rule.sel.split(',').map((s) => s.trim())) {
          if (size === '12px' || size === '14px') continue
          if (allow[sel] === size) {
            used.add(f.rel + '|' + sel)
            continue
          }
          problems.push(`${f.rel}：${sel} → ${size}`)
        }
      }
    }
  }
  assert.deepEqual(problems, [], '这些地方用了 12/14 以外的字号：\n' + problems.join('\n'))

  const stale = []
  for (const [rel, map] of Object.entries(ALLOW)) {
    for (const [sel, size] of Object.entries(map)) {
      if (!used.has(rel + '|' + sel)) stale.push(`${rel}：${sel}（${size}）`)
    }
  }
  assert.deepEqual(stale, [], '白名单里这几条已经没人用了，删掉：\n' + stale.join('\n'))
})

// 对比度：WCAG 的算法（相对亮度比）
function luminance(hex) {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)))
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
}
function contrast(a, b) {
  const l1 = luminance(a)
  const l2 = luminance(b)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

// 一个文件里的颜色变量
function colorVars(rel) {
  const text = fs.readFileSync(path.join(ROOT, rel), 'utf8')
  const out = {}
  for (const rule of parseRules(stripComments(text))) {
    for (const d of decls(rule.body)) {
      if (!d.prop.startsWith('--')) continue
      const m = d.value.match(/^#[0-9a-f]{6}$/i)
      if (m) out[d.prop] = m[0].toLowerCase()
    }
  }
  return out
}

test('给人读的小字在底色上看得清（对比度至少 4.5:1）', () => {
  const byok = colorVars('app/byok/page.css')
  const settings = colorVars('app/settings/page.css')
  const pairs = [
    ['首次运行窗口的小字（米色底）', byok['--muted'], byok['--paper']],
    ['首次运行窗口的小字（白底）', byok['--muted'], byok['--white']],
    ['设置窗的小字（米色底）', settings['--sub'], settings['--bg']],
    ['设置窗的小字（白底）', settings['--sub'], settings['--face']],
    ['设置窗的注释小字（米色底）', settings['--note'], settings['--bg']],
    ['设置窗的注释小字（白底）', settings['--note'], settings['--face']],
  ]
  const low = []
  const lines = []
  for (const [name, fg, bg] of pairs) {
    const ratio = contrast(fg, bg)
    lines.push(`${name}：${fg} 在 ${bg} 上 ${ratio.toFixed(2)}:1`)
    if (ratio < 4.5) low.push(name)
  }
  assert.deepEqual(low, [], '这些小字看不清：\n' + lines.join('\n'))
})
