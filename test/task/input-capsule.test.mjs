// 任务窗输入胶囊：在胶囊里文字框以外的地方按鼠标（右键想粘贴、点到小签那一排的空白）不能把焦点拿走，
// 不然空着的胶囊会收回去；在页面别处点、切到别的程序照旧。真窗口里的前后对比见 tmp 的 rclick-check（不进仓）。
// 这里看页面脚本里那两段还在：读源码，不起窗口。

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const page = readFileSync(new URL('../../app/task/task.js', import.meta.url), 'utf8')

test('胶囊里按下鼠标：展开着、不是点在文字框上，右键哪里都不挪焦点，左键只在点不了的空白处不挪', () => {
  const block = page.slice(page.indexOf("els.inputwrap.addEventListener('mousedown'"))
  assert.ok(block.length > 0, '胶囊上有 mousedown')
  assert.match(block, /if \(!inputOpen \|\| event\.target === els\.input\) return/)
  assert.match(block, /if \(event\.button === 2 \|\| !event\.target\.closest\('button, a, input, textarea, select'\)\) event\.preventDefault\(\)/)
})

test('文字框失焦：整个窗口没焦点（切去别的程序）时不收；页面里点了别处、又没字才收', () => {
  assert.match(page, /els\.input\.addEventListener\('blur', \(\) => \{\s*if \(!document\.hasFocus\(\)\) return\s*if \(inputOpen && !els\.input\.value\.trim\(\)\) setInputOpen\(false\)/)
})
