// 真窗口测试用的小工具（test/byok/screen.test.mjs、test/settings/display-screen.test.mjs 用）：
// 起一个带调试端口的 Electron，连上它的页面，在页面里跑一段、截图。
// 调试端口不写死：挑一个这会儿空着的随机高端口（20000 起，避开 9491–9499 那几个别的测试在用的）；
// Electron 报 bind() 失败（端口刚好被别人抢了）就换一个再起，最多 5 次。
// 端口认不认只看自己这个进程 stderr 里那行「DevTools listening on ws://127.0.0.1:<端口>/」，不会连到别人开着的调试端口上。
// 本文件也会被 npm test 当测试扫到：只导出函数，纯 node 下 import 不起任何东西。

import { spawn, spawnSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'

const LOW = 20000
const HIGH = 60000

// 挑一个这会儿在 127.0.0.1 上空着的随机高端口
async function freePort() {
  for (let i = 0; i < 20; i++) {
    const port = LOW + Math.floor(Math.random() * (HIGH - LOW))
    const ok = await new Promise((resolve) => {
      const server = createServer()
      server.once('error', () => resolve(false))
      server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)))
    })
    if (ok) return port
  }
  throw new Error('挑不出空着的端口')
}

// 收掉整棵进程树（Windows 上 child.kill 只杀主进程）；只动自己起的这一个 pid
async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return
  const gone = new Promise((resolve) => child.once('exit', resolve))
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  else child.kill()
  await Promise.race([gone, sleep(5000)])
}

// 起 Electron：args 里别带 --remote-debugging-port，这里加。
// 回 { child, port, log(), pages(), stop() }：log() 是到现在为止的 stderr
export async function launch({ electron, args = [], cwd, env, tries = 5, waitMs = 20_000 }) {
  let last = ''
  for (let i = 0; i < tries; i++) {
    const port = await freePort()
    const child = spawn(electron, [...args, `--remote-debugging-port=${port}`], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let stderr = ''
    child.stdout.resume()
    child.stderr.on('data', (chunk) => { stderr += chunk })
    const how = await new Promise((resolve) => {
      const finish = (value) => { clearTimeout(timer); clearInterval(poll); child.off('exit', onExit); resolve(value) }
      const check = () => {
        if (stderr.includes(`DevTools listening on ws://127.0.0.1:${port}/`)) finish('ok')
        else if (/bind\(\)|Cannot start http server for devtools/i.test(stderr)) finish('busy')
      }
      const onExit = () => finish('exit')
      const timer = setTimeout(() => finish('timeout'), waitMs)
      const poll = setInterval(check, 50)
      child.on('exit', onExit)
      check()
    })
    if (how === 'ok') {
      return {
        child,
        port,
        log: () => stderr,
        pages: async () => {
          const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json())
          return list.filter((item) => item.type === 'page')
        },
        stop: () => stop(child),
      }
    }
    last = `${how}（端口 ${port}）：${stderr.slice(-1500)}`
    await stop(child)
    if (how !== 'busy') break
  }
  throw new Error(`Electron 没起来：${last}`)
}

export function connect(target) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(target.webSocketDebuggerUrl)
    ws.addEventListener('open', () => resolve(ws), { once: true })
    ws.addEventListener('error', reject, { once: true })
  })
}

// 发一条调试协议命令、等它回话（每条一个新编号，同一个连接上并发也不串）
let seq = 0
function call(ws, method, params) {
  return new Promise((resolve, reject) => {
    const id = (seq += 1)
    const onMessage = (event) => {
      const message = JSON.parse(event.data)
      if (message.id !== id) return
      ws.removeEventListener('message', onMessage)
      if (message.error) reject(new Error(message.error.message))
      else resolve(message.result)
    }
    ws.addEventListener('message', onMessage)
    ws.send(JSON.stringify({ id, method, params }))
  })
}

// 在页面里跑一段，拿回值；页面里抛错就在这里抛（带上页面的报错原文），不悄悄变成 undefined
export async function evaluate(ws, source) {
  const result = await call(ws, 'Runtime.evaluate', { expression: source, returnByValue: true, awaitPromise: true })
  if (result?.exceptionDetails) {
    const one = result.exceptionDetails
    throw new Error(`页面里报错：${one.exception?.description || one.text}\n${source.slice(0, 300)}`)
  }
  return result?.result?.value
}

// 截一张整页的图：走调试端口的 Page.captureScreenshot（不用 Electron 那个会抖的整屏截法）
export async function shoot(ws) {
  const result = await call(ws, 'Page.captureScreenshot', { format: 'png' })
  return Buffer.from(result.data, 'base64')
}

// 等页面里一段式子成真（回真值就回它）；到点了还不成就回最后那个值
export async function until(ws, source, { timeout = 10_000, every = 100 } = {}) {
  const end = Date.now() + timeout
  let value
  for (;;) {
    value = await evaluate(ws, source).catch(() => undefined)
    if (value || Date.now() > end) return value
    await sleep(every)
  }
}

// 删临时目录：进程树刚收掉时 Windows 上还有子进程攥着文件（EPERM / EBUSY），隔一会儿再删，最多等 10 秒；
// 还删不掉只提一句，不让一个临时目录把跑通了的测试判成没过
export async function removeDir(dir) {
  for (let i = 0; i < 50; i++) {
    try {
      rmSync(dir, { recursive: true, force: true })
      return
    } catch (error) {
      if (i === 49) console.warn(`临时目录没删掉：${dir}（${error.code || error.message}）`)
      else await sleep(200)
    }
  }
}
