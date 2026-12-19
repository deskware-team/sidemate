// 页面画的那条对话流：顶栏、对话流、小签行、输入区、产出卡。
// 只算，不碰窗口和文件。字都在 app/copy，路径名字的小工具在 ./paths.mjs。

import { join } from 'node:path'
import { baseName, fitName, key } from './paths.mjs'
import { appPaths } from '../paths.mjs'
import { pendingFiles } from './pending.mjs'
import { chipNote, whyText } from './skipped.mjs'
import { t } from '../copy/copy.mjs'
import { workLine } from './status-kind.mjs'
import { sideView } from './side-view.mjs'
import { letterOf } from '../bots/materials.mjs'
import { dayText } from '../settings/day.mjs'
import { brokenReason } from './broken.mjs'
import { ASK_KIND, askBlock } from './ask-card.mjs'
import { pendingPerm, permAnswer } from './perm-record.mjs'


// 图片的扩展名：小签带缩略图、第二行写「图片」
const IMAGE_EXT = /\.(png|jpe?g|webp)$/i

// 空对话里摆的那几句：0.4 那种任务只有新用户第一次摆三个例子；
// 0.5 每个 bot 的对话空着（头一回、清空以后）都摆：它是谁，默认的两个（照 id 认）再加它自己的几个例子。
// 自己建的（含 12-10 以前照「＋」里现成伙伴建的）不摆例子，名字下面一行灰字告诉用户怎么开头（12-10 r5：原来只有名字，不知道说什么）
const DESK_EXAMPLES = ['starter.news', 'starter.word', 'starter.ppt']
export function examplesOf(bot) {
  if (bot.id === 'desk') return DESK_EXAMPLES.map((one) => t(one))
  return bot.id === 'news' ? [t('starter.bots.news.a'), t('starter.bots.news.b'), t('starter.bots.news.c')] : []
}
function starterOf(state, options, bot) {
  if (state.phase !== 'empty' || state.flow.length || state.files.length) return null
  if (!bot) return options.starter === true ? { title: t('starter.title'), items: DESK_EXAMPLES.map((one) => t(one)) } : null
  const items = examplesOf(bot)
  return { name: bot.name, color: bot.color || '', title: t(items.length ? 'starter.title' : 'starter.own'), items }
}

// 原始事件流给测试和日志看：只有四个字段，形状不变
const publicItem = (one) => ({
  kind: one.kind,
  text: one.text,
  tail: '',
  buttons: (one.buttons || []).map((b) => ({ action: b.action, label: b.label })),
})

// 小签的样子：贴的那头告诉了 kind 就照它（贴的图 / 贴的长文字），
// 没告诉的（拖进来的文件）自己按扩展名认图。贴的长文字能改回文字。
// lock：干活中这一轮带着的文件锁住不弹菜单；干活中挂上、还没发出去的照样能去掉。
// off：拖进来就看得出收不下（类型不认、太大）：灰着，第二行写原因（还能去掉）
function tagOf(entry, lock) {
  const why = entry.skip ? whyText(entry.skip) : ''
  const kind = why ? '' : entry.kind === 'text' ? 'text' : IMAGE_EXT.test(entry.name) ? 'image' : ''
  return {
    path: entry.path,
    name: entry.name,
    // 整个名字：页面按签的宽度省（保留扩展名，./name-view.js），停上去看全名。原来按 16 个字宽截，「关于召…知.docx」两份分不清
    label: entry.name,
    kind,
    sub: why || (kind === 'text' ? (entry.sub || '') : kind === 'image' ? t('tag.image') : ''),
    thumb: kind === 'image',
    restore: kind === 'text',
    lock,
    off: Boolean(why),
  }
}

