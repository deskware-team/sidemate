// 任务窗提问卡的场景（被 window-main.mjs 调用，纯 node 下只 import 不炸）：
// 模型叫 ask_user 摆的那张卡（0.5，12-10 照 Grok Bot）：上面一行问题，下面一排选项按钮，最下面一行小字。
// 这一轮还出了成品卡的话，提问卡挪到成品卡后面（问的是下一步，挨着输入框）。
// 量：问题、选项、小字、读屏以问题为名、跟成品卡谁在前；点一个选项就等于用户发了这句话（send 带上是第几个）；
// 答过了：点的那个加深、读屏念「已选」，别的灰着点不了，小字收掉。

import { createTask, reduceTask, toTaskView } from '../../app/task/state.mjs'

export const ASK = { question: '周报的数用哪张表？', options: ['本周表', '累计表', '两张都用'] }
const OUT = 'C:/Users/slow/桌伴/任务/1104-汇成本周周报'

const feed = (state, event) => reduceTask(state, event).state

// 问了还没答：回话一段、成品卡一张、提问卡一张，这一轮做完
function asked() {
  let s = createTask()
  s = feed(s, { type: 'send', text: '汇成本周周报', runId: 'ak1' })
  s = feed(s, { type: 'reply', taskId: 'ak1', text: '草稿先出了。材料三里有两张表，数取哪张？' })
  s = feed(s, { type: 'output', taskId: 'ak1', name: '本周周报.docx', to: OUT + '/本周周报.docx', pages: 12 })
  s = feed(s, { type: 'ask-card', taskId: 'ak1', card: { question: ASK.question, options: [...ASK.options] } })
  s = feed(s, { type: 'end', taskId: 'ak1', status: 'done' })
  return s
}

export function askScene(opts) {
  return toTaskView(asked(), opts)
}

// 点了第二个：那个选项当用户的话发出去（pick 是第几个），下一轮做完
export function answeredScene(opts) {
  let s = asked()
  s = feed(s, { type: 'send', text: ASK.options[1], runId: 'ak2', pick: 1 })
  s = feed(s, { type: 'reply', taskId: 'ak2', text: '好，数取累计表。' })
  s = feed(s, { type: 'end', taskId: 'ak2', status: 'done' })
  return toTaskView(s, opts)
}

// 量那张卡（页面里跑）
export const ASK_METER = `(() => {
  const card = document.querySelector('#flow .askcard')
  if (!card) return null
  const q = card.querySelector('.aq')
  const btns = [...card.querySelectorAll('.btns button')]
  const hint = card.querySelector('.ahint')
  return {
    role: card.getAttribute('role'),
    named: Boolean(q && q.id && card.getAttribute('aria-labelledby') === q.id),
    question: q ? q.textContent : '',
    options: btns.map((one) => one.textContent),
    live: btns.map((one) => !one.disabled),
    picked: btns.filter((one) => one.classList.contains('picked')).map((one) => ({ text: one.textContent, label: one.getAttribute('aria-label'), pressed: one.getAttribute('aria-pressed') })),
    hint: hint ? hint.textContent : '',
    minH: Math.min(...btns.map((one) => Math.round(one.getBoundingClientRect().height))),
    order: [...document.querySelectorAll('#flow .card, #flow .askcard')].map((one) => (one.classList.contains('askcard') ? 'ask' : 'card')),
  }
})()`

// 点第二个选项（真点按钮，走页面的 click）
export const ASK_CLICK = `(() => {
  const btn = document.querySelectorAll('#flow .askcard .btns button')[1]
  if (btn) btn.click()
  return true
})()`
