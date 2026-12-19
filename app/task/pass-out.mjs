// 退出桌伴通行证以后：清单里通行证那条没了，默认被换回了 DeepSeek（app/models/sidepass-login.mjs 的 withoutSidepass），
// 这台电脑又没填 DeepSeek 密钥。任务窗原来照算模型的结果说「DeepSeek 密钥未填写」，带「去设置」「重试」，
// 可这个用户从来没用过 DeepSeek。用过通行证的（用量记录里走过通行证那条线）改说通行证退出了，按钮去通行证页。
// 只给主进程用（要读用量记录）。

import { join } from 'node:path'
import { USAGE_FILE, createUsageStore } from '../usage/index.mjs'
import { SIDEPASS_ENTRY_ID } from '../models/sidepass.mjs'

// picked：算模型的结果（app/models/resolve.mjs）；choice：这个任务选的模型（没选是 null）；
// catalog：模型清单（给函数就到算不通时才读）
export function passOut(picked, { choice = null, catalog = null, usedPass = () => false } = {}) {
  if (!picked || picked.ok || picked.reason !== 'key' || picked.stop !== 'noKey') return picked
  const list = typeof catalog === 'function' ? catalog() : catalog
  const entries = Array.isArray(list?.entries) ? list.entries : []
  if (entries.some((one) => one?.id === SIDEPASS_ENTRY_ID)) return picked
  // 默认空着（退出时一条能接住的都没有，12-15 起不再拿没测通的 DeepSeek 顶上）也算：算模型时空默认就是 DeepSeek（12-15 x8c P2）
  const entry = choice?.entry ?? list?.default?.entry ?? ''
  if (entry && entry !== 'deepseek') return picked
  if (!usedPass()) return picked
  return { ...picked, reason: 'pass' }
}

// 这台电脑上用过通行证没有：用量记录（data\usage.json）里有走通行证那条线的一轮。读不出来当没用过
export function usedPassIn(dir) {
  try {
    const store = createUsageStore({ file: join(dir, USAGE_FILE) })
    return [...store.read(), ...store.rounds()].some((one) => one?.route === 'sidepass')
  } catch {
    return false
  }
}
