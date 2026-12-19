import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BOT_OWN, BOOTSTRAP_FILE, BOOTSTRAP_ROUNDS, NAME_MAX, REMOVED_MARK, ROOT_MARKER, USER_FILE, botDir, botIdOf, bootstrapDone, botsDir, canRemoveBot, createBot, ensureBotsHome, getBot, listBots, moveIntoWork, noteBootstrapRound, pruneBootstrap, readCurrent, readIdentity, removeBot, seedBootstrapAgain, updateBot, writeCurrent } from '../../app/bots/index.mjs'
import { COLORS, USER_TEMPLATE } from '../../app/bots/templates.mjs'
import { pickColor } from '../../app/bots/colors.mjs'
import { t } from '../../app/copy/copy.mjs'
import { createRunner } from '../../app/task/run.mjs'
import { createHistory } from '../../app/task/history.mjs'
import { copyMaterials, prepareBot } from '../../app/workspace/index.mjs'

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
    // 名字太长：不悄悄截断，直接不建（说清最多几个字）
    assert.throws(() => createBot(root, { name: '汇报很长的名字超过十二个字了吧', color: COLORS.dian }, { now: () => (t += 1000), random: () => 0.1 }), (error) => error?.code === 'name-long')
    const hb = createBot(root, { name: '汇报很长的名字', color: COLORS.dian }, { now: () => (t += 1000), random: () => 0.1 })
    assert.equal(hb.name, '汇报很长的名字')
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

// 放行清单留在伙伴目录里（0.5.2）：以前它不在 BOT_OWN 里，下次起来就被挪进 files\（「资料」里），放行记录丢了，模型还看得见改得了
const GRANT_HOME = '[{"id":"g-1","act":"change","folder":"C:\\work"}]\n'
const ONCE_HOME = '[{"id":"o-1","act":"change","folder":"C:\\work"}]\n'

function grantHome() {
  const dir = join(scratch(), 'bot')
  mkdirSync(join(dir, 'files'), { recursive: true })
  return dir
}

