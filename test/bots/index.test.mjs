import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BOT_OWN, REMOVED_MARK, ROOT_MARKER, USER_FILE, botDir, botIdOf, canRemoveBot, createBot, ensureBotsHome, getBot, listBots, readCurrent, readIdentity, removeBot, updateBot, writeCurrent } from '../../app/bots/index.mjs'
import { COLORS } from '../../app/bots/templates.mjs'
import { pickColor } from '../../app/bots/colors.mjs'

function scratch() {
  return mkdtempSync(join(tmpdir(), 'sidemate-bots-'))
}

test('第一次用：建根标记、共用的 USER.md、桌伴和新闻两个 bot', () => {
  const root = scratch()
  try {
    const bots = ensureBotsHome(root)
    assert.ok(existsSync(join(root, ROOT_MARKER)), '根标记')
    assert.ok(existsSync(join(root, USER_FILE)), '共用的 USER.md')
    assert.deepEqual(bots.map((bot) => bot.id), ['desk', 'news'])
    assert.equal(bots[0].name, '桌伴')
    assert.equal(bots[1].color, COLORS.song)
    for (const file of ['AGENTS.md', 'IDENTITY.md', 'MEMORY.md']) assert.ok(existsSync(join(root, 'bots', 'desk', file)), file)
    assert.ok(existsSync(join(root, 'bots', 'desk', 'memory')))
    // 共用的规矩在 bots\AGENTS.md：记东西、同事、例行、做完以后、要登录这几节，USER.md 的相对路径对得上
    const rules = readFileSync(join(root, 'bots', 'AGENTS.md'), 'utf8')
    for (const want of ['../../USER.md', 'MEMORY.md', 'send_to_bot', 'add_routine', '.sidemate/archive/', 'need_login']) assert.ok(rules.includes(want), want)
    // bot 自己的 AGENTS.md 只有「你是谁」，不重复共用的那几节
    const own = readFileSync(join(root, 'bots', 'desk', 'AGENTS.md'), 'utf8')
    assert.match(own, /你是「桌伴」/)
    assert.ok(!own.includes('send_to_bot'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('共用的规矩 bots\\AGENTS.md：每次起来对一遍，跟这一版不一样就重写（老 bot 也拿得到新加的规矩）；bot 自己的不动', () => {
  const root = scratch()
  try {
    ensureBotsHome(root)
    const rules = join(root, 'bots', 'AGENTS.md')
    const fresh = readFileSync(rules, 'utf8')
    writeFileSync(rules, '# 以前的共用规矩\n')
    const own = join(root, 'bots', 'desk', 'AGENTS.md')
    writeFileSync(own, `${readFileSync(own, 'utf8')}\n- 用户加的：落款写第三科\n`)
    ensureBotsHome(root)
    assert.equal(readFileSync(rules, 'utf8'), fresh)
    assert.match(readFileSync(own, 'utf8'), /落款写第三科/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('桌伴说明 bots\\sidemate-guide.md：每次起来对一遍，跟这一版不一样就重写；规矩里指着它（照 OpenClaw：问到桌伴本身的事先读说明）', () => {
  const root = scratch()
  try {
    ensureBotsHome(root)
    const guide = join(root, 'bots', 'sidemate-guide.md')
    const fresh = readFileSync(guide, 'utf8')
    assert.match(fresh, /^# 桌伴说明/)
    assert.equal(fresh, readFileSync(new URL('../../app/bots/sidemate-guide.md', import.meta.url), 'utf8'))
    writeFileSync(guide, '# 模型改过的\n')
    ensureBotsHome(root)
    assert.equal(readFileSync(guide, 'utf8'), fresh)
    // 规矩里写的是它的完整路径（12-10 r9：相对路径模型算不对、去搜整个 %LOCALAPPDATA%）
    assert.ok(readFileSync(join(root, 'bots', 'AGENTS.md'), 'utf8').includes('`' + guide + '`'), '规矩里写完整路径')
    assert.equal(existsSync(join(root, 'bots', 'desk', 'files', '..', '..', 'sidemate-guide.md')), true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('再调一次不盖掉改过的文件', () => {
  const root = scratch()
  try {
    ensureBotsHome(root)
    writeFileSync(join(root, USER_FILE), '# 关于用户\n\n- 单位：某某区综合办\n')
    writeFileSync(join(root, 'bots', 'desk', 'MEMORY.md'), '- 落款写综合办公室\n')
    ensureBotsHome(root)
    assert.match(readFileSync(join(root, USER_FILE), 'utf8'), /某某区综合办/)
    assert.match(readFileSync(join(root, 'bots', 'desk', 'MEMORY.md'), 'utf8'), /综合办公室/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('新建 bot：名字必填、颜色挑没人用的、排在默认的两个后面；改名改色只动 IDENTITY.md', () => {
  const root = scratch()
  try {
    ensureBotsHome(root)
    assert.throws(() => createBot(root, { name: '  ' }))
    let t = 1_800_000_000_000
    const gw = createBot(root, { name: '公文', about: '起草通知、请示、报告', files: { 'BOOTSTRAP.md': '# 第一次\n' } }, { now: () => (t += 1000), random: () => 0.5 })
    assert.ok(gw.id.startsWith('b'))
    assert.notEqual(gw.color, COLORS.mo)
    assert.notEqual(gw.color, COLORS.song)
    assert.ok(!existsSync(join(gw.dir, 'BOOTSTRAP.md')), '现成伙伴 12-10 去掉了：新建的不再多带文件')
    const hb = createBot(root, { name: '汇报很长的名字超过十二个字了吧', color: COLORS.dian }, { now: () => (t += 1000), random: () => 0.1 })
    assert.equal(hb.name.length, 12)
    assert.deepEqual(listBots(root).map((bot) => bot.id), ['desk', 'news', gw.id, hb.id])
    const before = readFileSync(join(gw.dir, 'AGENTS.md'), 'utf8')
    const renamed = updateBot(root, gw.id, { name: '公文写作', color: COLORS.jiang })
    assert.equal(renamed.name, '公文写作')
    assert.equal(renamed.color, COLORS.jiang)
    // 改过名、颜色也还排在原来的位置（12-11 r10：原来改完跑到最后）
    assert.deepEqual(listBots(root).map((bot) => bot.id), ['desk', 'news', gw.id, hb.id])
    // 规矩只换标题和「你是谁」里的名字（不然两份文件说它叫两个名字），后面那几节一个字不动
    const after = readFileSync(join(gw.dir, 'AGENTS.md'), 'utf8')
    assert.equal(after, before.replace('# 公文 的规矩', '# 公文写作 的规矩').replace('你是「公文」', '你是「公文写作」'))
    assert.equal(updateBot(root, 'nobody', { name: 'x' }), null)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('现成伙伴 12-10 去掉了：createBot 不认 preset（只给 preset 建不了）；以前照现成建好的照常列、照常读', () => {
  const root = scratch()
  try {
    ensureBotsHome(root)
    assert.throws(() => createBot(root, { preset: 'gongwen' }), '只给 preset、没名字：建不了')
    const plain = createBot(root, { name: '周报', preset: 'gongwen' })
    assert.equal(plain.name, '周报', '带着 preset 也只看名字')
    assert.ok(!existsSync(join(plain.dir, 'BOOTSTRAP.md')))
    // 以前照现成的「公文」建好的：文件夹里带着自己的规矩和 BOOTSTRAP.md，就是普通伙伴
    const old = join(root, 'bots', 'bold1')
    mkdirSync(join(old, 'files'), { recursive: true })
    writeFileSync(join(old, 'IDENTITY.md'), `# 身份\n\n- 名字：公文\n- 颜色：${COLORS.jiang}\n- 管什么：写公文\n`)
    writeFileSync(join(old, 'AGENTS.md'), '# 公文 的规矩\n')
    writeFileSync(join(old, 'BOOTSTRAP.md'), '# 第一次见面\n')
    const got = getBot(root, 'bold1')
    assert.deepEqual([got.name, got.color, got.about], ['公文', COLORS.jiang, '写公文'])
    ensureBotsHome(root)
    assert.ok(existsSync(join(old, 'BOOTSTRAP.md')), '起来时不动它的 BOOTSTRAP.md')
    assert.ok(BOT_OWN.includes('BOOTSTRAP.md'), 'BOOTSTRAP.md 还算它自己的，不当成品挪走')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('IDENTITY.md 被改坏了也读得出来：颜色不对用默认、名字没了用文件夹名', () => {
  const root = scratch()
  try {
    ensureBotsHome(root)
    writeFileSync(join(root, 'bots', 'news', 'IDENTITY.md'), '随便写的\n- 颜色: red\n')
    const news = getBot(root, 'news')
    assert.equal(news.name, 'news')
    assert.match(news.color, /^#[0-9a-fA-F]{6}$/)
    assert.deepEqual(readIdentity(join(root, 'bots', 'nobody')), { name: '', color: COLORS.dai, about: '' })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('botId 只认 bots 下正好一层、格式对的；拼路径不让跑出去', () => {
  const root = scratch()
  try {
    assert.equal(botIdOf(root, join(root, 'bots', 'desk')), 'desk')
    assert.equal(botIdOf(root, join(root, 'bots', 'desk', 'memory')), '')
    assert.equal(botIdOf(root, join(root, 'tasks', '20261207010101')), '')
    assert.equal(botIdOf(root, join(root, 'bots', 'Desk')), '')
    assert.throws(() => botDir(root, '../tasks'))
    assert.ok(BOT_OWN.includes('MEMORY.md') && BOT_OWN.includes('memory'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('IDENTITY.md 某一栏空着：读成空，不把下一行吞进来', () => {
  const root = scratch()
  try {
    ensureBotsHome(root)
    createBot(root, { name: '甲' })
    const id = listBots(root).find((bot) => bot.name === '甲').id
    writeFileSync(join(botDir(root, id), 'IDENTITY.md'), '# 身份\n\n- 名字：\n- 颜色：#3F7F6A\n- 管什么：\n- 口头禅：好的\n')
    const got = readIdentity(botDir(root, id), id)
    assert.equal(got.name, id, '名字空着就用文件夹名，不是下一行')
    assert.equal(got.about, '', '管什么空着就是空')
    assert.equal(got.color, '#3F7F6A')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('改名字、颜色：原地换那几行，用户自己加的行留着；AGENTS.md 的标题和「你是谁」跟着改名，别的节不动', () => {
  const root = scratch()
  try {
    ensureBotsHome(root)
    const bot = createBot(root, { name: '乙' })
    const dir = botDir(root, bot.id)
    const identity = join(dir, 'IDENTITY.md')
    writeFileSync(identity, `${readFileSync(identity, 'utf8').trimEnd()}\n- 口头禅：收到\n`)
    const agentsFile = join(dir, 'AGENTS.md')
    writeFileSync(agentsFile, `${readFileSync(agentsFile, 'utf8')}\n## 我加的\n\n- 跟「乙」有关的这句别动\n`)
    updateBot(root, bot.id, { name: '丙', color: COLORS.song })
    const text = readFileSync(identity, 'utf8')
    assert.match(text, /- 名字：丙/)
    assert.match(text, /- 口头禅：收到/, '用户加的行还在')
    assert.equal(getBot(root, bot.id).color, COLORS.song)
    const agents = readFileSync(agentsFile, 'utf8')
    assert.match(agents.split('\n')[0], /丙/)
    assert.doesNotMatch(agents.split('## 我加的')[0], /「乙」/, '「你是谁」里的旧名字换掉了')
    assert.match(agents, /跟「乙」有关的这句别动/, '别的节不动')
    // 只改颜色：AGENTS.md 不碰
    const before = readFileSync(agentsFile, 'utf8')
    updateBot(root, bot.id, { color: COLORS.dai })
    assert.equal(readFileSync(agentsFile, 'utf8'), before)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('颜色（12-09 u4 P1-5）：16 种互不相同；新建挑用得最少的，不再全落到一种灰蓝；墨留给桌伴', () => {
  const all = Object.values(COLORS)
  assert.equal(all.length, 16)
  assert.equal(new Set(all.map((one) => one.toUpperCase())).size, 16)
  for (const one of all) assert.match(one, /^#[0-9A-F]{6}$/)
  // 老的 9 个色值没动（老 bot 的 IDENTITY.md 里存着）
  assert.deepEqual([COLORS.mo, COLORS.zhu, COLORS.song, COLORS.jiang, COLORS.dian, COLORS.qing, COLORS.zi, COLORS.zhe, COLORS.dai], ['#1F1D1A', '#B4432D', '#3F7F6A', '#8E2F3A', '#2F4F86', '#2E7C86', '#6B4C8C', '#A0672E', '#4A5A6A'])
  assert.equal(pickColor([]), COLORS.zhu)
  assert.notEqual(pickColor([COLORS.zhu]), COLORS.zhu)
  // 除了墨每种都用过一次：再挑还是挑得开（用过一次的里头照顺序），不是一直落到同一个
  const once = all.filter((one) => one !== COLORS.mo)
  assert.equal(pickColor(once), COLORS.zhu)
  assert.equal(pickColor([...once, COLORS.zhu]), COLORS.song)
  assert.equal(pickColor(['#b4432d']), pickColor([COLORS.zhu]), '大小写不论')
  const root = scratch()
  try {
    ensureBotsHome(root)
    const picked = []
    for (let i = 0; i < 20; i += 1) picked.push(createBot(root, { name: `伙伴${i}` }).color)
    assert.ok(!picked.includes(COLORS.mo), '墨不自动挑')
    const counts = new Map()
    for (const one of listBots(root).map((bot) => bot.color.toUpperCase())) counts.set(one, (counts.get(one) || 0) + 1)
    const most = Math.max(...[...counts.entries()].filter(([one]) => one !== COLORS.mo).map(([, n]) => n))
    assert.ok(most <= 2, `22 个伙伴摊在 15 种颜色上，一种最多 2 个（${most}）`)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('删伙伴（12-09 u4 P1-4）：桌伴不能删；删了列表里没它、现在看着的回桌伴；文件夹和做过的文件都还在；删了的新闻不会被建回来', () => {
  const root = scratch()
  try {
    ensureBotsHome(root)
    assert.equal(canRemoveBot('desk'), false)
    assert.equal(canRemoveBot('news'), true)
    assert.equal(removeBot(root, 'desk'), false)
    const bot = createBot(root, { name: '周报' })
    writeFileSync(join(bot.dir, 'files', '周报.docx'), 'w')
    const current = join(root, 'data', 'bots.json')
    writeCurrent(current, bot.id)
    assert.equal(readCurrent(root, current), bot.id)
    assert.equal(removeBot(root, bot.id), true)
    assert.equal(removeBot(root, bot.id), false, '删过了')
    assert.ok(existsSync(join(bot.dir, REMOVED_MARK)))
    assert.ok(existsSync(join(bot.dir, 'files', '周报.docx')), '做过的文件留着')
    assert.ok(existsSync(join(bot.dir, 'MEMORY.md')))
    assert.deepEqual(listBots(root).map((one) => one.id), ['desk', 'news'])
    assert.equal(getBot(root, bot.id), null)
    assert.equal(readCurrent(root, current), 'desk', '看着的是删掉的那个：回桌伴')
    assert.equal(removeBot(root, 'news'), true)
    ensureBotsHome(root)
    assert.deepEqual(listBots(root).map((one) => one.id), ['desk'], '默认的新闻删了，下次起来不重建')
    assert.equal(removeBot(root, 'nobody'), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
