// 「往下滚到底」那条提示：红字 + 滚到底后只是看不见，弹窗高度不变。这里只读文件里的文字，不开窗口。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8')

test('设置里的须知弹窗：提示是红字，滚到底后用 visibility 藏（弹窗不变矮）', () => {
  const css = read('app/settings/page.css')
  const hint = css.match(/\.pass-dialog \.pass-hint \{[^}]*\}/)?.[0] || ''
  assert.match(hint, /color: var\(--accent\)/, '提示还是灰的')
  assert.match(hint, /font-weight: 500/)
  assert.match(css, /\.pass-dialog \.pass-hint\.gone \{[^}]*visibility: hidden/, '藏提示要靠 visibility，不能把元素从布局里拿掉')
  const js = read('app/settings/user-view.js')
  assert.doesNotMatch(js, /hint\.hidden = true/, '还在用 hidden，弹窗会矮一截')
  assert.match(js, /hint\.classList\.add\('gone'\)/)
})

test('首次运行页：提示也是红字，且绝对定位（藏了不影响全文框和按钮的位置）', () => {
  const css = read('app/byok/page.css')
  const hint = css.match(/#pass-scroll-hint \{[^}]*\}/)?.[0] || ''
  assert.match(hint, /color: var\(--accent\)/, '提示还是普通字色')
  assert.match(hint, /position: absolute/)
})
