// 预览窗左栏的样子：颜色和尺寸都写在 app/preview/page.css 里，
// 代码只挂 data-kind。这里读那份 CSS，盯住每种类型的颜色和几个关键数字。

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { nameParts, rowNote, rowTitle, sortGroups } from '../../app/preview/model.mjs'

const CSS = readFileSync(fileURLToPath(new URL('../../app/preview/page.css', import.meta.url)), 'utf8')
const PAGE = readFileSync(fileURLToPath(new URL('../../app/preview/page.js', import.meta.url)), 'utf8')
const VIEWS = readFileSync(fileURLToPath(new URL('../../app/preview/page-views.js', import.meta.url)), 'utf8')

// 每种类型的底色和字色
const KIND_COLORS = {
  word: ['#e2e8f1', '#3b5b8c'],
  ppt: ['#f3e3dc', '#a24a2c'],
  excel: ['#e0ece3', '#2f6a45'],
  pdf: ['#f1dfdf', '#9a3b3b'],
  image: ['#eae4f1', '#67508c'],
  web: ['#dfecea', '#2f6966'],
  text: ['#e9e3d6', '#5f5a52'],
  zip: ['#e9e3d6', '#5f5a52'],
  file: ['#e9e3d6', '#5f5a52'],
}

test('每种类型都有颜色（底色 + 字色）', () => {
  for (const [kind, [bg, ink]] of Object.entries(KIND_COLORS)) {
    const rule = CSS.split('}').find((one) => one.includes(`[data-kind="${kind}"]`))
    assert.ok(rule, `page.css 里没有 [data-kind="${kind}"] 的规则`)
    assert.ok(rule.includes(bg), `${kind} 的底色不是 ${bg}`)
    assert.ok(rule.includes(ink), `${kind} 的字色不是 ${ink}`)
  }
})

