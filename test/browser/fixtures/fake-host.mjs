// 假宿主：测试里用的浏览器宿主替身，不依赖 Electron。行为照约定来：
// - 调试管道：从 fd 3 读 \0 结尾的 JSON，往 fd 4 回 { id, result: { method } }
// - 面板线：连上管道第一包发 hello；收到 view on 就发一帧假 JPEG；收到 input、text 就回显到 stdout；收到 close 就退出
// 环境变量 FAKE_HOST_STUBBORN=1 时不听 close 也不自己退（测「杀进程树」那条路）。
// 环境变量 FAKE_HOST_NO_PANEL=1 时不连面板线（测「宿主起不来」那条路）。
// 环境变量 FAKE_HOST_EXIT=1 时起来就退（测「宿主没打招呼就退出」那条路）。
//
// fd 3、fd 4 用 net.Socket 拿（不是 fs.createReadStream）：后者会在工作线程里卡着读，进程退不出去。

import net from 'node:net'
import { createReader, encodeFrame, encodeJson } from '../../../app/browser/frames.mjs'

const argv = process.argv.slice(2)
// 不是被当成宿主拉起来的（npm test 不带路径时 node --test 会把 test\ 下每个 .mjs 都跑一遍）：什么都不做
if (!argv.includes('--browser-host')) process.exit(0)
const argOf = (name) => {
  const i = argv.indexOf(name)
  return i >= 0 ? argv[i + 1] : ''
}
const bot = argOf('--bot')
const pipe = process.env.SIDEMATE_PANEL_PIPE || ''
const token = process.env.SIDEMATE_PANEL_TOKEN || ''
const stubborn = process.env.FAKE_HOST_STUBBORN === '1'

// 起来就退：宿主没打招呼就死掉了
if (process.env.FAKE_HOST_EXIT === '1') process.exit(0)

const echo = (value) => process.stdout.write(`${JSON.stringify(value)}\n`)

const toHost = new net.Socket({ fd: 4, readable: false, writable: true })
toHost.on('error', () => {})

const fromHost = new net.Socket({ fd: 3, readable: true, writable: false })
fromHost.on('error', () => {})
let pending = Buffer.alloc(0)
fromHost.on('data', (chunk) => {
  pending = Buffer.concat([pending, chunk])
  let i
  while ((i = pending.indexOf(0)) >= 0) {
    const text = pending.subarray(0, i).toString('utf8')
    pending = pending.subarray(i + 1)
    let message = null
    try {
      message = JSON.parse(text)
    } catch {
      // 不是 JSON：不管
    }
    toHost.write(
      `${JSON.stringify({
        id: message?.id ?? 0,
        result: { method: message?.method ?? '', text: message?.text ?? null },
      })}\0`,
    )
  }
})

if (pipe && process.env.FAKE_HOST_NO_PANEL !== '1') {
  const socket = net.connect(pipe, () => {
    socket.write(encodeJson({ type: 'hello', token, bot }))
    socket.write(
      encodeJson({
        type: 'pages',
        pages: [{ id: 'p1', url: 'about:blank', title: '空白', active: true }],
      }),
    )
  })
  socket.on('error', () => process.exit(0))
  socket.on('close', () => process.exit(0))
  const reader = createReader(
    (packet) => {
      if (packet.kind !== 'json') return
      const message = packet.message
      if (message.type === 'view') {
        if (message.on) {
          socket.write(
            encodeFrame({ width: 640, height: 480, jpeg: Buffer.from([0xff, 0xd8, 0xff, 0xdb, 0x00, 0x01, 0xff, 0xd9]) }),
          )
        }
      } else if (message.type === 'input') {
        echo({ echo: 'input', event: message.event })
      } else if (message.type === 'text') {
        echo({ echo: 'text', text: message.text })
      } else if (message.type === 'activate') {
        echo({ echo: 'activate', id: message.id })
      } else if (message.type === 'open') {
        echo({ echo: 'open', url: message.url })
      } else if (message.type === 'navigate') {
        echo({ echo: 'navigate', url: message.url })
      } else if (message.type === 'close') {
        if (!stubborn) process.exit(0)
      }
    },
    () => process.exit(0),
  )
  socket.on('data', (chunk) => reader.push(chunk))
}
