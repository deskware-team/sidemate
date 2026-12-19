// 设置里重新输体验码：输错时也跟首次运行一样说清可能错在哪（app/byok/code-hint.mjs 那套字）。
import assert from 'node:assert/strict'
import test from 'node:test'
import { codeMessage } from '../../app/settings/models.mjs'
import { t } from '../../app/copy/copy.mjs'

test('位数不对：说清体验码是 16 位、你输了几位', () => {
  assert.equal(codeMessage('123456789012345', { ok: false, kind: 'bad' }), '体验码是 16 位，去掉空格和横线以后你输入了 15 位')
  assert.equal(codeMessage('ABCD EFGH JKMN PQR', { ok: false, kind: 'bad' }), '体验码是 16 位，去掉空格和横线以后你输入了 15 位')
})

test('服务端说过期：还是原来那句「过期」，不说别的', () => {
  assert.equal(codeMessage('ABCD EFGH JKMN PQRS', { ok: false, kind: 'expired' }), '这个体验码已经过期了')
})

test('码是 16 位但服务端说不对：说清可能错在哪（O 和 0、I 和 1 抄混了）', () => {
  assert.equal(codeMessage('ABCDEFGHJKMNPQRS', { ok: false, kind: 'bad' }), '这个码不对，或者已经被别人用过了')
  assert.equal(codeMessage('ABCDEFGHIKLMNPQR', { ok: false, kind: 'bad' }), '这个码不对，或者已经被别人用过了，看清 O 和 0、I 和 1、l 的区别')
})

test('别的错各有自己那一句：绑满、已经兑换、网络错误', () => {
  assert.equal(codeMessage('ABCD EFGH JKMN PQRS', { ok: false, kind: 'limit' }), '这个体验码绑的电脑已经满了，先在小程序里解除一台')
  assert.equal(codeMessage('ABCD EFGH JKMN PQRS', { ok: false, kind: 'bound' }), '这个体验码已经兑换进微信账号了，请用微信扫码登录')
  // 连不上服务器：12-15 审，只说「网络错误」
  assert.equal(codeMessage('ABCD EFGH JKMN PQRS', { ok: false, kind: 'net' }), t('firstRun.codeError_net'))
  assert.equal(codeMessage('ABCD EFGH JKMN PQRS', { ok: false, kind: 'net' }), '网络错误')
})