// 产出卡那一行：写这张卡是「文件生成」「文件变动」还是「没做完」，有几页就再写几页。不写钱、不写用量
const CARD_TITLE = { made: 'output.made', changed: 'output.changed', partial: 'output.partial' }
// newer：同一个文件后面又出过卡（被覆盖了）。这张旧卡指着当时拷下的那一版（预览、另存为、拖出去都拿这一份）；
// 没拷（太大）、拷下的已经被清掉了的还指着根上那份。最新那张一直指着根上那份
function cardOf(c, newer = false, exists = () => true) {
  const pages = c.pages == null || c.pages === '' ? '' : t('output.pages', { count: c.pages })
  // 卡的标题：新写出来的写「文件生成」，交过以后又改了的写「文件变动」，停下时已经写出来的写「没做完」
  const kind = CARD_TITLE[c.kind] ? c.kind : 'made'
  const title = t(CARD_TITLE[kind])
  const path = newer && c.keep && exists(c.keep) ? c.keep : c.to
  return {
    id: c.id,
    // 0.5 成品卡（12-08 定稿）：上面一行文件名（页面按宽度省、留扩展名），下面一行「点击预览」；停下时写出来的半截写「没做完」
    name: c.name,
    // 文件已经不在了（删了、挪走了）：第二行写这个，卡上不出下载钮（12-10 r5：原来照样写「点击预览」、点下载照样弹框）
    sub: !exists(path) ? t('output.gone') : kind === 'partial' ? title : t('output.tap'),
    gone: !exists(path),
    // 后来又出过同名的新版、这张开的是当时拷下的那一版：第二行后面挂个小字「历史版本」，别当成改失败了
    older: path !== c.to ? { text: t('output.older'), tip: t('output.olderTip') } : null,
    // 「文件生成」/「文件变动」：卡上不写了，右键菜单、日志、测试照旧看它
    label: title,
    path,
    line: pages ? `${fitName(c.name, 30)} · ${pages}` : fitName(c.name, 30),
    old: !!c.old,
    round: c.round,
    kind,
  }
}

// 装不装那张确认卡：标签和内容都从状态来，干活中三个按钮都灰
function installBlockOf(one, working) {
  const card = one.install
  return {
    kind: 'install',
    round: one.round,
    install: { ...card, canInstall: card.ok === true, locked: working || card.busy === true },
  }
}

// 气泡里的小块：发出去的文件在工作区里的那份拷贝。图片带缩略图；
// 拷贝不在了（任务文件夹被删、文件被改名）就灰着，点不开。
function filesOf(files, options = {}) {
  const list = Array.isArray(files) ? files : []
  return list.map((one) => {
    const entry = one && typeof one === 'object' ? one : { name: String(one || '') }
    const path = typeof entry.path === 'string' ? entry.path : ''
    const name = typeof entry.name === 'string' && entry.name ? entry.name : (path ? baseName(path) : '')
    const kind = entry.kind === 'image' || entry.kind === 'text' ? entry.kind : ''
    const there = typeof options.exists === 'function' ? options.exists(path) === true : true
    return {
      name,
      label: name,
      path,
      kind,
      thumb: kind === 'image',
      // 没有拷贝的（压根没拷进去）也算不在了
      missing: !path || !there,
      // 没收下的（太大、读不了）：灰着那块鼠标停上去写为什么
      note: !path && entry.skip ? chipNote(entry.skip) : '',
    }
  })
}

// 改文件的工具：write、edit、apply_patch、str_replace_editor 都是动文件，不是跑命令
const FILE_ACTIONS = new Set(['write', 'edit', 'apply_patch', 'str_replace_editor'])
// 读类工具要读没给的地方（12-16 起弹卡问，app/dsh/bot-scope-plugin.mjs）：卡上写「读取 C:\…」
const READ_ACTIONS = new Set(['read', 'read_image', 'glob', 'grep', 'office_render', 'office_convert', 'office_recalculate'])

// 命令要做的事认得出来（app/dsh/permission.mjs 的 commandGist）：删除 / 改动 / 运行 哪个文件
const GIST = { delete: 'perm.delete', trash: 'perm.trash', change: 'perm.change', run: 'perm.launch' }
// 一次动好几份时：先写一句「删除这些文件：」，下面每一份路径各占一行（最多十份，再多写「等 N 份」）
const GIST_MANY = { delete: 'perm.deleteMany', trash: 'perm.trashMany', change: 'perm.changeMany' }
const MAX_FILES = 10
function gistOf(p) {
  const files = Array.isArray(p.files) ? p.files.filter((f) => typeof f === 'string' && f) : []
  if (!GIST[p.act] || !files.length) return { text: '', paths: [], rest: '' }
  if (files.length === 1 || !GIST_MANY[p.act]) return { text: t(GIST[p.act], { file: files[0] }), paths: [], rest: '' }
  const paths = files.slice(0, MAX_FILES)
  const rest = files.length - paths.length
  return { text: t(GIST_MANY[p.act]), paths, rest: rest > 0 ? t('perm.moreFiles', { count: rest }) : '' }
}

