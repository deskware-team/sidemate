// bot 的本地服务接线（app/bots/host.mjs）：给 bot 那一轮挂上信箱、口令进打码名单；信箱起不来也要起例行
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBotHost } from '../../app/bots/host.mjs'
import { addFolder } from '../../app/bots/folders.mjs'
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

test('例行这一步被拒了：记一行 routine-perm-denied（哪条例行、哪个工具、哪个目标）', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-host-'))
  const logs = []
  try {
    ensureBotsHome(root)
    const host = createBotHost({
      root,
      list: () => listBots(root),
      deliver: async () => ({ text: '' }),
      log: (event, data) => logs.push({ event, data }),
      runRoutine: async () => ({ text: '别的都做完了', denied: [{ tool: 'write', target: 'C:\\ws\\a.txt', what: 'write C:\\ws\\a.txt' }] }),
    })
    const one = host.routines.add('desk', { name: '每日整理', task: '整理一下', at: '08:00', days: 'daily' })
    await host.routines.runNow(one.id)
    const hit = logs.find((one2) => one2.event === 'routine-perm-denied')
    assert.ok(hit, '记了一行')
    assert.equal(hit.data.routine, one.id)
    assert.equal(hit.data.tool, 'write')
    assert.equal(hit.data.target, 'C:\\ws\\a.txt')
    await host.stop()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('定时任务跑完：这一次文件夹里的新闻.md 改名成「定时任务名 日期.md」，第一行缺了标题就补上「# 主题名 日期 新闻」（12-11）', async () => {
  const { mkdirSync, readFileSync, readdirSync, writeFileSync } = await import('node:fs')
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
    const dir = join(botWorkDir(root, 'news'), 'scheduled', one.id, stamp)
    const slots = readdirSync(dir)
    assert.equal(slots.length, 1, '这一次一个文件夹')
    assert.match(slots[0], /^\d{6}$/, '文件夹名是开工的时分秒')
    const names = readdirSync(join(dir, slots[0]))
    assert.deepEqual(names, [`AI 行业 ${stamp}.md`], '新出的那一期：文件名带定时任务名和日期')
    const file = join(dir, slots[0], names[0])
    assert.equal(readFileSync(file, 'utf8').split('\n')[0], `# AI 行业 ${stamp} 新闻`)
    await host.stop()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('list_routines：带着「来了新文件就做」那条现在盯成什么样（伙伴问「怎么还没出摘要」时照这个说）', async () => {
  const { mkdirSync } = await import('node:fs')
  const root = mkdtempSync(join(tmpdir(), 'sidemate-host-'))
  const outside = mkdtempSync(join(tmpdir(), 'sidemate-fw-'))
  let host = null
  try {
    ensureBotsHome(root)
    const watched = join(outside, '录音稿')
    mkdirSync(watched)
    addFolder(botDir(root, 'desk'), watched, { root })
    host = createBotHost({ root, list: () => listBots(root), deliver: async () => ({ text: '' }), runRoutine: async () => ({ text: '' }) })
    const one = host.routines.add('desk', { task: '整理成纪要', folder: watched })
    await host.start()
    const out = await host.callRoutineTool('desk', 'list_routines', {})
    assert.match(out.text, new RegExp(`${one.id} · 盯着『录音稿』`), out.text)
    assert.match(out.text, /最近一期：还没做过/, out.text)
  } finally {
    await host?.stop?.()
    rmSync(root, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  }
})

test('盯文件夹「试一次」（12-16 x18 P1-1）：这一期写回被盯文件夹的回执算伙伴自己的，不会一分钟后把自己再触发一期', async () => {
  const { mkdirSync, writeFileSync } = await import('node:fs')
  const root = mkdtempSync(join(tmpdir(), 'sidemate-host-'))
  const outside = mkdtempSync(join(tmpdir(), 'sidemate-fw-'))
  let host = null
  try {
    ensureBotsHome(root)
    const watched = join(outside, '收件')
    mkdirSync(watched)
    addFolder(botDir(root, 'desk'), watched, { root })
    // 假的后台一期：照「始终允许」往被盯的文件夹里写一份回执，回报 wrote（跟真的一样）
    const receipt = join(watched, '甲-回执.txt')
    const runRoutine = async () => {
      writeFileSync(receipt, '已收到')
      await new Promise((done) => setTimeout(done, 300))
      return { text: '做好了', wrote: [receipt] }
    }
    host = createBotHost({ root, list: () => listBots(root), deliver: async () => ({ text: '' }), runRoutine })
    const one = host.routines.add('desk', { task: '给每份写回执', folder: watched })
    await host.start()
    assert.equal(host.watchState(one.id), 'watching')
    // 侧栏「试一次」走的是 routines.runNow（不经过盯文件夹的 fire）
    await host.routines.runNow(one.id)
    await new Promise((done) => setTimeout(done, 800))
    assert.equal(host.watchState(one.id), 'watching', '回执没被当成用户新放的（不在攒着等再跑一期）')
    // 用户真放一份新的：照常攒着
    writeFileSync(join(watched, '乙.docx'), 'x')
    await new Promise((done) => setTimeout(done, 800))
    assert.notEqual(host.watchState(one.id), 'watching', '用户新放的照常算')
  } finally {
    await host?.stop?.()
    rmSync(root, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  }
})

test('盯文件夹：起来以后在盯，状态问得到（开始盯时已有的不算新来的，照 chokidar ignoreInitial，不再记补做用的 watch.json）', async () => {
  const { mkdirSync, existsSync } = await import('node:fs')
  const root = mkdtempSync(join(tmpdir(), 'sidemate-host-'))
  // 要盯的文件夹得在数据根外头（里头的本来就看得见，不给）
  const outside = mkdtempSync(join(tmpdir(), 'sidemate-fw-'))
  let host = null
  try {
    ensureBotsHome(root)
    const watched = join(outside, '录音稿')
    mkdirSync(watched)
    const got = addFolder(botDir(root, 'desk'), watched, { root })
    assert.equal(got.ok, true, got.why || '')
    host = createBotHost({ root, list: () => listBots(root), deliver: async () => ({ text: '' }), runRoutine: async () => ({ text: '' }) })
    const one = host.routines.add('desk', { task: '整理成纪要', folder: watched })
    await host.start()
    assert.equal(host.watchState(one.id), 'watching')
    assert.equal(existsSync(join(root, 'routines', `${one.id}.watch.json`)), false, '不再为关着时补做记盯到什么时候')
  } finally {
    await host?.stop?.()
    rmSync(root, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  }
})
