// 真宿主（Electron）这条路的测试：换一个 CDP 客户端，页面还得挂得上。
// 这里只查 CDP 层面（自动挂上的事件、Target.getTargets），不碰画面。
// 没有 Electron（开发机上没装依赖）就跳过。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocket } from 'ws'
import { createHosts } from '../../app/browser/hosts.mjs'

const root = fileURLToPath(new URL('../..', import.meta.url))
const electron = join(root, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron')
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

// 一个 CDP 客户端：记下收到的所有消息（回包和事件），按 id 找回包、按 method 找事件
const cdpClient = async (url) => {
  const ws = new WebSocket(url)
  ws.on('error', () => {})
  await once(ws, 'open')
  const messages = []
  ws.on('message', (data) => messages.push(JSON.parse(data.toString())))
  let lastId = 0
  const waitFor = async (ok, ms, what) => {
    const end = Date.now() + ms
    while (Date.now() < end) {
      const found = messages.find(ok)
      if (found) return found
      await delay(50)
    }
    throw new Error(`等 ${what} 太久了`)
  }
  return {
    ws,
    async ask(method, params) {
      lastId += 1
      const mine = lastId
      ws.send(JSON.stringify({ id: mine, method, params }))
      return waitFor((m) => m.id === mine, 20000, method)
    },
    event(method) {
      return waitFor((m) => m.method === method, 20000, method)
    },
    close() {
      ws.close()
    },
  }
}

const hasBlankPage = (reply) => (reply?.result?.targetInfos || []).some((one) => one.url === 'about:blank')

test(
  '真宿主：第二个客户端也能看到页面',
  { skip: existsSync(electron) ? false : '这台机器上没有 Electron' },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sidemate-real-host-'))
    const hosts = createHosts({
      command: electron,
      baseArgs: [root],
      profileDir: () => join(dir, 'profile'),
      downloadsDir: () => join(dir, 'downloads'),
    })
    try {
      const url = await hosts.endpointFor('bot1')

      const first = await cdpClient(url)
      await first.ask('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true })
      await first.event('Target.attachedToTarget') // 第一个客户端挂上了页面
      assert.ok(hasBlankPage(await first.ask('Target.getTargets')))

      first.close()
      await delay(1500) // 等代理把 setAutoAttach false 送到宿主那儿

      // 第二个客户端：宿主那边挂着的页面要能重新挂上来，不然浏览器工具到重启为止都是瞎的
      const second = await cdpClient(url)
      await second.ask('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true })
      await second.event('Target.attachedToTarget')
      assert.ok(hasBlankPage(await second.ask('Target.getTargets')))

      // 第三个客户端来了、第二个一直不走（清空对话以后新会话的 Playwright MCP，旧会话的那个还连着）：
      // 顶掉第二个，第三个照样看得到页面
      const third = await cdpClient(url)
      await third.ask('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true })
      await third.event('Target.attachedToTarget')
      assert.ok(hasBlankPage(await third.ask('Target.getTargets')))
      third.close()
      second.close()
    } finally {
      await hosts.stopAll()
    }
  },
)
