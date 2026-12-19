// 0.5 的 bot：一个 bot 一个文件夹（%LOCALAPPDATA%\sidemate\bots\<botId>\），分两块：
//   根上是它自己的（照开源项目 OpenClaw：AGENTS.md 规矩、IDENTITY.md 名字颜色、MEMORY.md 长期记忆、memory\ 每天的记录，
//   加 routines\ 定时任务自己记的、.sidemate\ 对话记录）——锁给 bot 的，界面里不露，模型只能改记忆那几样；
//   files\（WORK_DIR，界面上叫「资料」）是它干活的地方：做出来的成品、拖进来的材料（received\）、定时任务每期的产出都在这里，
//   dsh 会话的工作目录就是它。所有 bot 共用的 USER.md 在 bots\ 上一层，
// 旁边一个空目录 .sidemate-root\：dsh 靠它认出「项目根」，从根一路读到 files\（app/dsh/bots.patch.yml），
// 一路上 bot 自己的那几份都读得到。
//
// 0.5 从空白开始：0.4 的 tasks\、news\ 不读、不搬、不改（装回 0.4 照常用）。
// 只给主进程用（引 node:），页面要 bot 列表走 IPC。

import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync } from 'node:fs'
import { basename, isAbsolute, join, relative, resolve } from 'node:path'
import { BOOTSTRAP_TEMPLATE, COLORS, DEFAULT_BOTS, IDENTITY_LABELS, MEMORY_TEMPLATE, USER_TEMPLATE, agentsText, identityLine, identityText, patchIdentity, renameInAgents, rulesText } from './templates.mjs'
import { pickColor } from './colors.mjs'
import { NAME_MAX, flatName, nameChars, nameIssue } from './name.mjs'
import { t } from '../copy/copy.mjs'
import { readRoutines, renameWithRetry, writeRoutines } from '../routines/store.mjs'

export const ROOT_MARKER = '.sidemate-root'
// 删掉的 bot（12-09 u4 P1-4）：文件夹整个留着，根上放这个记号，列表、同事名单、例行都当它没有。
// 不真删：它做过的文件、对话记录都还在磁盘上（删前确认里说清楚了）；默认的新闻删了也不会在下次起来时被重建
export const REMOVED_MARK = '.removed'
export const USER_FILE = 'USER.md'
// 第一次见面的带路（照 OpenClaw）：只有新装好时的桌伴有，走完伙伴写空、这里删掉
export const BOOTSTRAP_FILE = 'BOOTSTRAP.md'
// 带路跑了几个回合：记在伙伴目录里（点开头，moveIntoWork 会跳过，不挪进「资料」）
export const BOOTSTRAP_ROUNDS = '.bootstrap-rounds'
// 走完带路的几样（照 OpenClaw 的收尾判断，不靠模型自己写空）：跑够这么多回合、或者跑起来以后过了这么久
const BOOTSTRAP_ROUNDS_MAX = 3
const BOOTSTRAP_MAX_MS = 24 * 60 * 60 * 1000
export const BOTS_DIR = 'bots'
// bots\ 这一层的共用规矩：叫 AGENTS.md 是为了 dsh 照常读（app/dsh/bots.patch.yml 的候选名单）
export const RULES_FILE = 'AGENTS.md'
// bots\ 这一层还放一份「桌伴说明」（照 OpenClaw：程序自带说明，规矩里只写「问到桌伴本身的事先读它」，不整份塞进每轮提示）。
// 源文件 app/bots/sidemate-guide.md，跟着版本走，每次起来对一遍。名字不在 dsh 读规矩的候选名单里，不会自己读进去
export const GUIDE_FILE = 'sidemate-guide.md'
const GUIDE_SOURCE = new URL('./sidemate-guide.md', import.meta.url)
// botId：小写字母、数字、连字符，字母或数字开头，最长 32
export const BOT_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/
// bot 文件夹根上属于 bot 自己的东西：不算成品，收下时也不清（app/workspace、app/task/outputs）
// 放行清单（GRANTS_FILE / ONCE_FILE）也是伙伴自己的：写在伙伴目录里，模型写不到，不能自己给自己放行。
// 名字照 app/task/grants.mjs 里的 GRANTS_FILE / ONCE_FILE（直接写字符串，免得循环引用）
export const BOT_OWN = Object.freeze(['AGENTS.md', 'IDENTITY.md', 'MEMORY.md', 'BOOTSTRAP.md', 'FOLDERS.md', 'memory', 'routines', 'grants.json', 'grants-once.json'])
// 放行清单被挪进 files\ 之后的找回标记（点开头，moveIntoWork 本来就跳过）
const RESTORE_MARK = '.grants-restored'
// 它干活的地方：bot 文件夹里的 files\（任务窗右边抽屉那一页叫「资料」）。
// 程序建的路径一律用英文名，少出编码、命令行、第三方工具认不了中文路径的岔子；改了老 bot 的成品就找不到，别改
export const WORK_DIR = 'files'
// 定时任务每一期的产出：files\scheduled\<定时任务 id>\<日期>\<时分秒>\
export const ROUTINE_OUT = 'scheduled'
// 0.5 定稿前用过一小段时间的中文名（资料\、资料\定时任务\）：只用来找到它们、改成上面的英文名
const LEGACY_WORK = t('botFolder.legacyWork')
const LEGACY_ROUTINES = t('botFolder.legacyRoutines')
// 名字、管什么的长度上限（界面和 IDENTITY.md 都照这个；名字的规矩在 ./name.mjs）
export { NAME_MAX }
export const ABOUT_MAX = 120

