// 体验码输错时说清可能错在哪：位数不对、混进了不该有的字符、O/0 抄混了、
// 服务端说不对、连不上服务。
// 只看用户输的原文和 checkCode 的结果，不联网、不碰钥匙；码的形状照 app/models/sidepass.mjs
// 的 normalizeCode：去掉空格和横线以后正好 16 位字母数字。

import { t } from '../copy/copy.mjs'

// 码是 16 位（印出来四个一组：ABCD EFGH JKMN PQRS）
const LENGTH = 16
// 每 4 位一组，组间一个空格
const GROUP = 4
// 中文、全角（连全角标点一起）
const CJK = /[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef]/
// 容易看错、抄串的字母：O（像 0）、I（像 1）、L（像小写的 l）
const MIXUP = /[OIL]/

// 空格只许在每 4 位一组之间；别处的空格是抄错位置的
function straySpace(text) {
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] !== ' ') continue
    if (i % (GROUP + 1) !== GROUP) return true
  }
  return false
}

// 四格里已经输了多少位、还差几位：输入的时候实时说清，不用等按了按钮才知道没输满。
// 一个字没输不提示（空的格子不用提醒），输满了也不提示（满了就不用再说了）。
export function codeRemaining(text) {
  const code = String(text ?? '').replace(/[\s-]/g, '').toUpperCase()
  if (!code || code.length >= LENGTH) return ''
  return t('firstRun.codeRemaining', { n: LENGTH - code.length })
}

// 用户输的原文 + checkCode 的结果 → 一句给人看的话。
// 回空串 = 这几种错各有自己那一句（过期、绑满、已兑换），这边不插手
export function codeHint(raw, result = {}) {
  const text = String(raw ?? '').trim()
  const code = text.replace(/[\s-]/g, '').toUpperCase()
  const kind = result?.kind || (result?.ok === true ? '' : 'bad')
  // 码里混进了不该有的字符：先说清是哪一类
  const odd = code.replace(/[A-Z0-9]/g, '')
  if (odd) return CJK.test(odd) ? t('firstRun.codeHint_cn') : t('firstRun.codeHint_symbol')
  // 空格没放在每 4 位一组之间（空格不算位数，那一句把剩下几位也说清）
  if (code.length !== LENGTH && straySpace(text)) return t('firstRun.codeHint_space', { n: code.length })
  // 位数不对：说应该几位、你输了几位
  if (code.length !== LENGTH) return t('firstRun.codeHint_length', { n: code.length })
  // 位数对上了，才轮到服务器说
  if (kind === 'net') return t('firstRun.codeError_net')
  if (kind === 'bad') return MIXUP.test(code) ? t('firstRun.codeHint_badMix') : t('firstRun.codeHint_bad')
  return ''
}
