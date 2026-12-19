// 体验码输错时的一句人话：位数不对、混进了不该有的字符、O/0 抄混、服务器说不对、连不上。
// 表驱动：每一种错说一句，说清可能错在哪；过期、绑满那几种各有各的那一句，这儿不插手。
import assert from 'node:assert/strict'
import test from 'node:test'
import { codeHint, codeRemaining } from '../../app/byok/code-hint.mjs'
import { t } from '../../app/copy/copy.mjs'

const cases = [
  { name: '空的：说应该几位、输了几位', raw: '', result: { ok: false, kind: 'bad' }, want: t('firstRun.codeHint_length', { n: 0 }) },
  { name: '少一位', raw: 'ABCD EFGH JKMN PQR', result: { ok: false, kind: 'bad' }, want: t('firstRun.codeHint_length', { n: 15 }) },
  { name: '多一位', raw: 'ABCD EFGH JKMN PQRSX', result: { ok: false, kind: 'bad' }, want: t('firstRun.codeHint_length', { n: 17 }) },
  { name: '混进了中文', raw: 'ABCD EFGH JKMN 中文', result: { ok: false, kind: 'bad' }, want: t('firstRun.codeHint_cn') },
  { name: '混进了全角字母', raw: 'ＡＢＣＤＥＦＧＨＪＫＭＮＰＱＲＳ', result: { ok: false, kind: 'bad' }, want: t('firstRun.codeHint_cn') },
  { name: '混进了别的符号', raw: 'ABCD EFGH JKMN PQR!', result: { ok: false, kind: 'bad' }, want: t('firstRun.codeHint_symbol') },
  { name: '空格没放在每 4 位一组之间', raw: 'ABCD EFGH JK MN PQR', result: { ok: false, kind: 'bad' }, want: t('firstRun.codeHint_space', { n: 15 }) },
  { name: '印出来的样子，服务器说不对', raw: 'ABCD EFGH JKMN PQRS', result: { ok: false, kind: 'bad' }, want: t('firstRun.codeHint_bad') },
  { name: '小写的不用管', raw: 'abcd efgh jkmn pqrs', result: { ok: false, kind: 'bad' }, want: t('firstRun.codeHint_bad') },
  { name: '码里有容易看错的字母，多提醒一句', raw: 'OBCD EFGH JKMN PQRS', result: { ok: false, kind: 'bad' }, want: t('firstRun.codeHint_badMix') },
  { name: '连不上服务器', raw: 'ABCD EFGH JKMN PQRS', result: { ok: false, kind: 'net' }, want: t('firstRun.codeError_net') },
  { name: '过期：各有各的那一句，这儿不插手', raw: 'ABCD EFGH JKMN PQRS', result: { ok: false, kind: 'expired' }, want: '' },
  { name: '绑满电脑', raw: 'ABCD EGFG JKMN PQRS', result: { ok: false, kind: 'limit' }, want: '' },
  { name: '已经兑换进微信账号', raw: 'ABCD EFGH JKMN PQRS', result: { ok: false, kind: 'bound' }, want: '' },
  { name: '别的错', raw: 'ABCD EFGH JKMN PQRS', result: { ok: false, kind: 'other' }, want: '' },
  { name: '登好了', raw: 'ABCD EFGH JKMN PQRS', result: { ok: true }, want: '' },
]

test('体验码输错：说一句可能错在哪', () => {
  for (const one of cases) assert.equal(codeHint(one.raw, one.result), one.want, one.name)
})

test('位数不对：说清应该几位、你输了几位', () => {
  const hint = codeHint('ABCD EFGH JKMN PQR', { ok: false, kind: 'bad' })
  assert.match(hint, /16/)
  assert.match(hint, /15/)
})

test('每一句都说人话，不再是干巴巴的「体验码错误」', () => {
  assert.equal(codeHint('ABCD EFGH JKMN PQRS', { ok: false, kind: 'bad' }), '这个码不对，或者已经被别人用过了')
  assert.equal(t('firstRun.codeError_bad'), '体验码错误')
})

// 四格没输满时的那一句：不用按按钮就知道自己少输了几位
test('体验码没输满：说清还差几位；满了、没输都不说', () => {
  assert.equal(codeRemaining('ABCD EFGH JKMN PQR'), t('firstRun.codeRemaining', { n: 1 }))
  assert.equal(codeRemaining('ABCD EFGH JKMN'), t('firstRun.codeRemaining', { n: 4 }))
  assert.equal(codeRemaining('ABCD EFGH JKMN PQRS'), '', '输满了不用再说')
  assert.equal(codeRemaining(''), '', '一个字没输不用提醒')
  assert.equal(codeRemaining('ABCD EFGH JKMN PQ'), '还差 2 位')
})
