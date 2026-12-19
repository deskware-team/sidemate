// 真宿主测试：起真的 Electron 宿主（离屏、隐藏），这边冒充主进程：
// 面板线收它的画面和页面列表，调试管道（fd3/fd4）用来驱动页面。
//
// 查的是审核人复现的那几件事：页面列表别把主进程卡死、弹窗别无限开、
// 网页的 alert 别在桌面上弹框、人在接管的时候当前页别被后台页抢走。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createReader, encodeJson } from '../../app/browser/frames.mjs'
import { killTree } from '../../app/dsh/proc.mjs'

const ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))

let electronPath = ''
try {
  electronPath = (await import('electron')).default
} catch {
  electronPath = '' // 这台机器没装 electron 就跳过
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitFor(fn, { timeout = 20000, step = 100 } = {}) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const got = await fn()
    if (got) return got
    await sleep(step)
  }
  return null
}

// 调试管道这一头：命令写进 fd3，回复从 fd4 读（\0 分隔）
function cdpClient(child) {
  const waiters = new Map()
  let buf = Buffer.alloc(0)
  let seq = 0
  child.stdio[4].on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk])
    let i
    while ((i = buf.indexOf(0)) >= 0) {
      const text = buf.subarray(0, i).toString('utf8')
      buf = buf.subarray(i + 1)
      let msg
      try {
        msg = JSON.parse(text)
      } catch {
        continue
      }
      const waiter = waiters.get(msg.id)
      if (waiter) {
        waiters.delete(msg.id)
        waiter(msg)
      }
    }
  })
  return {
    send(method, params = {}, sessionId = '') {
      const id = ++seq
      const msg = { id, method, params }
      if (sessionId) msg.sessionId = sessionId
      const body = Buffer.from(JSON.stringify(msg), 'utf8')
      child.stdio[3].write(Buffer.concat([body, Buffer.from([0])]))
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          waiters.delete(id)
          reject(new Error(`cdp timeout: ${method}`))
        }, 15000)
        timer.unref?.()
        waiters.set(id, (got) => {
          clearTimeout(timer)
          resolve(got)
        })
      })
    },
  }
}

// 面板线这一头：只收，不发（接管那条除外）
function startPanel(pipe) {
  const messages = []
  const sockets = new Set()
  let hello = null
  const server = net.createServer((socket) => {
    sockets.add(socket)
    const reader = createReader((packet) => {
      if (packet.kind !== 'json' || !packet.message) return
      messages.push(packet.message)
      if (packet.message.type === 'hello') hello = packet.message
    }, () => {})
    socket.on('data', (chunk) => reader.push(chunk))
    socket.on('error', () => {})
    socket.on('close', () => sockets.delete(socket))
  })
  server.on('error', () => {})
  server.listen(pipe)
  return {
    messages,
    waitHello: () => waitFor(() => hello),
    send(message) {
      for (const socket of sockets) socket.write(encodeJson(message))
    },
    close() {
      for (const socket of sockets) socket.destroy()
      server.close()
    },
  }
}

