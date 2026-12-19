// 状态行只说四类（0.5，12-08）：思考中、搜索中、读文件中、写文件中。
// 细的那句（读《…》中、检查排版、交付文件中……）照旧由 state.mjs 的 stepLine 记下来，
// 到要摆到界面上时才在这里归类：状态码表（app/copy/status.mjs）一条不删，以后要细的说法还在。
// 纯函数，主进程和页面都能用。

import { t } from '../copy/copy.mjs'

// 归到哪一类（右边是这一类摆出来的那句）← 并进来的码
const KINDS = [
  ['St102', ['St101', 'St102', 'St103', 'St104', 'St211']],
  ['St204', ['St204', 'St205']],
  ['St209', ['St201', 'St207', 'St209', 'St210', 'St212']],
  ['St208', ['St206', 'St208', 'St213', 'St214', 'St215', 'St216']],
]

// 一句状态 → 它那一类的说法；认不出来的原样回（比如插话那行、等重试那行不归这里管）
export function kindText(text) {
  const one = String(text ?? '')
  if (!one) return ''
  for (const [to, codes] of KINDS) {
    for (const code of codes) {
      const plain = t(code)
      const at = plain.indexOf('{name}')
      const hit = at < 0 ? one === plain : one.startsWith(plain.slice(0, at)) && one.endsWith(plain.slice(at + 6))
      if (hit) return t(to)
    }
  }
  return one
}

// 什么都没说的时候（还没发出去、静了好一会儿）：思考中
export const THINKING = 'St102'

// 干活中这一刻该说哪一类（状态行、左边头像、小岛悬停都照它，三处说的一样，12-10 升级测试 P3-1）：
// 只有调工具、壳自己在拷文件时照它在干什么归类；等回话、在想、在写回答、静了好一会儿一律「思考中」
export function workLine(state) {
  const doing = state?.step && !state?.quietSince && (state?.pulse === 'tool' || !state?.pulse)
  return doing ? workText(state.step) : t(THINKING)
}

// 干活中状态行上那一句：归成四类；归不进去的（空的、以后新加的说法）一律「思考中」，状态行上不出第五种、也不空着
export function workText(text) {
  const one = kindText(text)
  return KINDS.some(([to]) => t(to) === one) ? one : t(THINKING)
}

// 过程话 + 刚调的那个工具 → 该翻成哪一句：
// 伙伴读文档（read_document）时 dsh 只报成「用别的工具」（tool …），这里翻回「读文件中」；
// 别的过程话照旧（工具自己报的那句之外的不动，免得读了一次文档以后一直说在读）
export function toolStep(text, tool) {
  const one = String(text ?? '')
  const read = String(tool ?? '').endsWith('read_document')
  return read && /^tool\b/.test(one) ? 'read' : one
}
