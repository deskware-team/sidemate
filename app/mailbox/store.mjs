// 信箱的落盘：每封信一行 JSON，记在 dir/mail.jsonl。
// 桌伴崩了以后靠这个接着送：还没送出去的、送了没等到回答的，重启时重新排队。
// 口令不在这儿：只记信本身，别的什么都不写。
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'

// 一封信记哪些字段（顺序照约定）
const FIELDS = ['id', 'kind', 'from', 'to', 'round', 'replyTo', 'turnId', 'time', 'text', 'status', 'expectReply']

// 到了终态的信：写盘时只留最近 200 封、7 天内的，更老的丢掉（排队中、送了一半的一封都不丢）
const DONE = new Set(['answered', 'failed', 'skipped', 'blocked'])
const KEEP_DONE = 200
const KEEP_DAYS_MS = 7 * 24 * 60 * 60 * 1000

// 改名时目标文件被别的程序短暂占着（杀毒、搜索索引）：Windows 报这几种，隔一下再试，跟 app/task/history.mjs 一个做法
const LOCKED = new Set(['EPERM', 'EBUSY', 'EACCES'])
const RETRY_MS = [20, 50, 100, 200]
// 同步地等一小会儿（最多加起来 370ms，只在碰上占用时才等）
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

function renameRetry(rename, from, to) {
  for (let i = 0; ; i += 1) {
    try {
      rename(from, to)
      return
    } catch (error) {
      if (!LOCKED.has(String(error?.code || '')) || i >= RETRY_MS.length) throw error
      pause(RETRY_MS[i])
    }
  }
}

function pick(letter) {
  const out = {}
  for (const field of FIELDS) {
    if (field === 'time') out.time = letter.at ?? ''
    else out[field] = letter[field] ?? ''
  }
  return out
}

// rename 只给测试换（模拟文件被占着）、now 只给测试定死（试 7 天那道线）
export function createStore(dir, { rename = renameSync, now = Date.now } = {}) {
  const file = join(dir, 'mail.jsonl')
  return {
    file,
    // 读回来：坏行跳过，不能因为一行坏了整份都丢
    load() {
      if (!existsSync(file)) return []
      const out = []
      for (const line of readFileSync(file, 'utf8').split('\n')) {
        const text = line.trim()
        if (!text) continue
        try {
          out.push(JSON.parse(text))
        } catch {
          // 半行、坏行：跳过
        }
      }
      return out
    },
    // 整份重写：先写临时文件再改名，正本被占着的当口也不至于写坏半行；
    // 顺手把老掉终态的信清一清，mail.jsonl 才不会一直变胖
    save(letters) {
      mkdirSync(dir, { recursive: true })
      const list = (Array.isArray(letters) ? letters : []).filter(Boolean)
      // 终态的信里最后 KEEP_DONE 尾一定留；比这更早的，7 天内也留
      let kept = 0
      const recent = new Set()
      for (let i = list.length - 1; i >= 0; i -= 1) {
        const letter = list[i]
        if (!DONE.has(String(letter.status))) continue
        kept += 1
        if (kept <= KEEP_DONE) recent.add(letter)
      }
      const lines = []
      for (const letter of list) {
        if (DONE.has(String(letter.status)) && !recent.has(letter) && now() - Date.parse(letter.at ?? '') >= KEEP_DAYS_MS) continue
        lines.push(JSON.stringify(pick(letter)))
      }
      const tmp = `${file}.tmp`
      writeFileSync(tmp, lines.length ? `${lines.join('\n')}\n` : '', 'utf8')
      renameRetry(rename, tmp, file)
    },
  }
}