export function botsDir(root) {
  return join(String(root ?? ''), BOTS_DIR)
}

export function botDir(root, id) {
  if (!BOT_ID_RE.test(String(id ?? ''))) throw new TypeError('bad bot id')
  return join(botsDir(root), String(id))
}

// 它干活的地方（dsh 的工作目录、成品、拖进来的材料）
export function botWorkDir(root, id) {
  return join(botDir(root, id), WORK_DIR)
}

// 这个目录是不是某个 bot 的文件夹（bots\ 下正好一层）
export function botIdOf(root, dir) {
  const rel = relative(resolve(botsDir(root)), resolve(String(dir ?? '')))
  if (!rel || isAbsolute(rel) || rel.startsWith('..') || /[\\/]/.test(rel)) return ''
  return BOT_ID_RE.test(rel) ? rel : ''
}

// 这个工作目录是哪个 bot 的：bot 文件夹本身（老样子）、或者它干活的 files\ 都认；都不是回空串
export function botIdOfWork(root, dir) {
  const target = resolve(String(dir ?? ''))
  return botIdOf(root, target) || (basename(target) === WORK_DIR ? botIdOf(root, resolve(target, '..')) : '')
}

// 先写临时文件再改名：写到一半断电不留半个文件
function writeAtomic(path, text) {
  const tmp = `${path}.tmp`
  writeFileSync(tmp, text, 'utf8')
  renameSync(tmp, path)
}

function writeIfMissing(path, text) {
  if (existsSync(path)) return false
  writeAtomic(path, text)
  return true
}

// 建一个 bot 的文件夹和那几份文件；已经有的文件不动（用户、bot 改过的不能被盖掉）。
// bootstrap：这个伙伴是新建出来的（文件夹里还没有名片）才放一份 BOOTSTRAP.md（第一次见面照它带路，0.5.1 照 OpenClaw）；
// 0.5.0 起就在用的老伙伴不放，免得老用户又被带一遍
function seedBot(root, { id, name, color, about, role, bootstrap = false }) {
  const dir = botDir(root, id)
  const fresh = !existsSync(join(dir, 'IDENTITY.md'))
  mkdirSync(join(dir, 'memory'), { recursive: true })
  mkdirSync(join(dir, WORK_DIR), { recursive: true })
  writeIfMissing(join(dir, 'IDENTITY.md'), identityText({ name, color, about }))
  writeIfMissing(join(dir, 'AGENTS.md'), agentsText({ name, role }))
  writeIfMissing(join(dir, 'MEMORY.md'), MEMORY_TEMPLATE)
  if (fresh && bootstrap) writeIfMissing(join(dir, BOOTSTRAP_FILE), BOOTSTRAP_TEMPLATE)
  return dir
}

