// 桌伴自己留的东西（每轮留的版本）放在哪一层下面的 .sidemate 里。
// 伙伴的工作区是 bots\<编号>\files：模型能随便写、也能删，留的版本要是放在 files\.sidemate 里，
// 让它「删干净」就一起删了（12-10 小周测试；OpenClaw 那边一样的教训：伙伴的记录别跟它能写的文件夹放一起）。
// 所以伙伴的放到上一层 bots\<编号>\.sidemate（对话记录本来就在那），模型要往那写得先过权限卡；
// 任务文件夹（0.4 那种）照旧放在任务文件夹里。纯 node 模块，主进程和 node --test 都能用。
import { basename, dirname, resolve } from 'node:path'
import { BOTS_DIR, WORK_DIR } from '../bots/index.mjs'

export function processBase(workspace) {
  const ws = resolve(String(workspace ?? ''))
  if (basename(ws) === WORK_DIR && basename(dirname(dirname(ws))) === BOTS_DIR) return dirname(ws)
  return ws
}