test('材料那一组的类型块只描边，字色还是类型自己的', () => {
  const rule = CSS.split('}').find((one) => one.includes('#material-list .badge'))
  assert.ok(rule, 'page.css 里没有材料组类型块的规则')
  assert.match(rule, /background:\s*transparent/)
  assert.match(rule, /border:\s*1px solid #d6cfc1/)
})

test('选中行：白底 + 内描边 + 外阴影，行高不变', () => {
  const rule = CSS.split('}').find((one) => one.includes('#files li.active'))
  assert.ok(rule, 'page.css 里没有选中行的规则')
  assert.match(rule, /background:\s*var\(--face\)/)
  assert.match(rule, /inset 0 0 0 1px/)
  assert.match(rule, /0 1px 3px rgba\(34, 32, 28, 0\.08\)/)
})

test('左栏底色、分隔线、行距', () => {
  const side = CSS.split('}').find((one) => one.includes('#files {'))
  assert.match(side, /background:\s*var\(--side\)/)
  assert.match(CSS, /--side:\s*#f0ebe1/)
  assert.match(CSS, /padding:\s*12px 10px/)
  const divider = CSS.split('}').find((one) => one.includes('#files .divider'))
  assert.match(divider, /border-top:\s*1px solid #e0d9cc/)
  assert.match(divider, /margin:\s*10px 8px/)
  assert.match(CSS, /#files ul \{[^}]*gap:\s*2px/)
})

test('分组标题：名字 + 个数', () => {
  const title = CSS.split('}').find((one) => one.includes('#files h2'))
  assert.match(title, /font-size:\s*11px/)
  assert.match(title, /font-weight:\s*500/)
  assert.match(title, /color:\s*var\(--sub\)/)
  assert.match(title, /margin:\s*0 0 4px 8px/)
  const count = CSS.split('}').find((one) => one.includes('#files .group-count'))
  assert.match(count, /color:\s*#a39b8c/)
  assert.match(count, /font-weight:\s*400/)
  assert.match(title, /gap:\s*6px/)
})

test('一组没有文件就整组藏起来（标题、个数、列表都不显示）', () => {
  assert.match(PAGE, /doneGroup\.hidden\s*=\s*!meta\.showDone/)
  assert.match(PAGE, /materialGroup\.hidden\s*=\s*!meta\.showMaterial/)
})

test('名字、说明太长截成「…」：行上有系统提示，一行全名一行全的说明', () => {
  const name = '十一月报销单-扫描件-第二版-最终版.pdf'
  assert.equal(rowTitle(name, rowNote('pdf', true, true)), `${name}\nPDF · 文件已移动或删除`)
  assert.equal(rowTitle('报告.docx', 'Word'), '报告.docx\nWord')
  assert.equal(rowTitle('报告.docx', ''), '报告.docx')
  // 页面：每一行挂上 title（跟行里显示的说明是同一句；行在 page-views.js 里建）
  assert.match(VIEWS, /row\.title = rowTitle\(one\.name, note\.textContent\)/)
  // 上条的文件名也一样
  assert.match(PAGE, /els\.name\.title = text/)
  // 名字截中间（前一截省略、后一截一直显示），说明还是截成「…」
  assert.match(CSS, /\.row-name \.head \{[^}]*text-overflow:\s*ellipsis/)
  assert.match(CSS, /\.row-name \.tail \{[^}]*flex:\s*none/)
  assert.match(CSS, /\.row-note \{[^}]*text-overflow:\s*ellipsis/)
})

test('长名字截中间、留结尾：「关于二〇二六…（终稿）.docx」；标题条换行显示全名', () => {
  const base = '关于二〇二六年度第四季度全市重点项目建设推进情况及下一步工作安排的报告'
  assert.deepEqual(nameParts(`${base}（终稿）.docx`), { head: base, tail: '（终稿）.docx' })
  assert.deepEqual(nameParts(`${base}（征求意见稿）.docx`), { head: base, tail: '（征求意见稿）.docx' })
  // 没有括号：留扩展名和前面 4 个字
  assert.deepEqual(nameParts(`${base}.docx`), { head: base.slice(0, -4), tail: `${base.slice(-4)}.docx` })
  // 短名字不拆
  assert.deepEqual(nameParts('报告.docx'), { head: '报告.docx', tail: '' })
  assert.deepEqual(nameParts('没有扩展名的很长很长很长的名字'), { head: '没有扩展名的很长很长很', tail: '长的名字' })
  // 拼回去就是原名
  for (const name of [`${base}（终稿）.docx`, 'a.b.c.d.pptx', '[v2]草稿-第三版-修改.md', '']) {
    const parts = nameParts(name)
    assert.equal(parts.head + parts.tail, name)
  }
  assert.match(VIEWS, /const parts = nameParts\(one\.name\)/)
  assert.doesNotMatch(CSS.split('}').find((one) => one.includes('#head-name {')), /white-space:\s*nowrap|text-overflow/)
  assert.match(CSS, /#head-name \{[^}]*overflow-wrap:\s*anywhere/)
})

test('成品按时间倒序（模型刚做好的在最上面）；两组能折起来；选中的那一行滚到看得见', () => {
  const sorted = sortGroups({ done: [{ name: 'a', mtime: 1 }, { name: 'c', mtime: 3 }, { name: 'b', mtime: 2 }], material: [{ name: 'z' }, { name: 'y' }] })
  assert.deepEqual(sorted.done.map((one) => one.name), ['c', 'b', 'a'])
  assert.deepEqual(sorted.material.map((one) => one.name), ['z', 'y'])
  assert.match(PAGE, /group\.classList\.toggle\('folded', folded\.has\(id\)\)/)
  assert.match(CSS, /#files \.group\.folded ul \{ display: none; \}/)
  assert.match(PAGE, /if \(on && scroll\) row\.scrollIntoView\(\{ block: 'nearest' \}\)/)
})

test('文件已移动或删除：右上角三个钮（打开 / 在文件夹里显示 / 另存为）灰掉', () => {
  assert.match(PAGE, /actions: \['btn-open', 'btn-reveal', 'btn-save'\]/)
  const sync = PAGE.slice(PAGE.indexOf('function syncActions('), PAGE.indexOf('function showMissing('))
  assert.match(sync, /const off = !current\.path \|\| current\.missing/)
  assert.match(sync, /button\.disabled = off/)
  // 每次换一份都重算（missing 的在 select 里就灰掉，不等主进程）
  const select = PAGE.slice(PAGE.indexOf('async function select('), PAGE.indexOf('async function init('))
  assert.ok(select.indexOf('syncActions()') > 0 && select.indexOf('syncActions()') < select.indexOf('if (current.missing)'))
  // 列出来以后原文件才不在的（主进程回 missing）：也灰掉
  const render = PAGE.slice(PAGE.indexOf('function render('), PAGE.indexOf('async function select('))
  assert.match(render, /back\?\.code === 'missing'\) \{\s*current\.missing = true\s*syncActions\(\)/)
  // 灰掉的样子，悬停不变色
  assert.match(CSS, /button\.btn:disabled \{[^}]*cursor:\s*default/)
  assert.match(CSS, /button\.btn:hover:not\(:disabled\)/)
})

test('桌伴说明里预览那几个钮照界面实际写：侧栏预览只有「用电脑上的程序打开」「另存为」，「在文件夹里显示」在成品卡的右键里', () => {
  const guide = readFileSync(fileURLToPath(new URL('../../app/bots/sidemate-guide.md', import.meta.url)), 'utf8')
  assert.ok(!guide.includes('右上角有三个钮'), '侧栏预览里那个钮是藏着的（page.css 的 body.embed #btn-reveal），说明不能这么写')
  assert.ok(guide.includes('右上角有两个钮'), guide)
  assert.ok(guide.includes('成品卡上右键'), '要说清「在文件夹里显示」在成品卡的右键里')
  assert.match(CSS, /body\.embed #btn-reveal \{ display: none; \}/)
})

test('Excel 工作表标签：重画前先清掉上一次的标签和图，一进来默认选第一张表', () => {
  const body = PAGE.slice(PAGE.indexOf('function renderImages'), PAGE.indexOf('function render('))
  assert.match(body, /els\.sheets\.textContent = ''/)
  assert.match(body, /els\.content\.textContent = ''/)
  assert.match(body, /if \(sheet === '' && names\.length > 0\) sheet = names\[0\]/)
})
