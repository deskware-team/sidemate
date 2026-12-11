// 提问卡（0.5，12-10 照 Grok Bot）：模型叫 ask_user 摆给用户的一张卡——一个问题、几个选项，用户点一个就算回答了。
// 这里是纯的那几样：工具参数怎么核（./bot-asks.mjs）、卡在对话流里的样子和答没答过（./state.mjs）、
// 页面要的字（./view.mjs）、对话记录里存的形状（./history.mjs、./history-open.mjs）。
// 卡是对话流里的一项（kind 'askcard'），挂在这一轮回答的最后；不算一句话，不进给模型的对话。
// 不碰文件、不引 electron。

import { t } from '../copy/copy.mjs'

export const ASK_KIND = 'askcard'
// 问题最多 60 个字（卡上一两行放得下）；选项 2–4 个，每个最多 20 个字（一排按钮放得下）
const QUESTION_MAX = 60
// 选项最多 24 个字（12-11：桌伴、新闻自我介绍时空对话那几个例子原样当选项，最长的 23 个字）
const OPTION_MAX = 24
const OPTIONS_MIN = 2
const OPTIONS_MAX = 4

const flat = (value) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '')
const chars = (text) => [...text].length

// 模型给的参数核一遍：问题一句话、选项 2–4 个、每个不长、不重复（换行、连着的空白并成一个空格）。
// 对了回 { card: { question, options } }；不对回 { error }：给模型看的那句，说清哪儿不对
export function checkAsk(args) {
  const question = flat(args?.question)
  if (!question) return { error: t('askUser.needQuestion') }
  if (chars(question) > QUESTION_MAX) return { error: t('askUser.longQuestion', { count: chars(question) }) }
  const list = Array.isArray(args?.options) ? args.options : []
  if (list.length < OPTIONS_MIN || list.length > OPTIONS_MAX) return { error: t('askUser.optionCount', { count: list.length }) }
  const options = []
  for (const [index, one] of list.entries()) {
    const text = flat(one)
    if (!text) return { error: t('askUser.badOption', { index: index + 1 }) }
    if (chars(text) > OPTION_MAX) return { error: t('askUser.longOption', { index: index + 1, text }) }
    if (options.includes(text)) return { error: t('askUser.sameOption', { text }) }
    options.push(text)
  }
  return { card: { question, options } }
}

// 一张卡（挂上对话流、从记录里读回来都过这一道），核不过的是 null。
// picked：点的是第几个（没点、自己打字答的是 -1）；answered：答过了没有（点过的一定答过了）
export function askOf(raw) {
  const got = raw && typeof raw === 'object' ? checkAsk(raw) : {}
  if (!got.card) return null
  const picked = Number.isInteger(raw.picked) && raw.picked >= 0 && raw.picked < got.card.options.length ? raw.picked : -1
  return { ...got.card, picked, answered: raw.answered === true || picked >= 0 }
}

// 对话流里的那一项：跟别的项一个样子（text 是问题），卡本身在 card 上
export function askItem(card, round) {
  return { kind: ASK_KIND, text: card.question, ask: false, buttons: [], round, card }
}

// 用户开口了（点了卡上的选项、或者自己在输入框里打字发了）、或者又挂了一张新的：还没答的卡都算答过了。
// 点的那个（pick 是第几个、text 跟那个选项一字不差）记在最后那张上；自己打字的、被新卡顶掉的都是 -1
export function answerAsks(flow, pick = null, text = '') {
  const last = flow.findLastIndex((one) => one.kind === ASK_KIND && !one.card.answered)
  if (last < 0) return flow
  const options = flow[last].card.options
  const picked = Number.isInteger(pick) && options[pick] === String(text).trim() ? pick : -1
  return flow.map((one, i) => (one.kind === ASK_KIND && !one.card.answered ? { ...one, card: { ...one.card, answered: true, picked: i === last ? picked : -1 } } : one))
}

// 页面要的：问题、选项（点过的那个标上，读屏念「已选」）、还能不能点、最下面那行小字（还能点才有）。
// live：对话里最后一张、还没答、也不在干活（干活中点了也发不出去）
export function askBlock(one, live) {
  const card = one.card
  return {
    kind: 'ask',
    round: one.round,
    ask: {
      question: card.question,
      options: card.options.map((text, i) => ({ text, picked: card.picked === i, label: card.picked === i ? t('askCard.picked', { text }) : text })),
      live,
      answered: card.answered,
      hint: live ? t('askCard.hint') : '',
    },
  }
}

// 对话记录里的提问卡（./history.mjs 存、./history-open.mjs 读）：问题、选项、点了第几个、答过没有、
// 什么时候挂的（at）、挂在第几句话后面（after：挂卡时记录里已经有几句话；这一轮的回答先记上了，所以位置跟屏上一样）。核不过的扔掉
export function askList(list) {
  return (Array.isArray(list) ? list : [])
    .map((one) => {
      const card = askOf(one)
      return card ? { ...card, at: Number(one.at) || 0, after: Math.max(0, Math.floor(Number(one.after) || 0)) } : null
    })
    .filter(Boolean)
}

// 记录里还没答的都标上答过（用户答了、或者又挂了新的）；picked 记在最后那张没答的上
export function closeAsks(list, picked = -1) {
  const last = list.findLastIndex((one) => !one.answered)
  if (last < 0) return list
  return list.map((one, i) => {
    if (one.answered) return one
    const hit = i === last && Number.isInteger(picked) && picked >= 0 && picked < one.options.length
    return { ...one, answered: true, picked: hit ? picked : -1 }
  })
}
