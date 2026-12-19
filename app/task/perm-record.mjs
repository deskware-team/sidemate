// 权限卡点过以后留在对话里（12-15，照 Grok Bot：卡都留在聊天里，记着用户点了什么）。
// 点了「允许一次」「以后这类都允许」「拒绝」：卡还在原处，点的那个钮加深、别的灰着；
// 这一轮收场了还没点（停下、出错、做完）：标「没有回答，已跳过」。对话记录里也记这张卡，重开还在。
// 纯函数：主进程（./history.mjs、./flow-record.mjs）和页面（./view.mjs）都引，不引 node:。

// 卡上点了什么：once 允许一次 · always 以后这类都允许 · reject 拒绝 · skip 没点就收场了
export const PERM_ANSWERS = new Set(['once', 'always', 'reject', 'skip'])

export function permAnswer(value) {
  return PERM_ANSWERS.has(value) ? value : ''
}

// 对话流里这一项是不是还在等用户点的权限卡（「等你确认」、小岛的样子、退出前问一声都只看这种）
export const pendingPerm = (one) => one?.kind === 'permission' && !one.permission?.answer

const text = (value) => (typeof value === 'string' ? value : '')

// 记进对话记录、重开时画卡要的那几样（跟 ./state.mjs 的 onPermission 收的一样）；认不出就 null
export function permRecord(raw) {
  if (!raw || typeof raw !== 'object') return null
  const id = text(raw.id)
  const answer = permAnswer(raw.answer)
  if (!id || !answer) return null
  const grant = raw.grant && typeof raw.grant === 'object'
    ? Object.fromEntries(Object.entries(raw.grant).filter(([, v]) => typeof v === 'string'))
    : null
  return {
    id,
    action: text(raw.action),
    target: text(raw.target),
    outside: raw.outside === true,
    justification: text(raw.justification),
    act: text(raw.act),
    files: (Array.isArray(raw.files) ? raw.files : []).filter((f) => typeof f === 'string' && f),
    grant: grant && Object.keys(grant).length ? grant : null,
    answer,
  }
}