// 带路（BOOTSTRAP.md）走完了没有（纯函数，好单独验）：
// 用户在 USER.md 里记了自己的事、伙伴在 MEMORY.md 或 memory\ 里记了东西、跑够了三个回合，都算走完；
// 跑了至少一轮以后又过了 24 小时（从第一次跑那回合算起）也算走完。
// 24 小时不从放文件的时候算：装好两天后才第一次打开，那会儿带路才刚开始，不算走完
export function bootstrapDone({ seededAt = 0, now = 0, userChangedAt = 0, userIsTemplate = false, memoryChangedAt = 0, rounds = 0, firstRoundAt = 0 } = {}) {
  if (userChangedAt > seededAt && !userIsTemplate) return true
  if (memoryChangedAt > seededAt) return true
  if (Number(rounds || 0) >= BOOTSTRAP_ROUNDS_MAX) return true
  if (Number(rounds || 0) >= 1 && Number(firstRoundAt || 0) > 0 && now - Number(firstRoundAt) > BOOTSTRAP_MAX_MS) return true
  return false
}

// 文件最后一次改的时间；读不到算 0
function mtimeOf(path) {
  try { return statSync(path).mtimeMs } catch { return 0 }
}

// 伙伴自己的记忆：MEMORY.md 和 memory\ 里的文件，最近一次改的时间
function memoryChangedAt(dir) {
  let newest = mtimeOf(join(dir, 'MEMORY.md'))
  let names = []
  try { names = readdirSync(join(dir, 'memory'), { withFileTypes: true }) } catch { return newest }
  for (const one of names) {
    if (!one.isFile()) continue
    const at = mtimeOf(join(dir, 'memory', one.name))
    if (at > newest) newest = at
  }
  return newest
}

// 共用的 USER.md 还是模板原样吗（还是原样，说明用户还没写自己的事）
function userFileIsTemplate(root) {
  let text = ''
  try { text = readFileSync(join(root, USER_FILE), 'utf8') } catch { return true }
  return text.trim() === String(USER_TEMPLATE).trim()
}

// 带路跑了几个回合、第一次跑是什么时候（老写法只记了数，firstAt 就不知道了）
function readBootstrapRounds(dir) {
  const none = { rounds: 0, firstAt: 0 }
  let text = ''
  try { text = readFileSync(join(dir, BOOTSTRAP_ROUNDS), 'utf8') } catch { return none }
  const raw = String(text).trim()
  if (!raw) return none
  if (raw.startsWith('{')) {
    let data = null
    try { data = JSON.parse(raw) } catch { return none }
    const rounds = Number(data?.rounds ?? 0)
    const firstAt = Number(data?.firstAt ?? 0)
    return {
      rounds: Number.isFinite(rounds) && rounds > 0 ? rounds : 0,
      firstAt: Number.isFinite(firstAt) && firstAt > 0 ? firstAt : 0,
    }
  }
  const n = Number(raw)
  return { rounds: Number.isFinite(n) && n > 0 ? n : 0, firstAt: 0 }
}

// 带路走完了就把 BOOTSTRAP.md 删掉（伙伴照老办法写空了也一样删），计数文件一起清。
// 走没走完由程序判，不只看模型写没写空。
export function pruneBootstrap(dir, { root = '', now = Date.now } = {}) {
  const file = join(dir, BOOTSTRAP_FILE)
  let text = null
  try { text = readFileSync(file, 'utf8') } catch { return false }
  const { rounds, firstAt } = readBootstrapRounds(dir)
  const done = !text.trim() || bootstrapDone({
    seededAt: mtimeOf(file),
    now: now(),
    userChangedAt: mtimeOf(join(root, USER_FILE)),
    userIsTemplate: userFileIsTemplate(root),
    memoryChangedAt: memoryChangedAt(dir),
    rounds,
    firstRoundAt: firstAt,
  })
  if (!done) return false
  try { rmSync(file, { force: true }) } catch { return false }
  try { rmSync(join(dir, BOOTSTRAP_ROUNDS), { force: true }) } catch { /* 删不掉下次再说 */ }
  return true
}

