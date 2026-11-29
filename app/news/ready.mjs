// 新闻能不能生成：模型得能自己上网找，才生成得了。
// 联网搜索走哪家跟着默认模型（app/models/sidepass.mjs 的 searchRoute）：桌伴通行证登着走通行证，存着 DeepSeek 钥匙走 DeepSeek。
// 两样都没有就不生成：不起模型，带码停（Si104）。11-29：原来只认 DeepSeek 钥匙，登了通行证「立即生成」也是灰的。
// 纯 node 模块，不引 electron，node --test 直接测。

import { t } from '../copy/copy.mjs'

// 不 ready 时给用户看的那句话：错误码 Si104 的停工那句（设置·新闻页按钮旁的小字也是这句）
export const NOT_READY_TEXT = t('stops.newsSearch')

// search：现在联网搜索走哪家（'sidepass' / 'deepseek'），没有是 null
export function newsReady({ search } = {}) {
  if (search === 'sidepass' || search === 'deepseek') return { ok: true }
  return { ok: false, code: 'Si104', text: NOT_READY_TEXT }
}
