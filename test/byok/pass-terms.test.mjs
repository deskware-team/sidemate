// 首次运行「桌伴通行证」那一屏：条款全文框要够高（跟设置里那个弹窗差不多），
// 但勾选和「同意，继续」那一行不能被挤出窗口。
// 这里只读 css，断言撑高的那几条规则在（照 test/byok/intro-style.test.mjs 的写法）。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const css = readFileSync(new URL('../../app/byok/page.css', import.meta.url), 'utf8')
const settings = readFileSync(new URL('../../app/settings/page.css', import.meta.url), 'utf8')

// 取某个选择器的规则体（{ ... }）
function rule(selector) {
  const match = new RegExp(`(^|[,}\\n])\\s*${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`).exec(css)
  assert.ok(match, `page.css 里找不到 ${selector} 的规则`)
  return match[2]
}

test('条款全文框：最多 220 高（跟设置里那个弹窗一样），最少还是原来那 96', () => {
  const box = rule('#pass-terms-box')
  assert.match(box, /flex:\s*1 1 auto/, '条款框要能长高')
  assert.match(box, /max-height:\s*220px/)
  assert.match(box, /min-height:\s*9\dpx/, '窗口再矮也不能比原来那 96 更矮')
  // 设置里那个弹窗的全文框是 220，这两块是一对
  const dialog = /\.pass-dialog \.pass-terms\s*\{([^}]*)\}/.exec(settings)
  assert.ok(dialog, '设置窗里找不到条款全文框的规则')
  assert.match(dialog[1], /height:\s*220px/)
})

test('这一屏高度定死：剩下的地方都归条款框，勾选和「同意，继续」不会被挤出去', () => {
  const pass = rule('#wizard > #pass')
  assert.match(pass, /height:\s*calc\(100vh\s*-\s*48px\)/, '这一屏要有确定的高度，条款框才知道能长到哪儿')
  // 别的块不许被压扁（压扁了字就盖在一起）
  assert.match(rule('#wizard > #pass > *'), /flex:\s*none/)
  assert.match(rule('#wizard > #pass > #pass-terms-box'), /flex:\s*1 1 auto/)
})

test('条款全文自己滚：不把整屏顶高', () => {
  const terms = rule('#pass-terms')
  assert.match(terms, /overflow-y:\s*auto/)
  assert.match(terms, /min-height:\s*0/)
  assert.doesNotMatch(terms, /(?:^|;)\s*height:\s*\d/, '不写死高度：跟着这一屏剩下的地方走')
})

test('要点让地方给条款全文：字收到 12 号', () => {
  assert.match(rule('#pass #pass-points p'), /font-size:\s*12px/)
})
