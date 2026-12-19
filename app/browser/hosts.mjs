// 每个 bot 一个浏览器宿主：起、停、闲了收、面板线和调试管道都从这里管。
// 宿主是桌伴自己的第二个进程（带 --browser-host 开关再起一次），每个 bot 一份 profile 和下载目录。
// 调试管道那一头在 proxy.mjs，面板线也在 proxy.mjs，这里只管生命周期。

import { spawn as nodeSpawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { t } from '../copy/copy.mjs'
import { killTree } from '../dsh/proc.mjs'
import { hostEnv } from './env.mjs'
import { createCdpBridge, createPanelServer, RESERVED_ID_MAX } from './proxy.mjs'

export function createHosts({
  command,
  baseArgs = [],
  profileDir,
  downloadsDir,
  idleMs = 10 * 60 * 1000,
  spawn = nodeSpawn,
  startTimeoutMs = 20000,
  closeWaitMs = 5000,
  env = process.env,
  createBridge = createCdpBridge,
}) {
  const bots = new Map()
  const eventCbs = []

  function stateOf(botId) {
    let st = bots.get(botId)
    if (!st) {
      st = {
        botId,
        bridge: null,
        bridgePromise: null,
        panel: null,
        child: null,
        starting: null,
        stopping: null,
        viewOn: false,
        timer: null,
        cbs: { frame: [], pages: [], download: [], close: null },
      }
      bots.set(botId, st)
    }
    return st
  }

  const emit = (event) => {
    for (const fn of eventCbs) {
      try {
        fn(event)
      } catch {
        // 回调自己的事，别影响别人
      }
    }
  }

  // 调试管道这一头：同一个 bot 永远给同一个地址（地址变了主进程会以为要重开会话）。
  async function bridgeOf(botId) {
    const st = stateOf(botId)
    if (!st.bridgePromise) {
      st.bridgePromise = createBridge()
        .then((bridge) => {
          st.bridge = bridge
          bridge.onClient(() => {
            void ensure(botId).catch((err) => {
              // 宿主起不来：把这个客户端断开、pending 清掉，别让 MCP 那边干等超时
              bridge.detach()
              emit({ type: 'start-failed', botId, error: err?.message || String(err) })
            })
          })
          bridge.onClose(() => touch(botId))
          return bridge
        })
        .catch((err) => {
          st.bridgePromise = null // 这次没成：清掉，下次再试，别让这个 bot 到重启都没浏览器
          throw err
        })
    }
    return st.bridgePromise
  }

  async function endpointFor(botId) {
    const bridge = await bridgeOf(botId)
    return bridge.url
  }

  async function mcpServerFor(botId, { nodePath, cliPath, outputDir }) {
    const endpoint = await endpointFor(botId)
    return {
      name: 'browser',
      command: nodePath,
      args: [cliPath, '--browser', 'chromium', '--output-dir', outputDir, '--image-responses', 'omit'],
      // 口令只在环境变量里，不进命令行：同一台机器上别的程序看得见别人的命令行
      env: [{ name: 'PLAYWRIGHT_MCP_CDP_ENDPOINT', value: endpoint }],
    }
  }

  function panelFor(st) {
    if (!st.panel) {
      const panel = createPanelServer({ bot: st.botId })
      st.panel = panel
      panel.onFrame((frame) => {
        for (const fn of st.cbs.frame) fn(frame)
      })
      panel.onPages((pages) => {
        for (const fn of st.cbs.pages) fn(pages)
      })
      panel.onDownload((info) => {
        for (const fn of st.cbs.download) fn(info)
      })
      panel.onClose(() => {
        st.viewOn = false
        if (st.cbs.close) st.cbs.close()
      })
    }
    return st.panel
  }

  async function ensure(botId) {
    const st = stateOf(botId)
    if (st.stopping) await st.stopping // 正在停：等它停完再起新的，别把客户端挂在要死的宿主上
    if (st.child) {
      touch(botId)
      return st
    }
    if (st.starting) return st.starting // 同一个 bot 并发调两次只起一个
    st.starting = start(botId, st).finally(() => {
      st.starting = null
    })
    return st.starting
  }

  async function start(botId, st) {
    const bridge = await bridgeOf(botId)
    const panel = panelFor(st)
    const profile = profileDir(botId)
    const downloads = downloadsDir(botId)
    mkdirSync(profile, { recursive: true })
    mkdirSync(downloads, { recursive: true })
    const child = spawn(
      command,
      [...baseArgs, '--browser-host', '--bot', botId, '--profile', profile, '--downloads', downloads],
      {
        stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe'],
        env: hostEnv(env, { pipe: panel.pipe, token: panel.token }),
        windowsHide: true,
      },
    )
    st.child = child
    child.stdout?.resume() // 宿主的输出别堵着管道
    child.stderr?.resume()
    // 起不来（文件不存在之类）马上就知道，不用干等到超时
    const spawnFailed = new Promise((_, reject) => {
      child.on('error', (err) => reject(err))
    })
    // 宿主自己退了：马上就知道失败，不用白等满 20 秒
    const exited = new Promise((_, reject) => {
      child.once('exit', (code) => reject(new Error(`browser host exited (${code})`)))
    })
    child.on('exit', (code) => onExit(botId, st, child, code))
    try {
      await withTimeout(
        Promise.race([panel.ready, spawnFailed, exited]),
        startTimeoutMs,
        t('browserHost.notReady', { botId, ms: startTimeoutMs }),
      )
    } catch (err) {
      st.child = null
      killTree(child)
      panel.close()
      if (st.panel === panel) st.panel = null
      throw err
    }
    bridge.attach(child)
    touch(botId)
    emit({ type: 'started', botId }) // 面板开着在看这个 bot 的浏览器：这时候才接得上画面
    return st
  }

  function onExit(botId, st, child, code) {
    if (st.child !== child) return
    st.child = null
    st.viewOn = false
    if (st.panel) {
      st.panel.close()
      st.panel = null
    }
    emit({ type: 'exited', botId, code }) // 宿主自己崩了：清掉状态，下次用到再起
  }

  function panelOf(botId) {
    const st = stateOf(botId)
    return {
      // fit：{ aspect 看画面那一块的高 / 宽, pageWidth 网页按多宽排 }，宿主照它改页面大小（画面正好填满、缩放）
      view(on, maxWidth = 1280, fit) {
        st.viewOn = !!on
        touch(botId)
        if (on) {
          // 开着画面就得有宿主：起好了再把「要看画面」这条发过去
          ensure(botId)
            .then(() => st.panel?.view(true, maxWidth, fit))
            .catch(() => {})
          return
        }
        st.panel?.view(false, maxWidth) // 宿主没起：什么都不做
      },
      input(event) {
        st.panel?.input(event)
      },
      text(text) {
        st.panel?.text(text)
      },
      // 人接管 / 交还：宿主那边锁住当前页（后台页刷新、弹窗都不许把面板抢走，免得密码打进别的页）
      takeover(on) {
        st.panel?.send({ type: 'takeover', on: !!on })
      },
      // 页签：切到哪一页（宿主那头只认自己现有页面里的 id）
      activate(id) {
        st.panel?.send({ type: 'activate', id })
      },
      // 页签上的「×」：关掉那一页（宿主那头只认自己现有页面里的 id）
      closePage(id) {
        st.panel?.send({ type: 'closePage', id })
      },
      // 新开一页（「＋」、地址栏、网页卡点开）：宿主没起就先起它，起来再开
      open(url) {
        touch(botId)
        if (st.child) {
          st.panel?.send({ type: 'open', url })
          return
        }
        ensure(botId).then(() => st.panel?.send({ type: 'open', url })).catch(() => {})
      },
      // 地址栏回车：在当前页打开
      navigate(url) {
        st.panel?.send({ type: 'navigate', url })
      },
      onFrame(fn) {
        st.cbs.frame.push(fn)
      },
      onPages(fn) {
        st.cbs.pages.push(fn)
      },
      onDownload(fn) {
        st.cbs.download.push(fn)
      },
      onClose(fn) {
        st.cbs.close = fn
      },
      get panel() {
        return st.panel // 宿主没起就是没有：不新建一个空的管道服务
      },
    }
  }

  function clearIdle(st) {
    if (st.timer) {
      clearTimeout(st.timer)
      st.timer = null
    }
  }

  function touch(botId) {
    const st = bots.get(botId)
    if (!st) return
    clearIdle(st)
    if (!idleMs || idleMs <= 0) return
    st.timer = setTimeout(() => {
      void checkIdle(botId)
    }, idleMs)
    st.timer.unref?.()
  }

  async function checkIdle(botId) {
    const st = bots.get(botId)
    if (!st || !st.child) return
    const busy = (st.bridge?.hasClient?.() ?? false) || st.viewOn
    if (busy) touch(botId)
    else await stop(botId) // 没人用了就收宿主，地址不变，下次用到再起
  }

  async function stop(botId) {
    const st = bots.get(botId)
    if (!st) return
    if (st.stopping) return st.stopping // 已经在停了：等那一次停完
    st.stopping = stopNow(st).finally(() => {
      st.stopping = null
    })
    return st.stopping
  }

  async function stopNow(st) {
    clearIdle(st)
    const child = st.child
    if (!child) {
      if (st.panel) {
        st.panel.close()
        st.panel = null
      }
      return
    }
    // 先请浏览器自己关，再请宿主退出
    try {
      // 用保留的 id：跟客户端的 id 区间分开，这个回包不转给客户端
      const message = JSON.stringify({ id: RESERVED_ID_MAX - 1, method: 'Browser.close' })
      child.stdio[3]?.write(Buffer.from(`${message}\0`, 'utf8'))
    } catch {
      // 管道已经断了
    }
    try {
      st.panel?.send({ type: 'close' })
    } catch {
      // 面板已经断了
    }
    if (!(await waitExit(child, closeWaitMs))) {
      killTree(child) // 不退就杀进程树
      await waitExit(child, 2000)
    }
    if (st.child === child) st.child = null
    if (st.panel) {
      st.panel.close()
      st.panel = null
    }
  }

  async function stopAll() {
    for (const botId of [...bots.keys()]) await stop(botId)
    for (const st of bots.values()) {
      if (st.bridge) await st.bridge.close()
    }
  }

  function withTimeout(promise, ms, message) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(message)), ms)
      promise.then(
        (value) => {
          clearTimeout(timer)
          resolve(value)
        },
        (err) => {
          clearTimeout(timer)
          reject(err)
        },
      )
    })
  }

  function waitExit(child, ms) {
    if (child.exitCode !== null || child.signalCode) return Promise.resolve(true)
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), ms)
      child.once('exit', () => {
        clearTimeout(timer)
        resolve(true)
      })
    })
  }

  return {
    endpointFor,
    mcpServerFor,
    ensure,
    // 这个 bot 的宿主现在起着没有（面板只在起着时接画面，不为了看一眼去起一个）
    isRunning: (botId) => Boolean(bots.get(botId)?.child),
    panelOf,
    stop,
    stopAll,
    onEvent(fn) {
      eventCbs.push(fn)
    },
  }
}
