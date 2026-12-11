// 待发的文件：挂着的文件里去掉已经发出去过的。
// 只在主进程里用（./unseen.mjs 认扫描件要读盘）。
// 「看不了图的那几份」（./unseen.mjs）和「发不发得出去」都从这里取同一份清单；
// 干活中挂上的那几份也靠它认：还没发出去的才能在干活中去掉。
// 输入框上面的小签也只摆这几份（发出去的在气泡里，输入框上面只放发送前的）。

import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { unseenFiles } from './unseen.mjs'
import { key } from './paths.mjs'

// 发出去过的：对话流里「我说的」那一条、插进去的那句带的小签名字
export function sentNames(state) {
  const sent = new Set()
  for (const one of state?.flow || []) {
    if (!one || (one.kind !== 'user' && one.kind !== 'steer')) continue
    for (const file of one.files || []) sent.add(typeof file === 'string' ? file : file?.name)
  }
  return sent
}

// 还挂在输入框上、没发出去的。
// 挂上时记 sent: false、发出去时记 sent: true（./state.mjs）；没记的（从对话记录重新打开的）按名字对气泡
export function pendingFiles(state) {
  const sent = sentNames(state)
  return (state?.files || []).filter((one) => one && (one.sent === false || (one.sent !== true && !sent.has(one.name))))
}

// 这几份里，现在的模型读不了内容的（图片、扫描的 PDF）：带着它们就发不出去
export function unseenPending(state, { sees = () => false, scanned } = {}) {
  return unseenFiles(pendingFiles(state), { sees, scanned })
}

// 伙伴输入框上挂着、还没发出去的小签存盘：放在它自己的文件夹里（<伙伴>\.sidemate\pending.json），
// 桌伴重启以后挂回去（原来一重启就没了，12-09 测试）。只记路径、名字和小签的样子；挂空了就删掉这份
const pendingFile = (home) => join(home, '.sidemate', 'pending.json')
const shape = (one) => ({
  path: one.path,
  name: one.name,
  ...(one.kind === 'image' || one.kind === 'text' ? { kind: one.kind } : {}),
  ...(typeof one.sub === 'string' && one.sub ? { sub: one.sub } : {}),
  ...(typeof one.skip === 'string' && one.skip ? { skip: one.skip } : {}),
})

export function savePending(home, state) {
  if (!home) return
  const list = pendingFiles(state).filter((one) => typeof one.path === 'string' && one.path).map(shape)
  try {
    // 删用 unlinkSync：rmSync 碰上中文路径（用户名是中文）在 Node 24 上会把进程整个崩掉
    if (!list.length) { if (existsSync(pendingFile(home))) unlinkSync(pendingFile(home)); return }
    mkdirSync(join(home, '.sidemate'), { recursive: true })
    writeFileSync(pendingFile(home), `${JSON.stringify(list)}\n`, 'utf8')
  } catch { /* 存不上就算了，不挡干活 */ }
}

// 存着的那几份挂回输入框上（已经挂着的不重复）；文件已经不在磁盘上的丢掉。没有可挂的原样返回
export function withPending(state, home) {
  let list = []
  try { list = home ? JSON.parse(readFileSync(pendingFile(home), 'utf8')) : [] } catch { return state }
  const have = new Set(pendingFiles(state).map((one) => key(one.path)))
  const back = (Array.isArray(list) ? list : [])
    .filter((one) => one && typeof one.path === 'string' && one.path && typeof one.name === 'string' && !have.has(key(one.path)) && existsSync(one.path))
    .map((one) => ({ ...shape(one), sent: false }))
  if (!back.length) return state
  const again = new Set(back.map((one) => key(one.path)))
  const files = [...(state.files || []).filter((one) => !again.has(key(one.path))), ...back]
  return { ...state, files, phase: state.phase === 'empty' ? 'ready' : state.phase }
}
