// 给伙伴一个文件夹（0.5.1）：桌伴写在伙伴文件夹根上的 FOLDERS.md，dsh 每轮读进去给模型（app/dsh/bots.patch.yml 的候选名单）。
// 真起 dsh、假模型服务：搭一个 bots\desk\ 的样子，第一轮请求里看得到文件夹路径和规矩；
// 收回（删了 FOLDERS.md）以后下一轮，dsh 自己在用户那句后面补「Instructions removed … no longer apply」。

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { runTaskWithGlobal as runTask } from './global.mjs'
import { addFolder, removeFolder } from '../../app/bots/folders.mjs'
import { ensureBotsHome } from '../../app/bots/index.mjs'
import { startFake } from './fake-messages.mjs'

const KEY = 'sidemate-test-key'

// 模型这一轮收到的工具结果（照 ./rules.test.mjs）
function toolResultText(body) {
  const parts = []
  for (const message of body?.messages || []) {
    for (const block of Array.isArray(message?.content) ? message.content : []) {
      if (block?.type !== 'tool_result') continue
      if (typeof block.content === 'string') parts.push(block.content)
      else for (const piece of Array.isArray(block.content) ? block.content : []) if (typeof piece?.text === 'string') parts.push(piece.text)
    }
  }
  return parts.join('\n')
}
const roots = []
const scratch = (prefix) => { const dir = mkdtempSync(join(tmpdir(), prefix)); roots.push(dir); return dir }
after(() => { for (const dir of roots) rmSync(dir, { recursive: true, force: true }) })

// Word、PPT 这类要靠随包 Python 在沙箱的子进程里读：沙箱子进程读得到工作区外面那个文件夹（dsh 只拦写），
// 往里写照样被拦（要改先问用户）。用 pwsh 工具跑 Get-Content 读、Set-Content 写
test('沙箱里跑的命令读得到给的文件夹里的文件，写进去被拦', { timeout: 120_000, skip: process.platform !== 'win32' }, async () => {
  const root = scratch('sidemate-root-')
  mkdirSync(join(root, '.sidemate-root'))
  const bot = join(root, 'bots', 'desk')
  const workspace = join(bot, 'files')
  mkdirSync(workspace, { recursive: true })
  const ref = scratch('sidemate-ref-')
  writeFileSync(join(ref, '去年元旦通知.txt'), '关于 2026 年元旦放假的通知 PROBE-7319', 'utf8')
  addFolder(bot, ref, { root })
  const readOut = []
  const fake = await startFake({
    expectKey: KEY,
    respond: (body, nth) => {
      if (nth === 1) return { kind: 'tool', name: 'pwsh', input: { description: '读参考文件夹里的通知', command: `Get-Content -Encoding UTF8 -LiteralPath '${join(ref, '去年元旦通知.txt')}'` } }
      if (nth === 2) {
        readOut.push(toolResultText(body))
        return { kind: 'tool', name: 'pwsh', input: { description: '往参考文件夹里写', command: `Set-Content -LiteralPath '${join(ref, '改.txt')}' -Value x` } }
      }
      readOut.push(toolResultText(body))
      return { kind: 'text', text: '好' }
    },
  })
  try {
    const events = []
    const run = runTask({ taskId: 'fold-read', apiKey: KEY, prompt: '照去年的写', baseUrl: fake.url, workspace, lowRoot: scratch('sidemate-low-'), onEvent: (event) => events.push(event) })
    const end = await run.done
    assert.equal(end.status, 'done', JSON.stringify(events.slice(-3)))
    assert.ok(readOut[0]?.includes('PROBE-7319'), `沙箱里的命令读不到给的文件夹：${String(readOut[0]).slice(0, 600)}`)
    assert.equal(existsSync(join(ref, '改.txt')), false, '往给的文件夹里写没被拦')
  } finally {
    await fake.close()
  }
})

// 第一次见面的带路（0.5.1）：新装好的桌伴文件夹里的 BOOTSTRAP.md 进了发给模型的请求
test('BOOTSTRAP.md 进了发给模型的请求', { timeout: 120_000 }, async () => {
  const fake = await startFake({ expectKey: KEY, respond: () => ({ kind: 'text', text: '好' }) })
  try {
    const root = scratch('sidemate-root-')
    ensureBotsHome(root)
    const run = runTask({ taskId: 'boot-1', apiKey: KEY, prompt: '你好', baseUrl: fake.url, workspace: join(root, 'bots', 'desk', 'files'), lowRoot: scratch('sidemate-low-'), onEvent: () => {} })
    assert.equal((await run.done).status, 'done')
    const body = JSON.stringify(fake.calls.at(-1))
    assert.ok(body.includes('需要我帮你做什么呢？'), 'BOOTSTRAP.md 没进请求')
  } finally {
    await fake.close()
  }
})

test('FOLDERS.md 进了发给模型的请求；收回以后下一轮 dsh 告诉模型那份作废了', { timeout: 120_000 }, async () => {
  const fake = await startFake({ expectKey: KEY, respond: () => ({ kind: 'text', text: '好' }) })
  try {
    const root = scratch('sidemate-root-')
    mkdirSync(join(root, '.sidemate-root'))
    const bot = join(root, 'bots', 'desk')
    const workspace = join(bot, 'files')
    mkdirSync(workspace, { recursive: true })
    writeFileSync(join(bot, 'AGENTS.md'), '# 桌伴\n')
    const ref = scratch('sidemate-ref-')
    assert.equal(addFolder(bot, ref, { root }).ok, true)
    const lowRoot = scratch('sidemate-low-')
    const first = runTask({ taskId: 'fold-1', apiKey: KEY, prompt: '看看', baseUrl: fake.url, workspace, lowRoot, onEvent: () => {} })
    assert.equal((await first.done).status, 'done')
    const body1 = JSON.stringify(fake.calls.at(-1))
    assert.ok(body1.includes(JSON.stringify(ref).slice(1, -1)), '第一轮请求里没有文件夹路径')
    assert.ok(body1.includes('ask_folder'), 'FOLDERS.md 的规矩没进请求')
    removeFolder(bot, ref)
    const second = runTask({ taskId: 'fold-2', apiKey: KEY, prompt: '再看看', sessionId: first.sessionId, baseUrl: fake.url, workspace, lowRoot, onEvent: () => {} })
    assert.equal((await second.done).status, 'done')
    // 收回（FOLDERS.md 删了）：dsh 在这一轮用户那句后面补一句「Instructions removed: …FOLDERS.md … no longer apply」，模型知道以前那份作废了
    const last = fake.calls.at(-1).messages.at(-1)
    const said = JSON.stringify(last.content)
    assert.match(said, /Instructions removed: [^"]*FOLDERS\.md/, `收回以后 dsh 没说那份作废了：${said.slice(0, 400)}`)
    assert.match(said, /no longer apply/)
  } finally {
    await fake.close()
  }
})