test('真宿主：页面列表有上限、弹窗最多 5 个、alert 不弹、接管时当前页不动', { timeout: 240000 }, async (t) => {
  if (!electronPath || process.platform !== 'win32') {
    t.skip('真宿主测试只在 Windows 上跑（面板线用的是 Windows 命名管道）')
    return
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sidemate-host-'))
  const pipe = `\\\\.\\pipe\\sidemate-host-test-${randomBytes(8).toString('hex')}`
  const token = randomBytes(16).toString('hex')
  const panel = startPanel(pipe)
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8')
    if (req.url.startsWith('/file.txt')) {
      res.setHeader('content-disposition', 'attachment; filename="file.txt"')
      res.end('hello')
      return
    }
    if (req.url.startsWith('/pop')) {
      res.end('<title>pop</title>')
      return
    }
    if (req.url.startsWith('/plain')) {
      res.end('<title>plain</title>')
      return
    }
    // 1.9 MB 的 hash，再一直改标题
    res.end(`<title>flood</title><script>location.hash='x'.repeat(1900000);let n=0;setInterval(()=>{document.title='t'+(n++)},5)</script>`)
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const site = `http://127.0.0.1:${server.address().port}`

  const { spawn } = await import('node:child_process')
  const child = spawn(
    electronPath,
    [ROOT, '--browser-host', '--bot', 'test', '--profile', path.join(root, 'profile'), '--downloads', path.join(root, 'downloads')],
    {
      stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe'],
      env: { ...process.env, SIDEMATE_PANEL_PIPE: pipe, SIDEMATE_PANEL_TOKEN: token },
      windowsHide: true,
    },
  )
  child.stdout?.resume()
  child.stderr?.resume()

  try {
    assert.ok(await panel.waitHello(), '宿主没连上面板线')
    const cdp = cdpClient(child)
    const target = await waitFor(async () => {
      const got = await cdp.send('Target.getTargets')
      return (got.result?.targetInfos || []).find((one) => one.type === 'page') || null
    })
    assert.ok(target, '找不到页面')
    const attached = await cdp.send('Target.attachToTarget', { targetId: target.targetId, flatten: true })
    const session = attached.result.sessionId

    const evaluate = async (expression, extra = {}) => {
      const got = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, ...extra }, session)
      return got.result?.result?.value
    }
    const navigate = async (url) => {
      await cdp.send('Page.navigate', { url }, session)
      await waitFor(async () => (await evaluate('document.readyState')) === 'complete')
    }
    const lastPages = () => {
      const list = panel.messages.filter((one) => one.type === 'pages')
      return list.length ? list[list.length - 1].pages : []
    }

    // 1. 页面列表：4 秒里别发成几百包，网址和标题都裁短
    const mark = panel.messages.length
    await navigate(`${site}/`)
    await sleep(4000)
    const floodPages = panel.messages.slice(mark).filter((one) => one.type === 'pages')
    assert.ok(floodPages.length <= 25, `4 秒里发了 ${floodPages.length} 包页面列表`)
    let bytes = 0
    for (const one of floodPages) {
      bytes += JSON.stringify(one).length
      assert.ok(one.pages.length <= 20, `页面列表里有 ${one.pages.length} 个页面`)
      for (const one2 of one.pages) {
        assert.ok(one2.url.length <= 2048, `网址有 ${one2.url.length} 个字符`)
        assert.ok(one2.title.length <= 200, `标题有 ${one2.title.length} 个字符`)
      }
    }
    assert.ok(bytes < 512 * 1024, `页面列表一共 ${bytes} 字节`)
    const floodUrl = lastPages()[0]?.url || ''
    assert.equal(floodUrl.length, 2048, '1.9 MB 的网址没被截短')

    // 2. 网页的 alert 不弹框：直接返回
    await navigate(`${site}/plain`)
    assert.equal(await evaluate('window.alert("x"); "after"'), 'after', 'alert 弹了框')

    // 3. 后台页刷新不抢当前页：新弹窗是明确开出来的，会切过去
    await evaluate('window.open("/pop", "_blank")', { userGesture: true })
    const gotPop = await waitFor(() => lastPages().some((one) => String(one.url).includes('/pop')))
    assert.ok(gotPop, '弹窗没开出来')
    const popId = lastPages().find((one) => String(one.url).includes('/pop')).id
    assert.equal(lastPages().find((one) => one.id === popId).active, true, '新开的弹窗没有切过去')

    // 后台页（主页面）刷新，当前页不动
    await navigate(`${site}/plain?again`)
    await sleep(1500)
    const stillPop = lastPages().find((one) => one.id === popId)
    assert.ok(stillPop, '弹窗不见了')
    assert.equal(stillPop.active, true, '后台页刷新把当前页抢走了')

    // 4. 人在接管：当前页锁住
    panel.send({ type: 'takeover', on: true })
    await sleep(200)
    await evaluate('window.open("/pop2", "_blank")', { userGesture: true })
    await sleep(1500)
    const afterTakeover = lastPages().find((one) => one.id === popId)
    assert.ok(afterTakeover, '弹窗不见了')
    assert.equal(afterTakeover.active, true, '接管期间当前页被换掉了')
    panel.send({ type: 'takeover', on: false })

    // 5. 页签 / 地址栏那三条：activate 切页、open 开新页（人自己开的切过去）、navigate 当前页打开；拦下的一律不动
    const others = lastPages().filter((one) => one.id !== popId)
    const backId = others[0]?.id
    panel.send({ type: 'activate', id: backId })
    await waitFor(() => lastPages().find((one) => one.id === backId)?.active === true)
    panel.send({ type: 'navigate', url: `${site}/plain?nav` })
    await waitFor(() => String(lastPages().find((one) => one.id === backId)?.url || '').includes('/plain?nav'))
    panel.send({ type: 'open', url: `${site}/pop3` })
    const opened = await waitFor(() => lastPages().find((one) => String(one.url).includes('/pop3')))
    assert.ok(opened, 'open 没开出新页')
    assert.equal(opened.active, true, '人自己开的页没切过去')
    // file:、javascript: 这类拦下：不开新页、也不动当前页（about:blank 只许「＋」那条路）
    const count = lastPages().length
    panel.send({ type: 'navigate', url: 'file:///C:/Windows' })
    panel.send({ type: 'open', url: 'javascript:1' })
    panel.send({ type: 'open', url: 'about:config' })
    await sleep(800)
    assert.equal(lastPages().length, count, '拦下的不开新页')
    assert.equal(lastPages().find((one) => one.active)?.id, opened.id, '拦下的不动当前页')

    // 6. 同时最多 5 个页面，超了不再开
    await evaluate('for (let i = 0; i < 6; i += 1) window.open("/popx", "_blank")', { userGesture: true })
    await sleep(2500)
    assert.ok(lastPages().length <= 5, `同时有 ${lastPages().length} 个页面`)

    // 7. 下载完成要报上来，同名的不覆盖
    const click = async () => evaluate(
      '(() => { const a = document.createElement("a"); a.href = "/file.txt"; a.download = "file.txt"; document.body.appendChild(a); a.click(); return "clicked" })()',
      { userGesture: true },
    )
    await click()
    const first = await waitFor(() => panel.messages.find((one) => one.type === 'download'), { timeout: 20000 })
    assert.ok(first, '下载完成没有报上来')
    assert.equal(first.name, 'file.txt')
    assert.ok(fs.existsSync(first.path), '下载的文件不在')
    await click()
    const second = await waitFor(() => panel.messages.filter((one) => one.type === 'download')[1], { timeout: 20000 })
    assert.ok(second, '第二次下载没有报上来')
    assert.equal(second.name, 'file (1).txt', '同名文件被覆盖了')
  } finally {
    panel.close()
    killTree(child)
    server.close()
    await sleep(500)
    // 机器忙时浏览器进程退得慢，文件还占着：多试几次再删（删不掉不算这条测试失败）
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }) } catch { /* 临时目录留着，系统会清 */ }
  }
})
