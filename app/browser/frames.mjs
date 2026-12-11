// 内置浏览器宿主和桌伴主进程之间「画面和接管」这条线怎么分包。
// 宿主（每个 bot 一个 Electron 进程）把页面画面一帧一帧发过来，主进程把人在面板里的鼠标、键盘、打字发过去。
// 模型用的 Playwright 走另一条线（调试管道），跟这条分开：这条只有主进程碰得到，网页里的脚本碰不到。
//
// 一包 = 4 字节长度（大端，不含这 4 字节）+ 1 字节种类 + 内容：
//   种类 1：JSON（UTF-8），控制消息，两边都发；
//   种类 2：一帧画面（宿主 → 主进程）：2 字节宽 + 2 字节高（大端）+ JPEG 原文。
// 两边各用一个 createReader 接字节流（会拆包、会拼包），用 encodeJson / encodeFrame 发。
// 这个文件两边都用，只引 Buffer（Node 和 Electron 主进程都有），不引别的。

export const KIND_JSON = 1
export const KIND_FRAME = 2
// 一包最大 8 MB：一帧 1280 宽的 JPEG 远小于这个数；超了就是线上的字节乱了
export const MAX_PACKET = 8 * 1024 * 1024
// 控制消息（JSON）另有一个小上限：网页能让宿主发来一个巨大的页面列表（带 1.9 MB 的网址），
// 主进程收到这种包只是丢掉这一包，不该断管道、也不该把宿主带走
export const MAX_JSON_PACKET = 64 * 1024

function packet(kind, body) {
  const head = Buffer.alloc(5)
  head.writeUInt32BE(body.length + 1, 0)
  head.writeUInt8(kind, 4)
  return Buffer.concat([head, body])
}

export function encodeJson(message) {
  return packet(KIND_JSON, Buffer.from(JSON.stringify(message), 'utf8'))
}

export function encodeFrame({ width, height, jpeg }) {
  const size = Buffer.alloc(4)
  size.writeUInt16BE(Math.max(0, Math.min(65535, Math.round(width) || 0)), 0)
  size.writeUInt16BE(Math.max(0, Math.min(65535, Math.round(height) || 0)), 2)
  return packet(KIND_FRAME, Buffer.concat([size, Buffer.from(jpeg)]))
}

// 收字节：push(chunk) 每拼出一整包调一次 onMessage
//   JSON 包 → onMessage({ kind: 'json', message })
//   画面包 → onMessage({ kind: 'frame', width, height, jpeg })
// 长度不对（0、超过上限）或 JSON 解不开：调 onError 并丢掉后面所有字节（线已经乱了，接着读只会更乱，让调用方断开重连）。
//
// 两种包的上限可以分开给（options.maxJson / options.maxFrame）：
// JSON 包超过 maxJson：只丢掉这一包（onLimit 里记一条），管道不断；画面包超过 maxFrame：线乱了，断。
// 长度一律先看再收：超大的那一包不等它拼完，来的字节直接扔掉，不占内存。
export function createReader(onMessage, onError = () => {}, options = {}) {
  const maxJson = options.maxJson ?? MAX_PACKET
  const maxFrame = options.maxFrame ?? MAX_PACKET
  const onLimit = options.onLimit ?? (() => {})
  let pending = Buffer.alloc(0)
  let skip = 0 // 正在丢掉的字节数（这一包太大，来的字节直接扔）
  let broken = false
  const fail = (reason) => {
    broken = true
    pending = Buffer.alloc(0)
    skip = 0
    onError(new Error(reason))
  }
  return {
    push(chunk) {
      if (broken) return
      const buf = pending.length === 0 ? Buffer.from(chunk) : Buffer.concat([pending, chunk])
      pending = Buffer.alloc(0)
      let at = 0
      for (;;) {
        if (skip > 0) {
          const n = Math.min(skip, buf.length - at)
          skip -= n
          at += n
          if (at >= buf.length) break
          continue
        }
        if (buf.length - at < 5) break
        const length = buf.readUInt32BE(at)
        const kind = buf.readUInt8(at + 4)
        if (length < 1) return fail(`bad packet length ${length}`)
        if (kind === KIND_JSON && length > maxJson) {
          onLimit({ kind, length, limit: maxJson }) // 太大：丢掉这一包，管道不断
          at += 5
          skip = length - 1 // 长度里含种类那一个字节
          continue
        }
        if (kind !== KIND_JSON && kind !== KIND_FRAME) return fail(`unknown packet kind ${kind}`)
        if (kind === KIND_FRAME && length > maxFrame) return fail(`packet too large ${length}`)
        if (buf.length - at < 4 + length) break
        const body = buf.subarray(at + 5, at + 4 + length)
        at += 4 + length
        if (kind === KIND_JSON) {
          let message
          try {
            message = JSON.parse(body.toString('utf8'))
          } catch {
            return fail('bad json packet')
          }
          onMessage({ kind: 'json', message })
        } else {
          if (body.length < 4) return fail('short frame packet')
          onMessage({ kind: 'frame', width: body.readUInt16BE(0), height: body.readUInt16BE(2), jpeg: Buffer.from(body.subarray(4)) })
        }
      }
      pending = at < buf.length ? buf.subarray(at) : Buffer.alloc(0)
    },
  }
}
