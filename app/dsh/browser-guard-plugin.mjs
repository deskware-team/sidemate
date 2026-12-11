// 桌伴自己的「浏览器工具闸」dsh 小插件：源码在这里生成，不进仓库。
// 起 dsh 前写到用户目录下的 patches/（跟重试播报插件一个路子），再挂一行补丁。
//
// 为什么要有这个闸：桌伴内置的浏览器是桌伴自己的 Electron，浏览器工具是 Playwright MCP，
// 模型看到的名字是 mcp__browser__browser_*。三件事要拦：
//   1. browser_run_code_unsafe：在 MCP 的 Node 进程里跑任意代码，能读写本机文件（实测模型会自己调）；
//      browser_file_upload：能把本机任意文件传到网页上。这两个一律拒。
//   2. 新开页签：Electron 不支持（Target.createTarget: Not supported），模型会在这上面试半天；
//      直接回一句「在当前页签打开网址」。只剩一个页签时也别关（关了就打不开了，也不能再开）。
//   3. 人在面板里点了「我来」：模型这时候调浏览器工具就挂着等，用户交还了再接着做，模型不知道被挡过。
//
// 接管状态用标记文件表示：<接管目录>/<会话号> 存在 = 这个会话的浏览器正被人接管。
// 标记文件路径由主进程和这个插件用同一套规矩算（见 takeoverFlagName）。
// 这里不许出现钥匙。

import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { t } from '../copy/copy.mjs'
import { writeWhenChanged } from './proc.mjs'
import { WORK_DIR } from '../bots/index.mjs'

// 桌伴内置浏览器的工具名前缀（Playwright MCP 挂上来的名字）
export const BROWSER_PREFIX = 'mcp__browser__'

// 必须拒的几个工具：能越过沙箱（读写本机文件、把本机文件传上网页；browser_drop 也收本机文件路径）
export const DENIED_BROWSER_TOOLS = ['browser_run_code_unsafe', 'browser_file_upload', 'browser_drop']

// 接管标记文件的名字：会话号只留字母、数字、-、_，别的去掉（防路径穿越）。
// 这个函数整个塞进插件源码里，所以自己关门：不用外头任何东西。
export function takeoverFlagName(sessionId) {
  const safe = String(sessionId ?? '').replace(/[^A-Za-z0-9_-]/g, '')
  return safe === '' ? 'session' : safe
}

// 接管标记文件的全路径：<接管目录>/<会话号>。
export function takeoverFlag(takeoverDir, sessionId) {
  if (typeof takeoverDir !== 'string' || takeoverDir === '') return null
  return join(takeoverDir, takeoverFlagName(sessionId))
}

// 按 bot 的接管标记：<接管目录>/bot-<botId>。浏览器是一个 bot 一个，人接管时这个 bot 的所有会话
//（用户那段对话、例行单独开的那段）都得等着。主进程开、关接管时用这个路径
export function takeoverBotFlag(takeoverDir, botId) {
  return takeoverFlag(takeoverDir, `bot-${String(botId ?? '')}`)
}