// 权限卡：先一句人话（写文件的工具：要写入哪个文件；跑命令的：删除 / 改动 / 运行什么，认不出就「要执行命令」），
// 第二行是模型自己给的理由（有才显示），跑命令的整段命令收在能展开的一块里，写共几行。
// 卡上写完整路径（不省中间，长了折行看全）；能长期放行的（./grants.mjs 的 grantScope，主进程算好带来的 grant）多一个钮，keep 是钮下面那行小字和悬停看的全路径
const PICKED = { once: 'perm.once', always: 'perm.keep', reject: 'perm.reject' }
function permissionOf(one) {
  const p = one && typeof one === 'object' ? one : {}
  const action = typeof p.action === 'string' ? p.action : ''
  const target = typeof p.target === 'string' ? p.target : ''
  const reading = READ_ACTIONS.has(action)
  const file = FILE_ACTIONS.has(action) || reading
  const verb = reading ? t('perm.read') : action === 'write' ? t('perm.write') : file ? t('perm.edit') : t('perm.run')
  const command = file ? '' : target
  const files = Array.isArray(p.files) ? p.files.filter((f) => typeof f === 'string' && f) : []
  // 卡上那个路径：写文件的工具是主进程算好的完整路径，跑命令的是命令里写的那些文件
  const path = file ? target : (files[0] || '')
  // 写文件的：「写入 C:\…\周会摘要.md」（12-16 用户：原来「要写入「资料」外面的 …」用户看不懂）
  const gist = file ? { text: `${verb} ${path}`, paths: [], rest: '' } : gistOf(p)
  const text = file ? gist.text : (gist.text || verb)
  const reason = typeof p.justification === 'string' ? p.justification : ''
  const grant = p.grant && typeof p.grant === 'object' ? p.grant : null
  // 点过了（./perm-record.mjs）：卡留着，点的那个钮加深、别的灰着；没点就收场的写「没有回答，已跳过」
  const answer = permAnswer(p.answer)
  return {
    id: typeof p.id === 'string' ? p.id : '',
    answer,
    skipped: answer === 'skip' ? t('perm.skipped') : '',
    // 读屏：点过的那个钮念「允许一次（已选）」，跟提问卡一个念法
    picked: PICKED[answer] ? t('askCard.picked', { text: t(PICKED[answer]) }) : '',
    // 钮下面那一行：点了哪个（12-16 用户：光靠钮的深浅看不出选了哪个）
    chosen: PICKED[answer] ? t('perm.chosen', { text: t(PICKED[answer]) }) : '',
    text,
    // 一次动好几份时：每一份路径各占一行，末尾写还剩几份
    paths: gist.paths,
    rest: gist.rest,
    reason: reason ? t('perm.reason', { reason }) : '',
    command,
    more: command ? t('perm.lines', { count: command.split(/\r?\n/).length }) : '',
    // 悬停看全文：卡上那个路径的完整样子
    full: file ? path : files.join('\n'),
    // 能长期放行的卡才有「始终允许」那个钮；钮下面那行小字 12-15 起不要了（审），full 是钮上悬停看的全路径
    keep: grant ? { full: grant.folder || grant.program || '', ...(grant.folder ? { hint: t(grant.act === 'read' ? 'perm.keepHintRead' : 'perm.keepHint', { folder: grant.folder }) } : {}) } : null,
  }
}

