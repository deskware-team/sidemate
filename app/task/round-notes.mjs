// bot 的一轮做完了，回答下面那行灰字右边要不要挂「记住了」（0.5 起）：
// 一轮开始前记下共用的 USER.md 和这个 bot 自己的 MEMORY.md 改过的时间，收场时比一比，动过的就是这一轮记下的。
// USER.md 在 bot 文件夹外面（bots 的上一层），dsh 那边报的「这一轮动过的文件」里看不到它，所以自己比。
// 只给主进程用；只看修改时间，不读内容。

import { statSync } from 'node:fs'
import { dirname, join } from 'node:path'

const mtime = (path) => { try { return statSync(path).mtimeMs } catch { return 0 } }

// workspace：bot 的文件夹（<数据根>\bots\<id>）
export function memoryStamp(workspace) {
  const dir = String(workspace ?? '')
  return { user: mtime(join(dirname(dirname(dir)), 'USER.md')), self: mtime(join(dir, 'MEMORY.md')) }
}

// 这一轮记下了什么：'user'（关于用户本人，共用的 USER.md）、'self'（它自己怎么干活，MEMORY.md）
export function rememberedSince(workspace, before) {
  if (!before) return []
  const now = memoryStamp(workspace)
  return ['user', 'self'].filter((key) => now[key] !== before[key])
}