// 伙伴做完一轮就记一笔（BOOTSTRAP.md 不在了就不记）
export function noteBootstrapRound(dir) {
  if (!existsSync(join(dir, BOOTSTRAP_FILE))) return 0
  const cur = readBootstrapRounds(dir)
  const rounds = cur.rounds + 1
  // 第一次跑的那会儿也记下来：24 小时从这儿算，不是从放文件的时候算
  const firstAt = cur.firstAt || Date.now()
  try { writeAtomic(join(dir, BOOTSTRAP_ROUNDS), `${JSON.stringify({ rounds, firstAt })}\n`) } catch { /* 写不成下次再说 */ }
  return rounds
}

// 设置 › 关于「再认识一次桌伴」：桌伴文件夹里重新放一份 BOOTSTRAP.md（已经有、没走完的不动），回这个伙伴的文件夹
export function seedBootstrapAgain(root, id = 'desk') {
  const dir = botDir(root, id)
  if (!existsSync(join(dir, 'IDENTITY.md'))) return ''
  const file = join(dir, BOOTSTRAP_FILE)
  let text = ''
  try { text = readFileSync(file, 'utf8') } catch { text = '' }
  if (!text.trim()) {
    writeAtomic(file, BOOTSTRAP_TEMPLATE)
    // 重新带一遍：回合数从头数
    try { rmSync(join(dir, BOOTSTRAP_ROUNDS), { force: true }) } catch { /* 删不掉下次再说 */ }
  }
  return dir
}

// 第一次用（或者文件被删了）：建根标记、共用的 USER.md、默认的两个 bot。可以重复调，有的不动；
// 只有 bots\AGENTS.md（所有 bot 共用的规矩）每次都对一遍，跟这一版不一样就重写
export function ensureBotsHome(root) {
  const base = String(root ?? '')
  mkdirSync(join(base, ROOT_MARKER), { recursive: true })
  mkdirSync(botsDir(base), { recursive: true })
  writeIfMissing(join(base, USER_FILE), USER_TEMPLATE)
  const rules = join(botsDir(base), RULES_FILE)
  let now = null
  try { now = readFileSync(rules, 'utf8') } catch { /* 没有就写 */ }
  const wanted = rulesText(join(botsDir(base), GUIDE_FILE))
  if (now !== wanted) writeAtomic(rules, wanted)
  syncGuide(base)
  // 用户删掉的默认 bot（新闻）不再建回来。桌伴第一次建出来时带一份 BOOTSTRAP.md
  for (const bot of DEFAULT_BOTS) if (!existsSync(join(botsDir(base), bot.id, REMOVED_MARK))) seedBot(base, { ...bot, bootstrap: bot.id === 'desk' })
  const bots = listBots(base)
  // 老样子（成品、received\ 直接在 bot 文件夹根上；用过一小段的中文名）：挪进 files\
  for (const bot of bots) moveIntoWork(bot.dir)
  for (const bot of bots) pruneBootstrap(bot.dir, { root: base })
  return bots
}

// 桌伴说明：跟这一版的不一样就重写；读不到源文件（不该发生）就不动，别让伙伴起不来
function syncGuide(base) {
  let text = ''
  try { text = readFileSync(GUIDE_SOURCE, 'utf8') } catch { return }
  const guide = join(botsDir(base), GUIDE_FILE)
  let now = null
  try { now = readFileSync(guide, 'utf8') } catch { /* 没有就写 */ }
  if (now !== text) writeAtomic(guide, text)
}

