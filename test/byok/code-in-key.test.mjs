// 首次运行第二屏：把纸上抄的体验码贴进了「DeepSeek 密钥」框（12-10 李老师 P0：得到「密钥不对」，自己过不去）。
// 认出是体验码就不拿去当密钥试，带去通行证须知，同意以后直接进输码那屏、码替她填好。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { looksLikeCode } from '../../app/settings/code-boxes.js'
import { t } from '../../app/copy/copy.mjs'

const page = readFileSync(new URL('../../app/byok/page.js', import.meta.url), 'utf8')
const html = readFileSync(new URL('../../app/byok/page.html', import.meta.url), 'utf8')

test('认得出体验码：带不带空格横线、大小写都行；DeepSeek 密钥和别的字不算', () => {
  assert.equal(looksLikeCode('ABCD EFGH JKMN PQRS'), true)
  assert.equal(looksLikeCode('abcd-efgh-jkmn-pqrs'), true)
  assert.equal(looksLikeCode(' ABCDEFGHJKMNPQRS '), true)
  // 假密钥在运行时拼（整串写死会被提交前的查密钥拦下）
  const fakeKey = (body) => ['sk', body].join('-')
  assert.equal(looksLikeCode(fakeKey('0'.repeat(32))), false)
  assert.equal(looksLikeCode(fakeKey('ABCDEFGHJKMNPQ')), false, 'sk- 开头的就是密钥')
  assert.equal(looksLikeCode('ABCD EFGH JKMN'), false, '不够 16 位')
  assert.equal(looksLikeCode('ABCD EFGH JKMN PQRS T'), false, '多了')
  assert.equal(looksLikeCode('这是体验码ABCDEFGHJKMNPQRS'), false, '夹着别的字的不猜')
  assert.equal(looksLikeCode(''), false)
})

test('页面接线：密钥框里认出体验码先拦下、带去须知；同意以后直接进输码屏、替她填好；须知页顶上说一句', () => {
  assert.match(page, /if \(looksLikeCode\(input\.value\)\) \{\s+pendingCode = input\.value/)
  // 「测试中…」不留着：从须知页返回时第二屏是干净的（12-10 回归 r3）
  assert.match(page, /pendingCode = input\.value\s+input\.value = ''\s+result\.textContent = ''/)
  // 从须知页退回去：码不用了，顶上那句收掉
  assert.match(page, /#pass-back'\)\.addEventListener\('click', \(\) => \{[\s\S]*?pendingCode = ''[\s\S]*?#pass-code-note'\)\.hidden = true/)
  assert.match(page, /if \(pendingCode\) \{\s+show\('code'\)\s+boxes\.set\(pendingCode\)/)
  assert.match(html, /id="pass-code-note"[^>]*hidden[^>]*data-t="firstRun\.codeInKeyBox"/)
  assert.match(t('firstRun.codeInKeyBox'), /体验码/)
})
