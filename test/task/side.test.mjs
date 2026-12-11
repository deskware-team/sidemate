// 右边那块面板（0.5 起）：资料列什么、例行那一行写什么、开关和点文件只认这个 bot 自己的
import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ensureBotsHome, moveIntoWork } from '../../app/bots/index.mjs'
import { letterOf, listMaterials, oldNewsList, OLD_MAX, routineFiles } from '../../app/bots/materials.mjs'
import { routineRow, sideView } from '../../app/task/side-view.mjs'
import { t } from '../../app/copy/copy.mjs'

test('资料：它做的是「资料」根上的成品和定时任务的每一期，你给它的是 received；bot 文件夹根上的规矩、记忆、锁文件不算', () => {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-side-'))
  try {
    ensureBotsHome(root)
    const desk = join(root, 'bots', 'desk')
    const work = join(desk, 'files')
    writeFileSync(join(work, '周报.docx'), 'a')
    writeFileSync(join(work, '~$周报.docx'), 'lock')
    writeFileSync(join(work, '.hidden.md'), 'x')
    mkdirSync(join(work, 'scheduled', 'r_1', '2026-12-07'), { recursive: true })
    writeFileSync(join(work, 'scheduled', 'r_1', '2026-12-07', '新闻.md'), 'n')
    mkdirSync(join(desk, 'routines', 'r_1'), { recursive: true })
    writeFileSync(join(desk, 'routines', 'r_1', 'reported.md'), 'r')
    mkdirSync(join(work, 'received'), { recursive: true })
    writeFileSync(join(work, 'received', '门店数据.xlsx'), 'g')
    // 新的在前
    utimesSync(join(work, '周报.docx'), new Date(2026, 11, 1), new Date(2026, 11, 1))
    const { made, given } = listMaterials(desk)
    assert.deepEqual(made.map((one) => one.name), ['新闻.md', '周报.docx'], 'AGENTS.md、IDENTITY.md、MEMORY.md、reported.md 都不列')
    assert.deepEqual(given.map((one) => one.name), ['门店数据.xlsx'])
    assert.equal(letterOf('a.docx'), 'W')
    assert.equal(letterOf('a.XLSX'), 'X')
    assert.equal(letterOf('a.pdf'), 'PDF')
    assert.equal(letterOf('a.png'), 'IMG')
    assert.equal(letterOf('a.json'), 'JSO')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('老样子搬家：成品、received、成品的子文件夹、定时任务每一期挪进「资料」；它自己的留在根上；同名的不盖', () => {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-side-move-'))
  try {
    ensureBotsHome(root)
    const desk = join(root, 'bots', 'desk')
    const work = join(desk, 'files')
    // 0.5 定稿前的样子：成品、received\ 都在根上，定时任务每期在 routines\<id>\<日期>\
    writeFileSync(join(desk, '周报.docx'), 'old')
    mkdirSync(join(desk, 'images'), { recursive: true })
    writeFileSync(join(desk, 'images', '图.png'), 'p')
    mkdirSync(join(desk, 'received'), { recursive: true })
    writeFileSync(join(desk, 'received', '材料.docx'), 'm')
    writeFileSync(join(desk, 'received', '撞名.docx'), 'old')
    mkdirSync(join(work, 'received'), { recursive: true })
    writeFileSync(join(work, 'received', '撞名.docx'), 'new')
    mkdirSync(join(desk, 'routines', 'r_1', '2026-12-06'), { recursive: true })
    writeFileSync(join(desk, 'routines', 'r_1', '2026-12-06', '新闻.md'), 'n')
    writeFileSync(join(desk, 'routines', 'r_1', 'reported.md'), 'r')
    mkdirSync(join(desk, '.sidemate'), { recursive: true })
    writeFileSync(join(desk, '.sidemate', 'conversation.json'), '{}')
    ensureBotsHome(root) // 起来时对一遍
    assert.ok(existsSync(join(work, '周报.docx')))
    assert.ok(existsSync(join(work, 'images', '图.png')))
    assert.ok(existsSync(join(work, 'received', '材料.docx')))
    assert.equal(readFileSync(join(work, 'received', '撞名.docx'), 'utf8'), 'new', '「资料」里已经有的不盖')
    assert.ok(existsSync(join(desk, 'received', '撞名.docx')), '撞名的留在原地')
    assert.ok(existsSync(join(work, 'scheduled', 'r_1', '2026-12-06', '新闻.md')))
    assert.ok(existsSync(join(desk, 'routines', 'r_1', 'reported.md')), '定时任务自己记的留在根上')
    for (const own of ['AGENTS.md', 'IDENTITY.md', 'MEMORY.md', 'memory', '.sidemate']) assert.ok(existsSync(join(desk, own)), own + ' 留在根上')
    assert.ok(!existsSync(join(desk, '周报.docx')))
    assert.equal(moveIntoWork(desk), 0, '再对一遍：没东西可挪（撞名的那份还在原地，不动它）')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('用过一小段的中文名：资料\\ 改成 files\\，资料\\定时任务\\ 改成 files\\scheduled\\；两边都有的合在一起，挪空了的删掉', () => {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-side-legacy-'))
  try {
    ensureBotsHome(root)
    const desk = join(root, 'bots', 'desk')
    const old = join(desk, '资料')
    mkdirSync(join(old, 'received'), { recursive: true })
    mkdirSync(join(old, '定时任务', 'r_1', '2026-12-06'), { recursive: true })
    writeFileSync(join(old, '周报.docx'), 'w')
    writeFileSync(join(old, 'received', 'a.md'), 'a')
    writeFileSync(join(old, '定时任务', 'r_1', '2026-12-06', '新闻.md'), 'n')
    mkdirSync(join(desk, 'files', 'received'), { recursive: true })
    writeFileSync(join(desk, 'files', 'received', 'b.md'), 'b')
    moveIntoWork(desk)
    const work = join(desk, 'files')
    for (const rel of [['周报.docx'], ['received', 'a.md'], ['received', 'b.md'], ['scheduled', 'r_1', '2026-12-06', '新闻.md']]) assert.ok(existsSync(join(work, ...rel)), rel.join('/'))
    assert.ok(!existsSync(old), '挪空了的中文名文件夹删掉')
    assert.ok(!existsSync(join(work, '定时任务')))
    const { made } = listMaterials(desk)
    assert.deepEqual(made.map((one) => one.name).sort(), ['周报.docx', '新闻.md'].sort())
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('定时任务那一行：上面做什么（悬停看全文），下面什么时候做；关着的时间留着、后面写「已暂停」（12-09 u3 P1-3，原来整个换成「停着」）', () => {
  assert.deepEqual(routineRow({ id: 'r1', title: '看 AI 行业新闻', when: '每天 08:00', enabled: true }), { id: 'r1', title: '看 AI 行业新闻', full: '看 AI 行业新闻', when: '每天 08:00', on: true })
  assert.deepEqual(routineRow({ id: 'r2', title: '写周报', full: '每周五 17:00 提醒用户写周报。别忘了附上本周的数据', when: '每周五 17:00', enabled: false }),
    { id: 'r2', title: '写周报', full: '每周五 17:00 提醒用户写周报。别忘了附上本周的数据', when: '每周五 17:00 · 已暂停', on: false })
  assert.equal(t('side.routineOff', { when: '每天 07:30' }), '每天 07:30 · 已暂停')
})

test('侧栏视图：齿轮里「删除这个伙伴」桌伴没有、在干活灰着；问句带名字；色块有读屏名字；动态空着教怎么建', () => {
  const base = { open: true, made: [], given: [], routines: [] }
  assert.equal(sideView({ ...base, removable: false }).remove, null, '桌伴：没有这一行')
  assert.deepEqual(sideView({ ...base, removable: true, busy: false }).remove, { busy: false })
  assert.deepEqual(sideView({ ...base, removable: true, busy: true }).remove, { busy: true }, '在干活：灰着')
  const v = sideView({ ...base, removable: true, name: '周报' })
  assert.match(v.labels.removeAsk, /「周报」/)
  assert.match(v.labels.removeAsk, /文件还留在电脑上/, '说清楚文件留着')
  assert.equal(v.labels.colors['#B4432D'], '朱红')
  assert.equal(Object.keys(v.labels.colors).length, 16)
  assert.match(v.labels.routinesHint, /每周一早上 8 点/)
})

test('侧栏视图（12-08 照 Grok Bot）：没开是 null；页签「动态」「资料」，认不出来回动态；资料按新的在前、分今天和更早；筛选只有新闻伙伴多一个「以前的新闻」', () => {
  assert.equal(sideView(null), null)
  assert.equal(sideView({ open: false }), null)
  const v = sideView({ open: true, tab: 'nope', made: [], given: [], routines: [] })
  assert.equal(v.tab, 'activity')
  assert.deepEqual(v.tabs.map((one) => [one.id, one.label, one.on]), [['activity', '动态', true], ['files', '资料', false]])
  assert.equal(sideView({ open: true, tab: 'routines', made: [], given: [], routines: [] }).tab, 'activity', '老的「定时任务」页签回动态')
  assert.deepEqual(v.filters.map((one) => one.id), ['all', 'made', 'given'], '别的伙伴没有「以前的新闻」')
  assert.equal(v.preview, '')
  const now = new Date(2026, 11, 7, 9, 0).getTime()
  const day = (d) => new Date(2026, 11, d, 8, 0).getTime()
  // 「现在」也传进去：不然过了零点再跑，那一条就不算「今天」了
  const files = sideView({ open: true, tab: 'files', preview: 'C:\\a\\周报.docx', routines: [],
    made: [{ name: '周报.docx', path: 'C:\\a\\周报.docx', at: day(7), letter: 'W' }],
    given: [{ name: '材料.xlsx', path: 'C:\\a\\received\\材料.xlsx', at: day(5), letter: 'X' }],
    old: [{ name: 'AI 行业 2026-12-06', path: 'C:\\news\\新闻.md', at: day(6), letter: 'MD' }] }, now)
  assert.deepEqual(files.files.map((one) => [one.name, one.kind, one.today]), [['周报.docx', 'made', true], ['AI 行业 2026-12-06', 'old', false], ['材料.xlsx', 'given', false]])
  assert.deepEqual(files.filters.map((one) => one.label), [t('side.all'), t('side.made'), t('side.given'), t('side.oldNews')])
  assert.equal(files.preview, 'C:\\a\\周报.docx', '在预览哪一份')
  assert.equal(files.labels.earlier, '更早')
})

test('以前的新闻：news\<主题id>\<日期>\ 里那页，新的在前，最多 30 份；名字用主题名，不知道用 id', () => {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-oldnews-'))
  try {
    const low = join(root, 'news')
    const paper = (topic, date, at) => {
      const dir = join(low, topic, date)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, '新闻.md'), `# ${topic} ${date} 新闻\n`, 'utf8')
      const when = new Date(at)
      utimesSync(join(dir, '新闻.md'), when, when)
    }
    paper('t-ai', '2026-11-10', new Date(2026, 10, 10, 8, 0))
    paper('t-ai', '2026-11-12', new Date(2026, 10, 12, 8, 0))
    paper('t-med', '2026-11-11', new Date(2026, 10, 11, 8, 0))
    // 空的那天（只有文件夹没有那页）不列
    mkdirSync(join(low, 't-ai', '2026-11-09'), { recursive: true })
    // 主题那层的别的文件不算一期
    writeFileSync(join(low, 't-ai', 'reported.md'), 'r', 'utf8')

    const names = new Map([['t-ai', 'AI 行业'], ['t-med', '中医药']])
    const list = oldNewsList(low, (id) => names.get(id) || '')
    assert.deepEqual(list.map((one) => one.name), ['AI 行业 2026-11-12', '中医药 2026-11-11', 'AI 行业 2026-11-10'])
    assert.equal(list[0].letter, 'MD')
    assert.equal(list[0].path, join(low, 't-ai', '2026-11-12', '新闻.md'))
    const body = (topic, date) => `# ${topic} ${date} 新闻\n`
    assert.equal(list[0].size, Buffer.byteLength(body('t-ai', '2026-11-12')), '大小按字节')
    // 名字不知道的用主题 id
    assert.deepEqual(oldNewsList(low).map((one) => one.name), ['t-ai 2026-11-12', 't-med 2026-11-11', 't-ai 2026-11-10'])
    // 没有这个目录：空的
    assert.deepEqual(oldNewsList(join(root, '没有的')), [])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('以前的新闻：最多列 30 份（新的在前，多的从旧的开始丢）', () => {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-oldnews-'))
  try {
    const low = join(root, 'news')
    // 35 期，一天一期（日期都是真的，免得目录名认不出来）
    const stamp = (i) => new Date(2026, 8, 25 + i, 8, 0)
    const dateOf = (i) => {
      const d = stamp(i)
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    }
    for (let i = 0; i < OLD_MAX + 5; i++) {
      const dir = join(low, 't-ai', dateOf(i))
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, '新闻.md'), 'n', 'utf8')
      const when = stamp(i)
      utimesSync(join(dir, '新闻.md'), when, when)
    }
    const list = oldNewsList(low)
    assert.equal(list.length, OLD_MAX)
    assert.equal(list[0].name, `t-ai ${dateOf(OLD_MAX + 4)}`)
    // 最旧的那 5 份丢了
    assert.equal(list[list.length - 1].name, `t-ai ${dateOf(5)}`)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('定时任务这一期做出来的（送进对话挂成品卡）：交了稿的在前，再加这一期文件夹里的；files 外面的、锁文件、能跑的、不在的都不算', () => {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-routine-files-'))
  try {
    const work = join(root, 'files')
    const day = join(work, 'scheduled', 'r_1', '2026-12-09')
    mkdirSync(day, { recursive: true })
    writeFileSync(join(day, 'AI新闻-2026-12-09.md'), '# 新闻')
    writeFileSync(join(day, '~$草稿.docx'), 'lock')
    writeFileSync(join(day, '装一下.exe'), 'x')
    writeFileSync(join(work, '图.png'), 'p')
    writeFileSync(join(root, '外面.md'), 'o')
    const got = routineFiles(work, 'scheduled/r_1/2026-12-09/', [{ path: '图.png' }, { path: '../外面.md' }, { path: '没有.md' }, 'scheduled/r_1/2026-12-09/AI新闻-2026-12-09.md'])
    assert.deepEqual(got, [join(work, '图.png'), join(day, 'AI新闻-2026-12-09.md')])
    assert.deepEqual(routineFiles(work, '', []), [], '没给这一期的文件夹：不去翻 files 根上')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
