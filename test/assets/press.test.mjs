// 按下反馈（app/assets/press.css）每个窗口都要引：漏了的窗口按钮点下去又没感觉了。小岛自己有一套，不引
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

const app = join(import.meta.dirname, '..', '..', 'app')

function pages() {
  return readdirSync(app, { recursive: true })
    .filter((name) => name.endsWith('.html') && !/^(pet|vendor|skills)/.test(name))
    .map((name) => join(app, name))
}

test('每个窗口都引按下反馈的样式，而且排在自己的样式前面', () => {
  const list = pages()
  assert.ok(list.length >= 6, list.join('\n'))
  for (const page of list) {
    const html = readFileSync(page, 'utf8')
    const press = html.indexOf('href="../assets/press.css"')
    assert.ok(press >= 0, `${page} 没引 press.css`)
    const own = html.search(/<link rel="stylesheet" href="(?!\.\.\/assets\/press\.css)/)
    if (own >= 0) assert.ok(press < own, `${page} 里 press.css 要排在自己的样式前面`)
  }
})

test('按下时用单独的 scale 属性、不碰 transform；关了动画就不缩', () => {
  const css = readFileSync(join(app, 'assets', 'press.css'), 'utf8')
  assert.match(css, /scale: \.96/)
  assert.doesNotMatch(css.replace(/\/\*[\s\S]*?\*\//g, ''), /transform/)
  assert.match(css, /prefers-reduced-motion: reduce[\s\S]*scale: none/)
})