// 对话流：一轮里模型说的每一段都成一个气泡，按顺序排；产出卡跟在它那一轮的最后一块后面
function blocksOf(state, cards, options = {}) {
  const items = state.flow
  const byRound = new Map()
  for (const card of cards) {
    const list = byRound.get(card.round) || []
    list.push(card)
    byRound.set(card.round, list)
  }
  const blocks = []
  // 提问卡（./ask-card.mjs）：只有最后一张、没答过、不在干活时能点
  const lastAsk = items.findLastIndex((one) => one.kind === ASK_KIND)
  for (const [index, one] of items.entries()) {
    // 定时任务的来信（one.routine）：不给用户画「来自「定时任务…」的信」那行（那是给模型交代来历的），正文照常是一个气泡；别的伙伴的来信照旧写是谁来的
    if (one.kind === 'user') blocks.push({ kind: 'user', round: one.round, text: one.text, files: filesOf(one.files, options), at: Number(one.at) || 0, ...(one.from && !one.routine ? { from: t('flow.mailFrom', { name: one.from }) } : {}), ...(one.routine === true ? { routine: true } : {}) })
    else if (one.kind === 'steer') {
      // 「已发送，正在等待模型响应」只在还没回音时写：模型在这句后面说了话、或者这一轮干完了，就不写了
      const answered = state.phase !== 'working' || items.slice(index + 1).some((next) => next.kind === 'reply')
      blocks.push({ kind: 'steer', round: one.round, text: one.text, status: answered ? '' : one.status || '', files: filesOf(one.files, options) })
    }
    else if (one.kind === 'reply') blocks.push({ kind: 'reply', round: one.round, text: one.text })
    else if (one.kind === 'note') blocks.push({ kind: 'note', round: one.round, text: one.text, buttons: one.buttons || [], ...(one.quiet ? { quiet: true } : {}) })
    else if (one.kind === 'wait') blocks.push({ kind: 'wait', round: one.round, text: one.text, until: one.until || 0, head: one.head || '', tail: one.tail || '', buttons: one.buttons || [] })
    else if (one.kind === 'install') blocks.push(installBlockOf(one, state.phase === 'working'))
    else if (one.kind === 'permission') blocks.push({ kind: 'permission', round: one.round, permission: permissionOf(one.permission) })
    else if (one.kind === ASK_KIND) blocks.push(askBlock(one, index === lastAsk && !one.card.answered && state.phase !== 'working'))
    // 停工那一行不在流里画：画成输入框上方的横幅（bannerOf）
  }
  // 每一轮真正的最后一块在哪儿：点「重试」时上一轮那个用户气泡挪到新一轮，
  // 这一轮的消息被拆成两段（用户气泡在前、上一轮的回话夹在中间）。挨着下一块算一轮的末尾，
  // 会在两段末尾各挂一次这一轮的成品卡，一份文件挂出两张卡。照这一轮最后一块的位置算。
  const lastAt = new Map()
  for (const [i, one] of blocks.entries()) if (one.round != null) lastAt.set(one.round, i)
  // 产出卡跟在它那一轮的最后一块后面；那一块是提问卡的话，提问卡挪到成品卡、网页卡后面（问的是下一步，挨着输入框）
  const out = []
  for (let i = 0; i < blocks.length; i++) {
    const one = blocks[i]
    const last = one.round != null && lastAt.get(one.round) === i
    if (!last || one.kind !== 'ask') out.push(one)
    if (!last) continue
    // 成品卡左边写文件类型的字母（W、X、P…），跟右边面板资料列表一个样子
    for (const card of byRound.get(one.round) || []) out.push({ kind: 'card', round: one.round, card: { ...card, letter: letterOf(card.name || card.path || '') } })
    // 这一轮用过内置浏览器：最后挂一张网页卡（做完才出，点了在内置浏览器里看那一页）
    const web = (state.webCards || {})[one.round]
    if (web) out.push({ kind: 'web', round: one.round, web: { ...web, tip: t('webCard.view'), moreText: web.more > 0 ? t('webCard.more', { n: web.more }) : '' } })
    if (one.kind === 'ask') out.push(one)
  }
  // 这一轮一块都没有（点「继续」那一轮不出气泡，模型只写了文件、一句话没说）：成品卡挂在最后，别丢了
  for (const [round, list] of byRound) {
    if (lastAt.has(round)) continue
    for (const card of list) out.push({ kind: 'card', round, card: { ...card, letter: letterOf(card.name || card.path || '') } })
  }
  // 干活中：最下面一行，干完就没了。正在等重试的时候，那行等待就是它，两行不同时出现
  const waiting = items.some((one) => one.kind === 'wait')
  // 权限卡挂着：是在等用户点，状态行写「等你确认」而不是「思考中」（12-10 王老板 P1-5：看着「思考中」干等了 301 秒）
  const confirming = items.some(pendingPerm)
  if (state.phase === 'working' && !waiting) out.push(confirming ? { kind: 'working', round: state.round, text: t('perm.wait') } : workingOf(state))
  return markDays(out, Number(options.now) || Date.now())
}