// 0.5 定稿前的老样子：成品、received\、成品的子文件夹直接在 bot 文件夹根上，定时任务每期的产出在 routines\<id>\<日期>\；
// 再后来有一小段用的是中文名（资料\、资料\定时任务\）。
// 现在根上只放它自己的，成品这些都在 files\ 里：每次起来对一遍，挪完了就是空跑（只读一两层目录）。
// 挪不动的（被 Word 占着）、目标里已经有同名文件的：留在原地，下次起来再试，不盖掉任何东西。
// 返回挪了几样（测试看）
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/
// 0.5.1 升上来的：放行清单被挪进了 files\（「资料」里），挪回伙伴目录。只找回一次（记号 .grants-restored）：
// 以后伙伴在 files\ 里自己写个同名文件，不能当成真放行挪进伙伴目录。
function restoreGrants(home, work) {
  if (existsSync(join(home, RESTORE_MARK))) return
  let done = true
  for (const name of BOT_OWN.filter((one) => one.endsWith('.json'))) {
    const from = join(work, name)
    if (!existsSync(from)) continue
    const to = join(home, name)
    try {
      if (existsSync(to)) rmSync(from, { force: true }) // 伙伴目录里那份是真的，files\ 里那份删掉
      else renameWithRetry(renameSync, from, to)
    } catch {
      done = false // 挪不动（被占着）：不写记号，下次起来再挪
    }
  }
  if (!done) return
  try { writeAtomic(join(home, RESTORE_MARK), '') } catch { /* 写不成下次再来 */ }
}
export function moveIntoWork(dir) {
  const home = String(dir ?? '')
  const work = join(home, WORK_DIR)
  let moved = 0
  // 挪一样：目标没有就整个改名过去；两边都是文件夹就往里一样一样挪（挪空了把原来那个删掉）；同名的文件不盖。
  // 碰上杀毒、索引短暂占着：隔一下再试（../routines/store.mjs）；还不行就留着，下次起来再挪
  const move = (from, to) => {
    if (!existsSync(to)) {
      try { renameWithRetry(renameSync, from, to); moved += 1 } catch { /* 下次起来再挪 */ }
      return
    }
    let inner = []
    try { if (!lstatSync(from).isDirectory() || !lstatSync(to).isDirectory()) return; inner = readdirSync(from) } catch { return }
    for (const each of inner) move(join(from, each), join(to, each))
    try { rmdirSync(from) } catch { /* 还有挪不动的，留着 */ }
  }
  // 用过一小段的中文名：资料\ → files\，资料\定时任务\ → files\scheduled\
  if (existsSync(join(home, LEGACY_WORK))) move(join(home, LEGACY_WORK), work)
  try { mkdirSync(work, { recursive: true }) } catch { return moved }
  if (existsSync(join(work, LEGACY_ROUTINES))) move(join(work, LEGACY_ROUTINES), join(work, ROUTINE_OUT))
  restoreGrants(home, work)
  let names = []
  try { names = readdirSync(home, { withFileTypes: true }) } catch { return moved }
  for (const one of names) {
    const name = one.name
    if (name.startsWith('.') || name === WORK_DIR || name === LEGACY_WORK || BOT_OWN.includes(name) || name.endsWith('.tmp')) continue
    if (one.isSymbolicLink() || (!one.isFile() && !one.isDirectory())) continue
    move(join(home, name), join(work, name))
  }
  // 定时任务每期的产出：routines\<id>\<日期>\ → files\scheduled\<id>\<日期>\（它自己记的 reported.md 留在原地）
  const routines = join(home, 'routines')
  let ids = []
  try { ids = readdirSync(routines, { withFileTypes: true }).filter((one) => one.isDirectory()).map((one) => one.name) } catch { ids = [] }
  for (const id of ids) {
    let days = []
    try { days = readdirSync(join(routines, id), { withFileTypes: true }).filter((one) => one.isDirectory() && DAY_RE.test(one.name)).map((one) => one.name) } catch { continue }
    if (!days.length) continue
    try { mkdirSync(join(work, ROUTINE_OUT, id), { recursive: true }) } catch { continue }
    for (const day of days) move(join(routines, id, day), join(work, ROUTINE_OUT, id, day))
  }
  return moved
}

