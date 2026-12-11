// bot 的本地服务接线（app/bots/host.mjs）：给 bot 那一轮挂上信箱、口令进打码名单；信箱起不来也要起例行
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBotHost } from '../../app/bots/host.mjs'
import { botDir, botWorkDir, ensureBotsHome, listBots } from '../../app/bots/index.mjs'

function world() {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-host-'))
  ensureBotsHome(root)
  const host = createBotHost({ root, list: () => listBots(root), deliver: async () => ({ text: '' }), runRoutine: async () => ({ text: '' }) })
  return { root, host }
}

test('bot 那一轮：挂上信箱；信箱的口令进 mcpSecrets（日志按它打码），原来的钥匙还在', async () => {
  const { root, host } = world()
  try {
    await host.start()
    let got = null
    const run = host.wrapRunTask((options) => { got = options; return { done: Promise.resolve({}) } })
    // bot 现在在它的 files\ 里干（app/bots/index.mjs 的 botWorkDir）：认得出是哪个 bot，照样挂上
    run({ workspace: botWorkDir(root, 'desk'), mcpSecrets: ['sk-old'] })
    const mail = got.mcpServers.find((one) => one.headers?.some((h) => /authorization/i.test(h.name)))
    assert.ok(mail, '挂上了信箱')
    const token = mail.headers.find((h) => /authorization/i.test(h.name)).value.replace(/^Bearer\s+/, '')
    assert.ok(token.length >= 32)
    assert.ok(got.mcpSecrets.includes(token), '口令要打码')
    assert.ok(got.mcpSecrets.includes('sk-old'), '原来的钥匙还在')
    // 老样子（工作区是 bot 文件夹本身）也认
    let oldStyle = null
    host.wrapRunTask((options) => { oldStyle = options; return {} })({ workspace: botDir(root, 'desk') })
    assert.ok(oldStyle.mcpServers?.length > 0)
    // 不是 bot 的文件夹（任务文件夹、bot 的 files 再往下一层）：原样交出去
    for (const workspace of [join(root, 'tasks', 'x'), join(botWorkDir(root, 'desk'), 'received')]) {
      let plain = null
      host.wrapRunTask((options) => { plain = options; return {} })({ workspace })
      assert.equal(plain.mcpServers, undefined, workspace)
    }
  } finally {
    await host.stop()
    rmSync(root, { recursive: true, force: true })
  }
})

test('信箱起不来：例行照常起', async () => {
  const { root, host } = world()
  let started = false
  const realStart = host.routines.start
  host.routines.start = (...args) => { started = true; return realStart(...args) }
  host.mailbox.listen = () => Promise.reject(new Error('EADDRINUSE'))
  try {
    await assert.rejects(host.start(), /EADDRINUSE/)
    assert.equal(started, true)
  } finally {
    await host.stop()
    rmSync(root, { recursive: true, force: true })
  }
})

test('定时任务跑完：这一次文件夹里的新闻.md 第一行缺了标题就补上「# 主题名 日期 新闻」（12-11）', async () => {
  const { mkdirSync, readFileSync, writeFileSync } = await import('node:fs')
  const root = mkdtempSync(join(tmpdir(), 'sidemate-host-'))
  try {
    ensureBotsHome(root)
    const host = createBotHost({
      root,
      list: () => listBots(root),
      deliver: async () => ({ text: '' }),
      runRoutine: async (routine, { outputDir }) => {
        const dir = join(botWorkDir(root, routine.botId), outputDir)
        mkdirSync(dir, { recursive: true })
        writeFileSync(join(dir, '新闻.md'), '今天动静不大。\n\n## 今天\n\n**一条**\n', 'utf8')
        return { text: '出好了' }
      },
    })
    const one = host.routines.add('news', { name: 'AI 行业', task: '整理一期 AI 行业新闻', at: '08:00', days: 'daily' })
    await host.routines.runNow(one.id)
    const day = new Date()
    const stamp = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`
    const file = join(botWorkDir(root, 'news'), 'scheduled', one.id, stamp, '新闻.md')
    assert.equal(readFileSync(file, 'utf8').split('\n')[0], `# AI 行业 ${stamp} 新闻`)
    await host.stop()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