test('放行清单在伙伴目录里：起多少次都在，「资料」里没有', () => {
  const dir = grantHome()
  try {
    writeFileSync(join(dir, 'grants.json'), GRANT_HOME)
    writeFileSync(join(dir, 'grants-once.json'), ONCE_HOME)
    moveIntoWork(dir)
    moveIntoWork(dir)
    assert.equal(readFileSync(join(dir, 'grants.json'), 'utf8'), GRANT_HOME)
    assert.equal(readFileSync(join(dir, 'grants-once.json'), 'utf8'), ONCE_HOME)
    assert.ok(!existsSync(join(dir, 'files', 'grants.json')), '没挪进「资料」')
    assert.ok(!existsSync(join(dir, 'files', 'grants-once.json')), '没挪进「资料」')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('0.5.1 挪进「资料」的放行清单：升上来后挪回伙伴目录，只找回一次', () => {
  const dir = grantHome()
  try {
    writeFileSync(join(dir, 'files', 'grants.json'), GRANT_HOME)
    moveIntoWork(dir)
    assert.equal(readFileSync(join(dir, 'grants.json'), 'utf8'), GRANT_HOME, '挪回来了')
    assert.ok(!existsSync(join(dir, 'files', 'grants.json')), '「资料」里那份没了')
    assert.ok(existsSync(join(dir, '.grants-restored')), '记下了：只找回一次')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('允许过一次的（grants-once.json）：0.5.1 挪进「资料」的也挪回来', () => {
  const dir = grantHome()
  try {
    writeFileSync(join(dir, 'files', 'grants-once.json'), ONCE_HOME)
    moveIntoWork(dir)
    assert.equal(readFileSync(join(dir, 'grants-once.json'), 'utf8'), ONCE_HOME)
    assert.ok(!existsSync(join(dir, 'files', 'grants-once.json')))
    assert.ok(existsSync(join(dir, '.grants-restored')))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('两边都有放行清单：伙伴目录里那份留着，「资料」里那份删掉', () => {
  const dir = grantHome()
  try {
    writeFileSync(join(dir, 'grants.json'), GRANT_HOME)
    writeFileSync(join(dir, 'files', 'grants.json'), '[{"id":"g-2"}]\n')
    moveIntoWork(dir)
    assert.equal(readFileSync(join(dir, 'grants.json'), 'utf8'), GRANT_HOME, '伙伴目录里那份没动')
    assert.ok(!existsSync(join(dir, 'files', 'grants.json')), '「资料」里那份删了')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('找回只做一次：记号在了以后，伙伴在「资料」里自己写的同名文件不挪回来', () => {
  const dir = grantHome()
  try {
    writeFileSync(join(dir, '.grants-restored'), '')
    writeFileSync(join(dir, 'files', 'grants.json'), '[{"id":"g-3"}]\n')
    moveIntoWork(dir)
    assert.ok(existsSync(join(dir, 'files', 'grants.json')), '还在「资料」里')
    assert.ok(!existsSync(join(dir, 'grants.json')), '没挪进伙伴目录')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// 带路（BOOTSTRAP.md）走没走完，由程序判，不靠模型自己写空（照 OpenClaw 的收尾判断）
const HOUR = 60 * 60 * 1000
// 把文件的时间改成多少小时以前
function back(file, hours) {
  const when = new Date(Date.now() - hours * HOUR)
  utimesSync(file, when, when)
}
// 伙伴目录里的带路文件和计数
const deskDir = (root) => botDir(root, 'desk')
const roundsFile = (root) => join(deskDir(root), BOOTSTRAP_ROUNDS)

test('带路走完没有：用户记了自己的事、伙伴记了东西、跑够三个回合、跑起来以后过了 24 小时，都算走完', () => {
  const now = 1_800_000_000_000
  const seeded = now - HOUR
  // 什么都没动：没走完
  assert.equal(bootstrapDone({ seededAt: seeded, now, userChangedAt: seeded, userIsTemplate: true, memoryChangedAt: seeded, rounds: 0 }), false)
  // 用户在 USER.md 里记了自己的事（改的时间在放带路之后）
  assert.equal(bootstrapDone({ seededAt: seeded, now, userChangedAt: seeded + 1, userIsTemplate: false, memoryChangedAt: seeded, rounds: 0 }), true)
  // USER.md 还是模板原样：不算（改过时间也不算）
  assert.equal(bootstrapDone({ seededAt: seeded, now, userChangedAt: seeded + 1, userIsTemplate: true, memoryChangedAt: seeded, rounds: 0 }), false)
  // 伙伴在 memory\ 里记了东西
  assert.equal(bootstrapDone({ seededAt: seeded, now, userChangedAt: seeded, userIsTemplate: true, memoryChangedAt: seeded + 1, rounds: 0 }), true)
  // 跑够三个回合
  assert.equal(bootstrapDone({ seededAt: seeded, now, userChangedAt: seeded, userIsTemplate: true, memoryChangedAt: seeded, rounds: 2 }), false)
  assert.equal(bootstrapDone({ seededAt: seeded, now, userChangedAt: seeded, userIsTemplate: true, memoryChangedAt: seeded, rounds: 3 }), true)
  // 24 小时从第一次跑那回合算起：一轮都没跑过，多久都不算走完
  assert.equal(bootstrapDone({ seededAt: now - 24 * HOUR, now, userChangedAt: now - 24 * HOUR, userIsTemplate: true, memoryChangedAt: now - 24 * HOUR, rounds: 0 }), false)
  assert.equal(bootstrapDone({ seededAt: now - 25 * HOUR, now, userChangedAt: now - 25 * HOUR, userIsTemplate: true, memoryChangedAt: now - 25 * HOUR, rounds: 0 }), false)
  // 跑过一轮、离第一次跑过了 25 小时：走完
  assert.equal(bootstrapDone({ seededAt: now - 26 * HOUR, now, userChangedAt: now - 26 * HOUR, userIsTemplate: true, memoryChangedAt: now - 26 * HOUR, rounds: 1, firstRoundAt: now - 25 * HOUR }), true)
  // 跑过一轮、才过去 10 小时：还没走完
  assert.equal(bootstrapDone({ seededAt: now - 11 * HOUR, now, userChangedAt: now - 11 * HOUR, userIsTemplate: true, memoryChangedAt: now - 11 * HOUR, rounds: 1, firstRoundAt: now - 10 * HOUR }), false)
})

test('带路走完了：用户在 USER.md 里记了自己的事 → 删掉 BOOTSTRAP.md；还是模板原样 → 不删', () => {
  const root = scratch()
  try {
    ensureBotsHome(root)
    const dir = deskDir(root)
    const file = join(dir, BOOTSTRAP_FILE)
    // USER.md 还是模板原样：不算走完
    writeFileSync(join(root, USER_FILE), USER_TEMPLATE)
    assert.equal(pruneBootstrap(dir, { root }), false)
    assert.ok(existsSync(file), '没走完的留着')
    // 用户把自己的事写进去了：走完
    writeFileSync(join(root, USER_FILE), '# 关于用户\n\n- 单位：综合办\n')
    assert.equal(pruneBootstrap(dir, { root }), true)
    assert.equal(existsSync(file), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('带路走完了：伙伴在 memory\ 里记了东西 → 删掉 BOOTSTRAP.md', () => {
  const root = scratch()
  try {
    ensureBotsHome(root)
    const dir = deskDir(root)
    const file = join(dir, BOOTSTRAP_FILE)
    writeFileSync(join(dir, 'memory', '2026-12-14.md'), '# 今天\n\n- 记了一笔\n')
    assert.equal(pruneBootstrap(dir, { root }), true)
    assert.equal(existsSync(file), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('带路走完了：跑够三个回合 → 删掉 BOOTSTRAP.md；两个回合不删', () => {
  const root = scratch()
  try {
    ensureBotsHome(root)
    const dir = deskDir(root)
    const file = join(dir, BOOTSTRAP_FILE)
    noteBootstrapRound(dir)
    noteBootstrapRound(dir)
    assert.equal(pruneBootstrap(dir, { root }), false, '两个回合：还没走完')
    assert.ok(existsSync(file))
    noteBootstrapRound(dir)
    assert.equal(pruneBootstrap(dir, { root }), true, '第三个回合：走完了')
    assert.equal(existsSync(file), false)
    assert.equal(existsSync(roundsFile(root)), false, '计数文件一起清')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('带路走完了：跑过一轮以后过了 24 小时 → 删掉 BOOTSTRAP.md；一轮都没跑过，多久都不删', () => {
  const root = scratch()
  try {
    ensureBotsHome(root)
    const dir = deskDir(root)
    const file = join(dir, BOOTSTRAP_FILE)
    // 别的东西都别让它走完：USER.md 还是模板、伙伴的记着的东西也老早的
    writeFileSync(join(root, USER_FILE), USER_TEMPLATE)
    back(join(root, USER_FILE), 100)
    back(join(dir, 'MEMORY.md'), 100)
    // 装好三天了才第一次打开，带路还没开始跑：不删
    back(file, 72)
    assert.equal(pruneBootstrap(dir, { root }), false, '一轮都没跑过：不删')
    assert.ok(existsSync(file))
    // 第一次跑是 25 小时前，只跑过一轮：走完了，删
    writeFileSync(roundsFile(root), `${JSON.stringify({ rounds: 1, firstAt: Date.now() - 25 * HOUR })}\n`)
    assert.equal(pruneBootstrap(dir, { root }), true)
    assert.equal(existsSync(file), false)
    assert.equal(existsSync(roundsFile(root)), false, '计数文件一起清')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('带路的计数是老写法（只有一个数）：读得出回合数；不知道第一次跑的时间，24 小时那条不算', () => {
  const root = scratch()
  try {
    ensureBotsHome(root)
    const dir = deskDir(root)
    const file = join(dir, BOOTSTRAP_FILE)
    writeFileSync(join(root, USER_FILE), USER_TEMPLATE)
    back(join(root, USER_FILE), 100)
    back(join(dir, 'MEMORY.md'), 100)
    back(file, 72)
    writeFileSync(roundsFile(root), '1\n')
    assert.equal(pruneBootstrap(dir, { root }), false, '老写法：没有第一次跑的时间')
    assert.ok(existsSync(file))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('带路走完了：伙伴照老办法把 BOOTSTRAP.md 写成空的 → 一样删掉', () => {
  const root = scratch()
  try {
    ensureBotsHome(root)
    const dir = deskDir(root)
    const file = join(dir, BOOTSTRAP_FILE)
    writeFileSync(file, '  \n')
    assert.equal(pruneBootstrap(dir, { root }), true)
    assert.equal(existsSync(file), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('「再认识一次」：放回 BOOTSTRAP.md 不马上删，跑完三个回合才删；计数从头数', () => {
  const root = scratch()
  try {
    ensureBotsHome(root)
    const dir = deskDir(root)
    const file = join(dir, BOOTSTRAP_FILE)
    rmSync(file)
    // 用户早就把自己的事写好了（改的时间在放回之前）：不算走完
    writeFileSync(join(root, USER_FILE), '# 关于用户\n\n- 单位：综合办\n')
    const before = Date.now()
    seedBootstrapAgain(root, 'desk')
    assert.ok(existsSync(file), '放回来了')
    assert.equal(pruneBootstrap(dir, { root, now: () => before + 1000 }), false, '刚放回：不马上删')
    assert.ok(existsSync(file))
    // 跑完三个回合才删
    noteBootstrapRound(dir)
    noteBootstrapRound(dir)
    assert.equal(pruneBootstrap(dir, { root, now: () => before + 2000 }), false)
    noteBootstrapRound(dir)
    assert.equal(pruneBootstrap(dir, { root, now: () => before + 3000 }), true)
    assert.equal(existsSync(file), false)
    assert.equal(existsSync(roundsFile(root)), false, '计数文件一起清')
    // 再来一次：计数从头数
    seedBootstrapAgain(root, 'desk')
    noteBootstrapRound(dir)
    assert.equal(pruneBootstrap(dir, { root, now: () => before + 4000 }), false, '从头数：跑了一个回合还没走完')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('起来的时候（ensureBotsHome）：带路走完了的删掉，没走完的留着', () => {
  const root = scratch()
  try {
    ensureBotsHome(root)
    const dir = deskDir(root)
    const file = join(dir, BOOTSTRAP_FILE)
    assert.ok(existsSync(file), '刚装好：留着')
    // 用户记了自己的事：下次起来就删掉
    writeFileSync(join(root, USER_FILE), '# 关于用户\n\n- 单位：综合办\n')
    ensureBotsHome(root)
    assert.equal(existsSync(file), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// 每一轮做完，程序自己看这个伙伴的带路走没走完（回合数记在伙伴目录里）
const delay = (ms) => new Promise((done) => setTimeout(done, ms))
async function waitFor(ok, tries = 400) {
  for (let i = 0; i < tries; i += 1) {
    if (ok()) return true
    await delay(5)
  }
  return false
}

test('伙伴做完一轮：带路的回合数加一；桌伴替它开的招呼那轮不算', async () => {
  const root = scratch()
  try {
    ensureBotsHome(root)
    const runs = []
    const runner = createRunner({
      root: () => root,
      model: () => ({ ok: true, apiKey: 'k', env: {}, patchTexts: [], model: { value: 'deepseek/x', effort: null }, vendor: 'v' }),
      history: createHistory({ tasksDir: join(root, 'tasks'), newsDir: join(root, 'news'), botsDir: botsDir(root) }),
      prepareTask: () => { throw new Error('bot 不该建任务文件夹') },
      prepareBot: (input) => prepareBot({ ...input, root }),
      clearWorkspace: () => {},
      copyMaterials,
      bots: { list: () => listBots(root), get: (id) => getBot(root, id), current: () => 'desk', setCurrent: () => {} },
      log: () => {},
      runTask: (options) => {
        let finish = null
        const run = { say: (event) => options.onEvent({ taskId: options.taskId, ...event }), finish: (status = 'done') => finish({ type: 'end', taskId: options.taskId, at: 9, status }) }
        runs.push(run)
        return { sessionId: 'dsh-1', cancel: () => run.finish('cancelled'), done: new Promise((done) => { finish = done }) }
      },
    })
    const rounds = () => JSON.parse(readFileSync(roundsFile(root), 'utf8')).rounds
    // 用户说了一句：这一轮做完，带路的回合数加一
    runner.act({ type: 'send', text: '写个通知' })
    assert.ok(await waitFor(() => runs.length === 1), '第一轮起了')
    runs[0].say({ type: 'reply', text: '好' })
    runs[0].finish()
    assert.ok(await waitFor(() => runner.view().phase === 'done'))
    assert.equal(rounds(), 1)
    // 桌伴替它开的招呼那一轮（再认识一次）：不算
    assert.equal(runner.meetAgain('desk'), true)
    assert.ok(await waitFor(() => runs.length === 2), '招呼那一轮起了')
    runs[1].say({ type: 'reply', text: '你好，我是桌伴' })
    runs[1].finish()
    assert.ok(await waitFor(() => runner.view().phase === 'done'))
    assert.equal(rounds(), 1, '招呼那轮不算')
    // 用户又说了一句：再加一
    runner.act({ type: 'send', text: '再短一点' })
    assert.ok(await waitFor(() => runs.length === 3), '第三轮起了')
    runs[2].say({ type: 'reply', text: '好' })
    runs[2].finish()
    assert.ok(await waitFor(() => runner.view().phase === 'done'))
    assert.equal(rounds(), 2)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// 名字的规矩（重名、空名、超长）：桌伴、新闻这两个默认伙伴的名字也算占着
test('新建伙伴：重名不建（桌伴、新闻、前后空格、全角、大小写），空名不建', () => {
  const root = scratch()
  try {
    ensureBotsHome(root)
    for (const name of ['新闻', ' 新闻 ', '桌伴', '　新闻　']) {
      assert.throws(() => createBot(root, { name }), (error) => error?.code === 'name-taken', `「${name}」跟已有的重了，不该建`)
    }
    // 自己建的也算：大小写、全角半角一样都算重名
    createBot(root, { name: 'ABC' })
    for (const name of ['abc', 'ＡＢＣ', 'ABC']) {
      assert.throws(() => createBot(root, { name }), (error) => error?.code === 'name-taken', `「${name}」跟已有的重了，不该建`)
    }
    assert.throws(() => createBot(root, { name: '   ' }), (error) => error?.code === 'name-empty')
    assert.deepEqual(listBots(root).map((one) => one.name), ['桌伴', '新闻', 'ABC'], '只有 ABC 建出来了')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('名字按字算：12 个表情存得下，13 个字不行（说清最多 12 个字）', () => {
  const root = scratch()
  try {
    ensureBotsHome(root)
    const twelve = '👋'.repeat(12)
    const bot = createBot(root, { name: twelve })
    assert.equal(bot.name, twelve, '12 个表情都存下了')
    assert.throws(() => createBot(root, { name: '👋'.repeat(13) }), (error) => error?.code === 'name-long')
    assert.match(t('top.newBotNameLong', { count: NAME_MAX }), /12/, '红字里说清最多几个字')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('改名：跟别的伙伴重名不改；改成自己原来的名字不算重名', () => {
  const root = scratch()
  try {
    ensureBotsHome(root)
    const bot = createBot(root, { name: '周报' })
    assert.throws(() => updateBot(root, bot.id, { name: '新闻' }), (error) => error?.code === 'name-taken')
    assert.equal(getBot(root, bot.id).name, '周报', '没改成')
    const same = updateBot(root, bot.id, { name: '周报' })
    assert.equal(same.name, '周报', '改成自己原来的名字不算重名')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('删伙伴：它的定时任务一起去掉，别的伙伴的留着', () => {
  const root = scratch()
  try {
    ensureBotsHome(root)
    const bot = createBot(root, { name: '周报' })
    const other = createBot(root, { name: '纪要' })
    const dir = join(root, 'routines')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'routines.json'), `${JSON.stringify({
      version: 1,
      routines: [
        { id: 'r1', botId: bot.id, name: '每周一交周报', when: '周一 08:00', enabled: true },
        { id: 'r2', botId: other.id, name: '每周五写纪要', when: '周五 18:00', enabled: true },
      ],
      lastRuns: {},
    })}\n`)
    assert.equal(removeBot(root, bot.id), true)
    const left = JSON.parse(readFileSync(join(dir, 'routines.json'), 'utf8')).routines
    assert.deepEqual(left.map((one) => one.id), ['r2'], '删掉的伙伴的例行没了，别的还在')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