// 读 IDENTITY.md 的那几行；读不出来就用默认值（文件夹名当名字）
export function readIdentity(dir, fallbackName = '') {
  let text = ''
  try { text = readFileSync(join(dir, 'IDENTITY.md'), 'utf8') } catch { /* 没有就用默认 */ }
  const field = (label) => {
    const hit = identityLine(label).exec(text)
    return hit ? hit[1].trim() : ''
  }
  const color = field(IDENTITY_LABELS.color)
  return {
    name: clip(field(IDENTITY_LABELS.name), NAME_MAX) || fallbackName,
    color: /^#[0-9a-fA-F]{6}$/.test(color) ? color : COLORS.dai,
    about: clip(field(IDENTITY_LABELS.about), ABOUT_MAX),
  }
}

// 全部 bot：默认的两个排前面（桌伴、新闻），别的按建的先后
export function listBots(root) {
  const dir = botsDir(root)
  let names = []
  try { names = readdirSync(dir, { withFileTypes: true }) } catch { return [] }
  const order = new Map(DEFAULT_BOTS.map((bot, i) => [bot.id, i]))
  const out = []
  for (const one of names) {
    if (!one.isDirectory() || !BOT_ID_RE.test(one.name)) continue
    const here = join(dir, one.name)
    if (!existsSync(join(here, 'IDENTITY.md')) && !existsSync(join(here, 'AGENTS.md'))) continue
    if (existsSync(join(here, REMOVED_MARK))) continue
    let born = 0
    // 建的先后看文件夹（12-11 r10）：原来看 IDENTITY.md，可改名改色是整份换掉（writeAtomic），文件的创建时间跟着变，改过名的伙伴就跑到最后去了
    try { born = statSync(here).birthtimeMs || 0 } catch { /* 没有就排最后 */ }
    out.push({ id: one.name, dir: here, ...readIdentity(here, one.name), born })
  }
  out.sort((a, b) => (order.get(a.id) ?? 99) - (order.get(b.id) ?? 99) || a.born - b.born || a.id.localeCompare(b.id))
  return out.map(({ born: _born, ...bot }) => bot)
}

export function getBot(root, id) {
  return listBots(root).find((bot) => bot.id === id) || null
}

// 新 bot 的 id：b + 时间（36 进制）+ 两位随机，撞了重摇
function newBotId(root, now, random) {
  for (let n = 0; n < 50; n += 1) {
    const id = `b${now().toString(36)}${Math.floor(random() * 1296).toString(36).padStart(2, '0')}`
    if (!existsSync(join(botsDir(root), id))) return id
  }
  throw new Error('cannot pick a bot id')
}

// 已经有的名字（除了 exceptId 那一个）：现有的伙伴都算，删掉的不算（它的文件夹还在那儿，但名字还回来了）
function takenNames(root, exceptId = '') {
  return listBots(root).filter((one) => one.id !== exceptId).map((one) => one.name).filter(Boolean)
}

// 名字有问题：带上一个码，界面照码说红字
function nameError(issue) {
  const error = new Error(`bot name ${issue}`)
  error.code = `name-${issue}`
  return error
}

// 新建一个 bot：名字必填，颜色不给就挑没人用的（./colors.mjs），role 是「你是谁」那几句（不给就用默认那句）。
// 「＋」里的现成伙伴 12-10 去掉了：只认这几样，不再认 preset、不再多带文件；
// 以前照现成的建好的（带着自己的规矩、BOOTSTRAP.md）就是普通伙伴，照常读
export function createBot(root, fields = {}, { now = Date.now, random = Math.random } = {}) {
  const { name, color, about = '', role = null } = fields
  ensureBotsHome(root)
  const clean = flatName(name)
  // 空名、太长、跟已有的重名都不建（重名连「桌伴」「新闻」也算：那是两个默认伙伴的名字）
  const issue = nameIssue(clean, { taken: takenNames(root) })
  if (issue) throw nameError(issue)
  const used = listBots(root).map((bot) => bot.color.toUpperCase())
  const pick = /^#[0-9a-fA-F]{6}$/.test(String(color ?? '')) ? color : pickColor(used)
  const id = newBotId(root, now, random)
  seedBot(root, { id, name: clean, color: pick, about: clip(about, ABOUT_MAX), role })
  return getBot(root, id)
}