// 对话按天分隔：bot 的对话一直留着（新闻 bot 每天一期），往上翻得知道是哪天的。
// 每天第一句（用户说的、别的 bot 和定时任务的来信）带上 day：「今天」「昨天」「12 月 5 日」，页面在它上面画一条。
// 全是今天说的就一条都不标（一天之内的对话不用分）；没记时间的（很老的记录）不标
export function markDays(blocks, now = Date.now()) {
  const keyOf = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}` }
  const dated = blocks.filter((one) => one.kind === 'user' && one.at > 0)
  const today = keyOf(now)
  if (!dated.length || dated.every((one) => keyOf(one.at) === today)) return blocks
  const back = new Date(now)
  back.setDate(back.getDate() - 1)
  const yesterday = keyOf(back.getTime())
  let last = ''
  return blocks.map((one) => {
    if (one.kind !== 'user' || !(one.at > 0)) return one
    const key = keyOf(one.at)
    if (key === last) return one
    last = key
    const day = key === today ? t('history.today') : key === yesterday ? t('history.yesterday') : dayText(one.at, { now })
    return { ...one, day }
  })
}

// 状态区那一行只说一种状态，不带计时。0.5 起只说四类：思考中、搜索中、读文件中、写文件中（./status-kind.mjs 归类）。
// 只有调工具、壳自己在拷文件时照它在干什么归类；等回话、在想、在写回答（出没出过字都一样）、静了好一会儿一律「思考中」。
// 干活中这一行一直有字：原来出过字以后只留小脑袋，一轮里 75-80% 的时间没有字，看不出它在干嘛（12-09 测试）
function workingOf(state) {
  return { kind: 'working', round: state.round, text: workLine(state) }
}

// 输入框上方那句话：还没发出去的图、扫描的 PDF，现在的模型看不了内容。
// 这一句是拦着的：带着这几份就发不出去（去掉这几份、或者换成能看图的模型才能发）。
// 发出去以后（名字进了「我说的」那一条）就没了；干活中插话带着图也一样拦。
// unseen 是壳给的：这几份里哪几份现在的模型读不了内容；hasVision：配没配能看图的模型
function remindOf(state, options) {
  if (typeof options.unseen !== 'function') return null
  const fresh = pendingFiles(state)
  const names = fresh.length ? options.unseen(fresh) || [] : []
  if (!names.length) return null
  // 去设置·模型里换成能看图的（任务窗里不选模型）。12-15 审：「模型不支持此类型输入」，按钮就是「设置」
  return { text: t('St601'), label: t('desk.goSettings'), action: 'settings', block: true }
}

// 输入框上方那一条：报错（这一轮停了：红色横幅，带去设置、重来这些按钮）或者
// 提示（不停：灰色一行，带 ×，点掉或者发下一句就收起）。两种都有只给报错。
function bannerOf(state) {
  if (state.phase === 'error' || state.phase === 'paused') {
    let stop = null
    for (const one of state.flow) if (one.kind === 'error' && one.round === state.round) stop = one
    // recovering：这一句太长、图不行，会话那头正悄悄重来（不出横幅）；hideRaw：原话不摆（只接 DeepSeek 的，./codes.mjs 的 shownRaw）
    if (stop && !stop.recovering) return { level: 'block', text: stop.text, code: stop.code || '', raw: stop.hideRaw ? '' : stop.raw || '', buttons: stop.buttons || [] }
  }
  const one = state.notice
  if (one && one.text) return { level: 'notice', text: one.text, code: one.code || '', raw: one.raw || '', buttons: [] }
  return null
}

// 占位字什么时候都是同一句。干活中：输入框不锁——能打字、能发，发出去的是插进去的那一句；停下另有一个钮。
function inputOf(phase) {
  const hint = t('input.hint')
  if (phase === 'working') return { mode: 'working', hint, button: 'send', canSend: true, focus: false }
  if (phase === 'paused') return { mode: 'paused', hint, button: 'continue', canSend: true, focus: false }
  if (phase === 'asking') return { mode: 'ask', hint, button: 'send', canSend: true, focus: true }
  if (phase === 'empty') return { mode: 'empty', hint, button: 'send', canSend: true, focus: false }
  if (phase === 'ready') return { mode: 'files', hint, button: 'send', canSend: true, focus: true }
  return { mode: 'continue', hint, button: 'send', canSend: true, focus: false }
}

// bot 这一轮问了哪些同事、记下了什么 → { 轮次: { asked: '问了新闻、公文', remembered: '记住了关于你的事' } }
function notesOf(notes) {
  const out = {}
  for (const [round, one] of Object.entries(notes || {})) {
    // 「问了谁」那个小图标 12-08 去掉了，只留「记住了」
    const remembered = (one.remembered || []).map((key) => t(key === 'user' ? 'flow.rememberedUser' : 'flow.rememberedSelf')).join('；')
    if (remembered) out[round] = { remembered }
  }
  return out
}

// 「要登录」（app/task/bot-asks.mjs 给的）→ 页面要的字；在干活、什么都没有就是 null
function asksOf(asks, phase) {
  if (!asks || phase === 'working') return null
  const one = asks.login
  return one ? { login: { text: one.going ? t('flow.loginGoing') : t('flow.loginAsk', { site: one.site }), going: one.going === true, go: t('flow.loginGo'), skip: t('flow.loginSkip') } } : null
}

// 卡二只认这个形状，页面上每个字都从这里出
export function toTaskView(state, options = {}) {
  const root = options.root || ''
  const recent = Array.isArray(options.recent) ? options.recent : []
  const recentTasks = Array.isArray(options.recentTasks) ? options.recentTasks : []
  const phase = state.phase
  let path
  if (!state.place.dir) {
    // 还没开工、任务文件夹还没建：写「任务列表」，点小图标打开程序数据目录的 tasks\
    const tasks = root ? appPaths(root).tasks : ''
    path = { text: t('top.tasks'), title: tasks || t('top.tasks'), open: tasks }
  } else {
    // 开工以后胶囊上照样写「任务列表」（点开是历史下拉）；任务文件夹的路径只在停上去的提示里，小图标打开它
    path = { text: t('top.tasks'), title: state.place.dir, open: state.place.dir }
  }
  // 卡是新的排在前面：前面有同一个文件的卡，这张就是旧的
  const exists = typeof options.exists === 'function' ? (p) => options.exists(p) === true : () => true
  const cards = state.cards.map((c, i) => cardOf(c, state.cards.slice(0, i).some((n) => n.to && key(n.to) === key(c.to)), exists))
  // 顶栏那个「预览」按钮：这次对话有成品或材料才显示（主进程算好，页面只管显示）
  const preview = options.preview && typeof options.preview.path === 'string' ? options.preview : { path: '', count: 0 }
  // 输入框上面的小签只摆下一句真会带的那些（发出去的在气泡里，这里只放发送前的）：
  // 还没发出去的那几份；会话废了要另开一个（材料全部重发）就全摆；
  // 这一句太长、那张图不行那种：旧材料发过去照样错，只摆还没发出去的（旧的别挂回来，看着像要跟着发）
  const stop = state.flow.findLast((one) => one.kind === 'error' && one.round === state.round)
  const tags = (phase === 'error' && brokenReason(stop) === 'session' ? state.files : pendingFiles(state)).map((one) => tagOf(one, false))
  // 输入框上方那句话：图、扫描件现在的模型看不了（带一个入口）
  const remind = remindOf(state, options)
  // 拦着：现在的模型看不了图，而这几份还没发出去：发送钮灰着，回车也发不出去
  const input = inputOf(phase)
  if (remind && remind.block) input.canSend = false
  // 0.5 起一个 bot 一段对话：胶囊上写现在这个 bot 的名字（带它的颜色），点开是切换列表；
  // 右上那个钮是「清空对话」（在干活时灰着：干到一半不能清）
  const bots = Array.isArray(options.bots) ? options.bots : null
  const bot = bots ? bots.find((one) => one.current) || null : null
  if (bot) path = { ...path, text: bot.name }
  return {
    phase,
    title: t('sidemate'),
    top: {
      path,
      // 「预览」按钮：这次对话的成品和材料有几份、文件夹在哪
      preview: { path: preview.path, count: Number(preview.count) || 0 },
      // 现在这个任务记在哪条对话上：历史下拉里那一条高亮
      historyId: typeof options.historyId === 'string' ? options.historyId : '',
      recent: {
        items: recent.map((dir) => ({ dir, name: baseName(dir) })),
        tasks: recentTasks.map((one) => ({ dir: one.out, name: fitName(one.name, 40) })),
        allTasks: typeof options.allTasks === 'string' ? options.allTasks : '',
      },
      newTask: t('top.newTask'),
      // 伙伴列表（0.4 那种没有）：左边一排头像，一个伙伴一个；say 是状态一变它旁边冒的那句
      bots: bots ? bots.map((one) => ({ id: one.id, name: one.name, color: one.color, about: one.about || '', current: one.current === true, status: one.status || '', say: one.say || '' })) : null,
      bot: bot ? { id: bot.id, name: bot.name, color: bot.color } : null,
      // 顶栏右边那个面板图标停上去的提示（只有 bot 有面板）
      sideTip: bot ? t('top.side') : '',
      // 它的浏览器（学 Grok Bot 那三层：状态、看一眼、接管）：小图标常驻（12-16 用户：不是浏览器起过一次才有），
      // 浏览器起着、它在干活时点亮（busy）；点了单开浏览器窗口看（没起着也能开，在地址栏输网址就起来）。
      // 接管走对话里「要登录」那张卡、或者窗口里的「我来」
      browser: bot && options.browser?.on === true
        ? { busy: phase === 'working' && options.browser.running === true, tip: t(phase === 'working' && options.browser.running === true ? 'top.browserBusy' : 'top.browser') }
        : null,
      // 侧栏左上角齿轮（只有伙伴有）：改名字和颜色那个小框的字；palette 是能挑的颜色
      menu: bot ? { edit: t('top.editBot'), save: t('top.editSave'), cancel: t('top.editCancel'), namePlaceholder: t('top.newBotName') } : null,
      palette: bot && Array.isArray(options.palette) ? options.palette : [],
    },
    // 右边那块面板（只有 bot 有；没开是 null），算法在 ./side-view.mjs
    side: bot ? sideView(options.side) : null,
    // 每一轮回答下面灰字右边的两个小图标：停上去看的那句（没有就不挂）
    roundNotes: notesOf(state.roundNotes),
    // bot 这一轮做完给的：对话最后的「要登录」卡（干活时不摆）
    asks: asksOf(options.asks, state.phase),
    tags,
    remind,
    // 对话还空着：几个能点的例子，点了填进输入框（不替用户发）
    starter: starterOf(state, options, bot),
    // 输入框上方那一条：报错横幅或提示
    banner: bannerOf(state),
    flow: state.flow.map(publicItem),
    blocks: blocksOf(state, cards, options),
    input,
    // 底下这层页面不画：run.mjs 靠它认产出的路径
    bottom: { cards },
    labels: {
      addFile: t('input.fileLabel'), send: t('input.send'), stop: t('input.stop'), latest: t('flow.latest'), aiLabel: t('flow.aiLabel'),
      // 只挂了文件不打字时替用户发的那句；长消息折起来的「展开」「收起」
      filesOnly: t('input.filesOnly'), unfold: t('flow.unfold'), fold: t('flow.fold'), download: t('output.download'),
      continue: t('input.continueLabel'),
      reveal: t('output.reveal'), saveAs: t('output.saveAs'), retry: t('output.retry'),
      settings: t('desk.goSettings'), newTask: t('top.newTask'),
      dismiss: t('input.dismiss'),
      tagRemove: t('tag.remove'),
      tagRestore: t('tag.restore'),
      installTitle: t('install.title'), installName: t('install.name'),
      installFrom: t('install.from'), installDoes: t('install.does'),
      installYes: t('install.yes'), installNo: t('install.no'),
      // 权限卡：标题和按钮（「以后这类都允许」只有能长期放行的卡上才有，下面那行小字跟着卡走：permissionOf 的 keep）
      permTitle: t('perm.title'), permOnce: t('perm.once'), permKeep: t('perm.keep'), permReject: t('perm.reject'),
    },
  }
}