// 插件源码：起 dsh 时写到用户目录，dsh 按路径加载它。
// 只用到 node:fs、node:path。
export function browserGuardPluginSource() {
  return `// 桌伴自己的「浏览器工具闸」dsh 小插件（起 dsh 时生成）。
// 拒危险工具、新开页签给提示、人接管时模型的浏览器工具先挂着等。
// 接管状态看标记文件：<接管目录>/<会话号> 存在 = 这个会话的浏览器正被人接管。
// 这里不许出现钥匙。

import { existsSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

export const name = 'sidemate-browser-guard'
export const inject = ['tools', 'workingDirectory']

const PREFIX = 'mcp__browser__'
const DENY = new Set(${JSON.stringify(DENIED_BROWSER_TOOLS)})
// 接管时多久看一次标记文件
const STEP_MS = 300

// 拒掉时给模型的几句话：生成时把字嵌进来（dsh 进程里没有 t()）；{tool} 是运行时的工具名
const DENY_TOOL = ${JSON.stringify(t('browserGuard.denyTool'))}
const STILL_TAKEN = ${JSON.stringify(t('browserGuard.stillTaken'))}
const NO_NEW_TAB = ${JSON.stringify(t('browserGuard.noNewTab'))}
const LAST_TAB = ${JSON.stringify(t('browserGuard.lastTab'))}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

${takeoverFlagName.toString()}

export function apply(ctx, config = {}) {
  const takeoverDir = typeof config.takeoverDir === 'string' ? config.takeoverDir : ''
  const waitMs = Number(config.waitMs) > 0 ? Number(config.waitMs) : 600000
  // 这个会话见过的页签数：关页签前得知道是不是只剩一个
  const tabCounts = new Map()

  const isBrowser = (name) => typeof name === 'string' && name.startsWith(PREFIX)
  const raw = (name) => name.slice(PREFIX.length)
  // 这个会话是哪个 bot 的：工作目录是 ...\\bots\\<id>\\files（老样子是 ...\\bots\\<id>）就是 <id>，
  // 别的（普通任务文件夹）是空串
  const botOf = (session) => {
    try {
      let cwd = resolve(String(ctx.workingDirectory.get(session) || ''))
      if (basename(cwd).toLowerCase() === ${JSON.stringify(WORK_DIR.toLowerCase())}) cwd = dirname(cwd)
      return basename(dirname(cwd)).toLowerCase() === 'bots' ? basename(cwd) : ''
    } catch { return '' }
  }

  // 必须拒的两个工具：跟别的 MCP 里的同名工具没关系
  ctx.tools.guard((exec) => {
    if (!isBrowser(exec && exec.name)) return undefined
    const tool = raw(exec.name)
    if (!DENY.has(tool)) return undefined
    return DENY_TOOL.replace('{tool}', () => tool)
  })

  ctx.on('tools/pre-execute', async (exec, next) => {
    if (!isBrowser(exec && exec.name)) return next()
    const tool = raw(exec.name)
    const sessionId = String((exec.agent && exec.agent.session && exec.agent.session.id) || '')

    // 人在接管：这一步挂着等用户交还（模型不知道被挡过）。
    // 标记两种：按会话（老的）、按 bot（会话的工作目录是 <数据根>\\bots\\<id> 时，这个 bot 的所有会话都等）
    if (takeoverDir !== '') {
      const flags = []
      if (sessionId !== '') flags.push(join(takeoverDir, takeoverFlagName(sessionId)))
      const bot = botOf(exec.agent && exec.agent.session)
      if (bot !== '') flags.push(join(takeoverDir, takeoverFlagName('bot-' + bot)))
      const taken = () => flags.some((one) => existsSync(one))
      if (taken()) {
        const started = Date.now()
        while (Date.now() - started < waitMs) {
          if (exec.signal && exec.signal.aborted) return { kind: 'cancel' }
          if (!taken()) return next()
          await sleep(STEP_MS)
        }
        if (exec.signal && exec.signal.aborted) return { kind: 'cancel' }
        if (!taken()) return next()
        return { kind: 'deny', reason: STILL_TAKEN }
      }
    }

    if (tool === 'browser_tabs') {
      const action = String((exec.arguments && exec.arguments.action) || '')
      const index = Number(exec.arguments && exec.arguments.index)
      const hasIndex = Number.isInteger(index) && index >= 0
      let count = tabCounts.get(sessionId) || 1
      if (action === 'new') {
        return { kind: 'deny', reason: NO_NEW_TAB }
      }
      // shortcut: 页签数只能按模型碰过的痕迹猜（切到第几个、关到第几个，就是几个）。
      // 猜不出就当只有一个——宁可别关，关了内置浏览器就再也打不开了。
      if (action === 'select') {
        if (hasIndex) count = Math.max(count, index + 1)
        tabCounts.set(sessionId, count)
      }
      if (action === 'close') {
        // 关的时候带了 index：说明至少有 index+1 个页签，先把计数抬上去再判断
        if (hasIndex) count = Math.max(count, index + 1)
        if ((!hasIndex || index === 0) && count <= 1) {
          return { kind: 'deny', reason: LAST_TAB }
        }
        const res = await next()
        // 关掉了：计数减一（最少 1），免得最后一个页签被顺手关掉
        if (!res || res.kind !== 'deny') tabCounts.set(sessionId, Math.max(1, count - 1))
        return res
      }
    }

    return next()
  })
}
`
}

// 补丁文字：插一行我们自己的插件（不改 dsh 原有的那些行）。
export function browserGuardPatchYaml(pluginPath, { takeoverDir, waitMs = 600000 } = {}) {
  const dir = typeof takeoverDir === 'string' ? takeoverDir : ''
  const wait = Number(waitMs) > 0 ? Number(waitMs) : 600000
  return [
    '# 桌伴自己的 dsh 补丁：插一行浏览器工具闸插件（拒危险工具、新页签提示、人接管时等着）。',
    '- insert:',
    '    - id: sidemate-browser-guard',
    `      name: ${JSON.stringify(String(pluginPath))}`,
    '      config:',
    `        takeoverDir: ${JSON.stringify(dir)}`,
    `        waitMs: ${wait}`,
    '',
  ].join('\n')
}

// 把插件写进 <home>/patches/，返回 { pluginPath, patchText }；
// 写不动就返回 null（这一轮不能挂内置浏览器：没有闸就不给浏览器工具，由主进程守）。
export function writeBrowserGuardPlugin({ home, takeoverDir, waitMs } = {}) {
  if (typeof home !== 'string' || home === '') return null
  const dir = join(home, 'patches')
  const pluginPath = join(dir, 'browser-guard-plugin.mjs')
  try {
    mkdirSync(dir, { recursive: true })
    writeWhenChanged(pluginPath, browserGuardPluginSource())
  } catch {
    return null
  }
  return { pluginPath, patchText: browserGuardPatchYaml(pluginPath, { takeoverDir, waitMs }) }
}
