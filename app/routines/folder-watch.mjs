// 文件夹来了新文件就做（0.5.1）：照 Grok Bot / OpenBot 的事件例行（「有事发生时跑」）。
// dsh 的 webhook 不合适（12-02 先验：每次推送开一个新会话、不排队、没有盯文件夹的来源），桌伴自己在主进程盯：
//   用系统的文件变更通知（fs.watch，Windows 上是 ReadDirectoryChangesW），不轮询、不吃 CPU；
//   来了新文件先攒着，停 QUIET_MS（一分钟）没有更多新的再一起交给伙伴做一次（一下放 20 份也只开一件活）；
//   那一条还在跑就接着攒，跑完再交；电脑忙（照小岛那套判断）先压着，不忙了再交；最长攒 HOLD_MAX_MS 也交（在跑、电脑忙的照样等）。
//   只认新出现的文件（起来以后才有的、改动时间晚于开始盯的那一刻）；临时文件、点开头的、Office 锁文件不算。
// 盯哪些：开着的、带 folder 的例行，而且 folder 还在这个伙伴能看的文件夹里（收回了就不盯）。sync() 对一遍。
// 纯 node（不引 electron）；watch、计时、读文件信息都能换成假的测。

import { statSync, watch as fsWatch } from 'node:fs'
import { basename, join } from 'node:path'
import { folderOf } from './routine.mjs'

export const QUIET_MS = 60_000
export const HOLD_MAX_MS = 10 * 60_000
// 一次交给伙伴最多几个（多的留下一回）
export const BATCH_MAX = 50

// 不算新文件的：点开头的、Office 锁文件（~$开头）、下载到一半的、临时的
export function ignoredName(name) {
  const base = basename(String(name ?? ''))
  return !base || base.startsWith('.') || base.startsWith('~$') || /\.(tmp|temp|part|crdownload|download|partial)$/i.test(base)
}

// list()：现在所有例行；canWatch(botId, folder)：还能不能看；fire(routine, files)：交给伙伴做一次（回 Promise）；running(id)：那一条在跑吗；
// busy()：电脑忙不忙（照小岛那套，app/pet/busy.mjs），忙就先压着，等不忙了再交
export function createFolderWatch({ list, canWatch, fire, running = () => false, busy = () => false, log = () => {}, now = Date.now, watch = fsWatch, stat = statSync, setTimer = setTimeout, clearTimer = clearTimeout, quietMs = QUIET_MS, holdMaxMs = HOLD_MAX_MS }) {
  // routineId → { folder, since, watcher, pending: Map(path → mtime), timer, firstAt }
  const watched = new Map()

  function flush(id) {
    const one = watched.get(id)
    if (!one) return
    one.timer = null
    if (!one.pending.size) return
    const routine = list().find((each) => each.id === id)
    if (!routine) return
    // 还在跑：接着攒，跑完再交（最长攒到 holdMaxMs 也照样等它跑完，不重叠跑）
    if (running(id)) { arm(id); return }
    // 电脑忙（0.5.1，卡上「电脑忙的时候先压着」）：先压着，过一会儿再看；不忙了再交
    if (busy()) {
      if (!one.held) log('folder-hold-busy', { routine: id })
      one.held = true
      arm(id)
      return
    }
    one.held = false
    const files = [...one.pending.keys()].filter((path) => { try { return stat(path).isFile() } catch { return false } }).slice(0, BATCH_MAX)
    for (const path of files) one.pending.delete(path)
    one.firstAt = one.pending.size ? now() : 0
    if (!files.length) return
    log('folder-fire', { routine: id, n: files.length })
    Promise.resolve(fire(routine, files)).catch((error) => log('folder-fire-failed', { routine: id, error: error?.message || '' }))
    if (one.pending.size) arm(id)
  }

  // 等一分钟没有更多新的再交；第一份来了以后最多等 holdMaxMs
  function arm(id) {
    const one = watched.get(id)
    if (!one) return
    clearTimer(one.timer)
    const waited = one.firstAt ? now() - one.firstAt : 0
    one.timer = setTimer(() => flush(id), Math.max(1000, Math.min(quietMs, holdMaxMs - waited)))
    one.timer?.unref?.()
  }

  function noted(id, name) {
    const one = watched.get(id)
    if (!one || !name || ignoredName(name)) return
    const path = join(one.folder, String(name))
    let info = null
    try { info = stat(path) } catch { return }
    // 只认开始盯以后才出现 / 改过的文件（起来时文件夹里本来就有的不算）
    if (!info.isFile() || info.mtimeMs < one.since) return
    if (!one.pending.size) one.firstAt = now()
    one.pending.set(path, info.mtimeMs)
    arm(id)
  }

  function start(routine) {
    const folder = folderOf(routine)
    const one = { folder, since: now() - 2000, watcher: null, pending: new Map(), timer: null, firstAt: 0 }
    try {
      one.watcher = watch(folder, { recursive: true, persistent: false }, (_event, name) => noted(routine.id, name))
      one.watcher.on?.('error', (error) => { log('folder-watch-error', { routine: routine.id, error: error?.message || '' }); stopOne(routine.id) })
    } catch (error) {
      log('folder-watch-failed', { routine: routine.id, error: error?.message || '' })
      return
    }
    watched.set(routine.id, one)
    log('folder-watch', { routine: routine.id })
  }

  function stopOne(id) {
    const one = watched.get(id)
    if (!one) return
    clearTimer(one.timer)
    try { one.watcher?.close() } catch { /* 关不掉不管 */ }
    watched.delete(id)
  }

  // 对一遍：该盯的开起来，不该盯的（删了、停了、换了文件夹、收回了）关掉
  function sync() {
    const want = new Map()
    for (const routine of list()) {
      const folder = folderOf(routine)
      if (!folder || routine.enabled === false || !canWatch(routine.botId, folder)) continue
      want.set(routine.id, routine)
    }
    for (const [id, one] of watched) {
      const routine = want.get(id)
      if (!routine || folderOf(routine).toLowerCase() !== one.folder.toLowerCase()) stopOne(id)
    }
    for (const [id, routine] of want) if (!watched.has(id)) start(routine)
  }

  function stop() {
    for (const id of [...watched.keys()]) stopOne(id)
  }

  return { sync, stop, watching: () => [...watched.keys()] }
}