// 改名字、颜色、管什么：只原地换 IDENTITY.md 那几行（用户自己加的行留着）；
// 改了名字，AGENTS.md 的标题和「你是谁」里的名字跟着换，免得两份文件说它叫两个名字
export function updateBot(root, id, patch = {}) {
  const dir = botDir(root, id)
  if (!existsSync(dir)) return null
  const now = readIdentity(dir, id)
  const next = {
    name: now.name,
    color: /^#[0-9a-fA-F]{6}$/.test(String(patch.color ?? '')) ? patch.color : now.color,
    about: patch.about !== undefined ? clip(patch.about, ABOUT_MAX) : now.about,
  }
  // 改名字：空名、太长、跟别的伙伴重名都不改（自己原来的名字不算重名）
  if (patch.name !== undefined) {
    const clean = flatName(patch.name)
    const issue = nameIssue(clean, { taken: takenNames(root, id) })
    if (issue) throw nameError(issue)
    next.name = clean
  }
  const file = join(dir, 'IDENTITY.md')
  let text = ''
  try { text = readFileSync(file, 'utf8') } catch { /* 没有就整份重写 */ }
  writeAtomic(file, patchIdentity(text, next))
  if (next.name !== now.name) {
    const agents = join(dir, 'AGENTS.md')
    try {
      const before = readFileSync(agents, 'utf8')
      const after = renameInAgents(before, now.name, next.name)
      if (after !== before) writeAtomic(agents, after)
    } catch { /* 没有 AGENTS.md：不管 */ }
  }
  return getBot(root, id)
}

// 任务窗现在看着哪个 bot：存在 data\bots.json（file 由调用方给）。读不出来、那个 bot 没了就回桌伴
export function readCurrent(root, file) {
  let id = ''
  try { id = String(JSON.parse(readFileSync(file, 'utf8'))?.current ?? '') } catch { /* 没有就用桌伴 */ }
  return BOT_ID_RE.test(id) && existsSync(join(botsDir(root), id)) && !existsSync(join(botsDir(root), id, REMOVED_MARK)) ? id : DEFAULT_BOTS[0].id
}

// 能不能删：桌伴（第一个默认 bot，主伙伴）不能删，别的（含新闻）都能
export function canRemoveBot(id) {
  return BOT_ID_RE.test(String(id ?? '')) && id !== DEFAULT_BOTS[0].id
}

// 删一个 bot（12-09 u4 P1-4）：文件夹根上放个记号（REMOVED_MARK），列表里就没它了；文件夹、成品、对话记录都不动。
// 它的定时任务一起去掉（例行都在 <数据根>\routines\routines.json 里，照 botId 挑；app/routines/store.mjs 读写）。
// 同事名单由调用方收拾（app/task/bots-wire.mjs）。删成了回 true
export function removeBot(root, id) {
  if (!canRemoveBot(id)) return false
  const dir = botDir(root, id)
  if (!existsSync(dir) || existsSync(join(dir, REMOVED_MARK))) return false
  writeAtomic(join(dir, REMOVED_MARK), `${JSON.stringify({ removedAt: new Date().toISOString() })}\n`)
  removeRoutinesOf(root, id)
  return true
}

// 删伙伴：把它的例行从 routines.json 里去掉（别的伙伴的留着）
function removeRoutinesOf(root, botId) {
  const dir = join(String(root ?? ''), 'routines')
  let state = null
  try { state = readRoutines(dir) } catch { return 0 }
  const keep = state.routines.filter((one) => one && one.botId !== botId)
  const gone = state.routines.length - keep.length
  if (!gone) return 0
  try { writeRoutines(dir, { routines: keep, lastRuns: state.lastRuns }) } catch { return 0 }
  return gone
}

export function writeCurrent(file, id) {
  if (!BOT_ID_RE.test(String(id ?? ''))) return false
  try {
    mkdirSync(join(file, '..'), { recursive: true })
    writeAtomic(file, `${JSON.stringify({ current: id }, null, 2)}\n`)
    return true
  } catch {
    return false
  }
}

// 截到几个字：按字形簇算（一个表情算 1 个字），不是按 UTF-16 码元
function clip(text, max) {
  return nameChars(flatName(text)).slice(0, max).join('')
}
