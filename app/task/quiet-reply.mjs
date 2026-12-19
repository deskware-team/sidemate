// 「可能没话说」的那一轮：模型回 HEARTBEAT_OK（没什么好说的）就不出声。
// 送信来的那一轮（quiet）、后台跑的定时任务那一期都算这一类。
//
// 为什么要有这个：流式先吐出的是半截（「HE」「HEART」），按整句判断拦不住——
// 那个半截已经画成气泡、还写进了对话记录，重启后还在（12-15 复测 P1-1）。
// 这里把这一轮的话攒着：还只是 HEARTBEAT_OK 的前缀就压着（不画、不记），
// 出了不是前缀的字才照常画；整轮收场时还是「没什么好说的」，把画过的那段抽掉（兜底）。

import { HEARTBEAT_OK } from '../routines/routine.mjs'

// 归一：宽松一点（大小写、前后空白、引号、末尾的句号叹号都当没有）
function key(text) {
  return String(text ?? '')
    .trim()
    .replace(/^[`'"]+/, '')
    .replace(/[`'"]+$/, '')
    .replace(/[。.！!]+$/, '')
    .trim()
    .toUpperCase()
}

// 这段话现在还只是 HEARTBEAT_OK 的前缀（可能还没说完）：true = 先压着
export function quietPrefix(text) {
  const one = key(text)
  return one.length > 0 && HEARTBEAT_OK.startsWith(one)
}

// 收这一轮模型回的话。流式给的是这一段到目前为止的整段（换一段就是新的一段）。
export function createQuietGuard() {
  const segs = [] // 说完的那几段
  let cur = '' // 现在这一段
  const all = () => segs.join('') + cur
  return {
    // 收一段话，返回这一段现在的字（要画出去的就是它）
    push(segment) {
      const one = String(segment ?? '')
      if (cur && one.startsWith(cur)) cur = one // 同一段里长出来的：整段换新的
      else { if (cur) segs.push(cur); cur = one } // 换了一段：前一段收起来
      return cur
    },
    // 这一轮说过的全部（判断「是不是没什么好说的」用这个）
    all,
    // 现在这一段的字
    last: () => cur,
    // 还是「没什么好说的」（含还没说完的前缀）：压着，不画
    quiet: () => quietPrefix(all()),
  }
}

// 定时任务这一期没有要伙伴去做的事（12-18 截图：提醒喝水的信和伙伴回的那句一模一样，两个气泡）：
// 这一期的正文已经作为那个气泡显示了，伙伴回什么都不要（流式那段也不画）
export function createMuteGuard() {
  return { push: () => '', all: () => '', last: () => '', quiet: () => true }
}

// 这一轮整句是「没什么好说的」：把画过的那些气泡抽掉（对话记录里也别留）
export function dropQuietReplies(state, round) {
  const flow = state?.flow
  if (!Array.isArray(flow) || !round) return state
  if (!flow.some((one) => one.kind === 'reply' && one.round === round)) return state
  return { ...state, flow: flow.filter((one) => !(one.kind === 'reply' && one.round === round)) }
}
