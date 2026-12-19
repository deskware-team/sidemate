// 按内容找电脑里的文件（app/files/find.mjs、find-tool.mjs、scopes.mjs，0.5.1）
// 拼查询、换路径、范围的存取、工具回话都拿假的查询测；真查 Windows 索引那一条没设 SIDEMATE_FIND_LIVE 就跳过。

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { KINDS, buildSql, classifyError, findFiles, pathOfUrl, termsOf } from '../../app/files/find.mjs'
import { createFindTool } from '../../app/files/find-tool.mjs'
import { SCOPES_MAX, addFindScope, defaultScopes, loadFindScopes, placePath, removeFindScope, scopeRows } from '../../app/files/scopes.mjs'
import { toolRows } from '../../app/settings/abilities.mjs'
import { t } from '../../app/copy/copy.mjs'

const roots = []
after(() => { for (const dir of roots) rmSync(dir, { recursive: true, force: true }) })
const scratch = () => { const dir = mkdtempSync(join(tmpdir(), 'sidemate-find-')); roots.push(dir); return dir }

test('关键词：空白和标点隔开，去掉会弄坏查询的字，最多 6 个', () => {
  assert.deepEqual(termsOf('元旦 放假，通知'), ['元旦', '放假', '通知'])
  assert.deepEqual(termsOf(`"去年" 'x' 通*知 a%b`), ['去年', 'x', '通', '知', 'a', 'b'])
  assert.equal(termsOf('一 二 三 四 五 六 七 八').length, 6)
  assert.deepEqual(termsOf('   '), [])
})

test('关键词：纯符号的词（--、= 这种）去掉，SQL 里不带引号', () => {
  const terms = termsOf('") OR 1=1 --')
  assert.ok(!terms.includes('--'), JSON.stringify(terms))
  assert.ok(!terms.includes('='), JSON.stringify(terms))
  assert.ok(!terms.some((one) => one.includes('=')), JSON.stringify(terms))
  assert.ok(terms.includes('OR'), JSON.stringify(terms))
  assert.deepEqual(termsOf('-- === **'), [], '全是符号就一个词都不剩')
  assert.deepEqual(termsOf('a b a'), ['a', 'b'], '一样的词只留一个')
})

test('关键词全是符号：不查索引，回「关键词里没有能搜的字」', async () => {
  let asked = 0
  const run = async () => { asked += 1; return [] }
  const got = await findFiles({ query: '-- ==', scopes: ['C:\\u'], run, platform: 'win32' })
  assert.equal(got.ok, false)
  assert.equal(got.error, 'noWords')
  assert.equal(asked, 0, '一个词都不剩就别去查了')
  const tool = createFindTool({ scopes: () => ['C:\\u'], find: async () => ({ ok: false, error: 'noWords' }) })
  const said = await tool.call('desk', 'find_files', { query: '-- ==' })
  assert.equal(said.text, t('findFiles.noWords'))
  assert.equal(said.isError, true)
})

test('查错了分三种：语法错、查太久、服务用不了；三句不一样的话', async () => {
  assert.equal(classifyError(new Error('Syntax error in query.')), 'syntax')
  assert.equal(classifyError({ message: 'Command failed', killed: true }), 'timeout')
  assert.equal(classifyError(new Error('The Windows Search service is not running.')), 'index')
  assert.equal(classifyError(new Error('WSearch off')), 'index')
  const syntax = await findFiles({ query: 'x', scopes: ['C:\\u'], run: async () => { throw new Error('Syntax error in query.') }, platform: 'win32' })
  assert.equal(syntax.error, 'syntax')
  const slow = await findFiles({ query: 'x', scopes: ['C:\\u'], run: async () => { const e = new Error('Command failed'); e.killed = true; throw e }, platform: 'win32' })
  assert.equal(slow.error, 'timeout')
  const tool = createFindTool({
    scopes: () => ['C:\\u'],
    find: async ({ query }) => {
      if (query === '语法') return { ok: false, error: 'syntax' }
      if (query === '太慢') return { ok: false, error: 'timeout' }
      return { ok: false, error: 'index' }
    },
  })
  const bad = await tool.call('desk', 'find_files', { query: '语法' })
  const slowText = await tool.call('desk', 'find_files', { query: '太慢' })
  const down = await tool.call('desk', 'find_files', { query: 'x' })
  assert.equal(bad.text, t('findFiles.queryBad'))
  assert.equal(slowText.text, t('findFiles.querySlow'))
  assert.equal(down.text, t('findFiles.indexDown'))
  assert.notEqual(bad.text, slowText.text)
  assert.notEqual(bad.text, down.text)
})

test('单引号：词里的撇号去掉，文件夹里的撇号双写，SQL 里不漏出来', () => {
  const sql = buildSql({ terms: ["O'Brien"], scopes: ["C:\\O'Brien\\Docs"] })
  assert.ok(!sql.includes("O'Brien*"), sql)
  assert.ok(sql.includes(`"OBrien*"`), sql)
  assert.ok(sql.includes("SCOPE='file:C:/O''Brien/Docs'"), sql)
})

test('拼查询：范围 OR、关键词带前缀通配、跳过隐藏文件和文件夹、按相关度；只用 CONTAINS（FREETEXT 实测十几秒）', () => {
  const sql = buildSql({ terms: ['元旦', '通知'], scopes: ['C:\\Users\\a\\Documents', "D:\\张三's"], kind: 'word' })
  assert.match(sql, /^SELECT TOP 60 System\.ItemUrl, System\.DateModified, System\.Size FROM SystemIndex WHERE /)
  assert.ok(sql.includes("(SCOPE='file:C:/Users/a/Documents' OR SCOPE='file:D:/张三''s')"), sql)
  assert.ok(sql.includes(`CONTAINS(*, '"元旦*" AND "通知*"')`), sql)
  assert.ok(sql.includes('System.FileAttributes <> SOME BITWISE 2'))
  assert.ok(sql.includes("System.Kind <> 'folder'"))
  assert.ok(sql.includes("(System.FileExtension = '.docx' OR"), '按类型筛用 OR（IN 不认）')
  assert.ok(sql.endsWith('ORDER BY System.Search.Rank DESC'))
  assert.doesNotMatch(sql, /FREETEXT/)
  assert.ok(buildSql({ terms: ['a', 'b'], scopes: ['C:\\x'], mode: 'or' }).includes(`'"a*" OR "b*"'`))
  assert.equal(buildSql({ terms: [], scopes: ['C:\\x'] }), '')
  assert.equal(buildSql({ terms: ['a'], scopes: ['relative'] }), '')
  assert.ok(!buildSql({ terms: ['a'], scopes: ['C:\\x'], kind: '不认识' }).includes('FileExtension'))
  assert.deepEqual(Object.keys(KINDS), ['word', 'excel', 'ppt', 'pdf', 'text', 'image'])
})

test('索引给的 file: 地址换成真路径；路径里有点开头的一级（隐藏目录、软件缓存）不要', () => {
  assert.equal(pathOfUrl('file:C:/Users/a/Desktop/通知.docx'), 'C:\\Users\\a\\Desktop\\通知.docx')
  assert.equal(pathOfUrl('file:C:/Users/a/Documents/WPS Cloud Files/.8260519/x.csv'), '')
  assert.equal(pathOfUrl('mapi://x'), '')
  assert.equal(pathOfUrl(''), '')
})

test('找：先要每个词都有，一条没有再放宽；去重；隐藏目录的不要；最多 20 份', async () => {
  const asked = []
  const rows = (mode) => (mode === 'and' ? [] : [
    { url: 'file:C:/u/Documents/a.docx', at: '2026-01-02T03:04:05', size: 2048 },
    { url: 'file:C:/u/Documents/a.docx', at: '', size: 0 },
    { url: 'file:C:/u/Documents/.cache/b.docx', at: '', size: 0 },
    ...Array.from({ length: 30 }, (_, i) => ({ url: `file:C:/u/Documents/n${i}.txt`, at: '', size: 1 })),
  ])
  const run = async (sql) => { asked.push(sql); return rows(sql.includes(' AND "') ? 'and' : 'or') }
  const got = await findFiles({ query: '元旦 通知', scopes: ['C:\\u\\Documents', 'C:\\u\\Documents'], run, platform: 'win32' })
  assert.equal(got.ok, true)
  assert.equal(got.loose, true)
  assert.equal(asked.length, 2)
  assert.equal(got.files.length, 20)
  assert.deepEqual(got.files[0], { path: 'C:\\u\\Documents\\a.docx', at: '2026-01-02T03:04:05', size: 2048 })
  assert.ok(!got.files.some((one) => one.path.includes('.cache')))
  assert.deepEqual(await findFiles({ query: 'x', scopes: [], run, platform: 'win32' }), { ok: false, error: 'noScope' })
  assert.deepEqual(await findFiles({ query: '  ', scopes: ['C:\\u'], run, platform: 'win32' }), { ok: false, error: 'noTerms' })
  assert.deepEqual(await findFiles({ query: 'x', scopes: ['C:\\u'], run, platform: 'darwin' }), { ok: false, error: 'unsupported' })
  const broken = await findFiles({ query: 'x', scopes: ['C:\\u'], run: async () => { throw new Error('WSearch off') }, platform: 'win32' })
  assert.equal(broken.ok, false)
  assert.equal(broken.error, 'index')
})

test('按内容没搜到：范围里按文件名再找一遍，名字带词的那份在结果里（还没进索引的文件也在）', async () => {
  const dir = scratch()
  writeFileSync(join(dir, '元旦通知.docx'), 'x')
  writeFileSync(join(dir, '年终总结.txt'), 'x')
  const asked = []
  const got = await findFiles({
    query: '元旦 通知',
    scopes: [dir],
    run: async (sql) => { asked.push(sql); return [] },
    platform: 'win32',
  })
  assert.equal(got.ok, true)
  assert.equal(got.byName, true)
  assert.equal(got.files.length, 1)
  assert.equal(got.files[0].path, join(dir, '元旦通知.docx'))
  assert.ok(!got.files.some((one) => one.path.endsWith('年终总结.txt')), '名字不含词的不给')
  assert.equal(asked.length, 2, '按内容找两遍（全都都没有）才按文件名找')
})

test('按文件名找：给了类型就只要那一类', async () => {
  const dir = scratch()
  writeFileSync(join(dir, '元旦通知.docx'), 'x')
  writeFileSync(join(dir, '元旦通知.txt'), 'x')
  const got = await findFiles({ query: '元旦', scopes: [dir], kind: 'word', run: async () => [], platform: 'win32' })
  assert.equal(got.ok, true)
  assert.equal(got.files.length, 1)
  assert.ok(got.files[0].path.endsWith('.docx'), got.files[0].path)
})

test('撤销过的（排除名单）：按内容、按文件名找都不返回它下面的；范围本身就是撤销的整个不找', async () => {
  const dir = scratch() // 当「桌面」
  const rec = join(dir, '录音稿')
  mkdirSync(rec, { recursive: true })
  writeFileSync(join(rec, '元旦通知.docx'), 'x')
  writeFileSync(join(dir, '元旦通知.txt'), 'x')
  const url = (path) => `file:${path.replace(/\\/g, '/')}`
  // 按内容：索引给的行里有撤销的那份，滤掉
  const rows = [
    { url: url(join(rec, '元旦通知.docx')), at: '', size: 1 },
    { url: url(join(dir, '元旦通知.txt')), at: '', size: 1 },
  ]
  const got = await findFiles({ query: '元旦', scopes: [dir], exclude: [rec], run: async () => rows, platform: 'win32' })
  assert.equal(got.ok, true)
  assert.deepEqual(got.files.map((one) => one.path), [join(dir, '元旦通知.txt')], '撤销的那份不给')
  // 按文件名补找：不进撤销的那个子文件夹
  const noHit = await findFiles({ query: '元旦', scopes: [dir], exclude: [rec], run: async () => [], platform: 'win32' })
  assert.equal(noHit.byName, true)
  assert.deepEqual(noHit.files.map((one) => one.path), [join(dir, '元旦通知.txt')], '按文件名找到的也不给撤销的那份')
  // 范围本身就是撤销的那个（撤销了整个「桌面」）：整个不找
  const none = await findFiles({ query: '元旦', scopes: [dir], exclude: [dir], run: async () => rows, platform: 'win32' })
  assert.deepEqual(none, { ok: false, error: 'noScope' })
})

test('find_files 工具：撤销名单（excluded 回调）传给 find；不传时照旧', async () => {
  const seen = []
  const tool = createFindTool({
    scopes: () => ['C:\\u\\Documents'],
    excluded: () => ['C:\\u\\Documents\\录音稿'],
    find: async (args) => { seen.push(args); return { ok: true, files: [] } },
  })
  await tool.call('desk', 'find_files', { query: '元旦' })
  assert.deepEqual(seen[0].exclude, ['C:\\u\\Documents\\录音稿'], '排除名单传到底下的 find')
  const plain = createFindTool({ scopes: () => ['C:\\u'], find: async (args) => { seen.push(args); return { ok: true, files: [] } } })
  await plain.call('desk', 'find_files', { query: '元旦' })
  assert.deepEqual(seen[1].exclude, [], '不传时是空名单（照旧）')
})

test('按文件名找到的：工具回的话说明是按文件名找到的；一样都没有时说按内容、按文件名都找过', async () => {
  const tool = createFindTool({
    scopes: () => ['C:\\u\\Documents'],
    find: async ({ query }) => (query === '没有'
      ? { ok: true, loose: false, files: [] }
      : { ok: true, loose: false, byName: true, files: [{ path: 'C:\\u\\Documents\\元旦通知.docx', at: '2026-01-02T03:04:05', size: 2048 }] }),
  })
  const said = await tool.call('desk', 'find_files', { query: '元旦' })
  assert.ok(said.text.startsWith(t('findFiles.foundByName', { count: 1 })), said.text)
  assert.ok(said.text.includes('C:\\u\\Documents\\元旦通知.docx'), said.text)
  const none = await tool.call('desk', 'find_files', { query: '没有' })
  assert.ok(none.text.includes(t('findFiles.noneHint')), none.text)
})

test('给模型的话：没找到时照工具那句转告，不许说「你电脑里没有这个文件」；也别一没找到就弹选文件夹的框', () => {
  const tool = createFindTool({ scopes: () => ['C:\\u'], find: async () => ({ ok: true, files: [] }) })
  const desc = tool.tools()[0].description
  assert.ok(desc.includes('你电脑里没有这个文件'), desc)
  assert.ok(desc.includes('ask_folder'), '要说清什么时候才调 ask_folder')
  assert.ok(desc.includes('拖'), '要给出「直接拖给我」这条路')
})

test('范围：没存过用默认三个；存过（哪怕全删光）照存的；加的要是文件夹、已经盖住的不重复；最多 12 个；别的字段不动', () => {
  const dir = scratch()
  const file = join(dir, 'ability.json')
  writeFileSync(file, JSON.stringify({ tools: { localNet: true } }))
  const a = join(dir, 'a')
  mkdirSync(join(a, 'sub'), { recursive: true })
  const defaults = [join(dir, 'Documents'), join(dir, 'Desktop')]
  assert.deepEqual(loadFindScopes(file, defaults), defaults)
  assert.equal(addFindScope(file, a, defaults).ok, true)
  assert.deepEqual(loadFindScopes(file, defaults), [...defaults, a])
  assert.deepEqual(addFindScope(file, join(a, 'sub'), defaults).list, [...defaults, a], '盖住了的不重复加')
  assert.equal(addFindScope(file, join(a, 'nope'), defaults).why, 'findScope.notFolder')
  removeFindScope(file, defaults[0], defaults)
  removeFindScope(file, defaults[1], defaults)
  removeFindScope(file, a, defaults)
  assert.deepEqual(loadFindScopes(file, defaults), [], '全删光了就是空的，不回到默认')
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).tools.localNet, true)
  for (let i = 0; i < SCOPES_MAX; i++) { mkdirSync(join(dir, `d${i}`)); addFindScope(file, join(dir, `d${i}`), defaults) }
  mkdirSync(join(dir, 'more'))
  assert.equal(addFindScope(file, join(dir, 'more'), defaults).why, 'findScope.tooMany')
  for (const key of ['findScope.notFolder', 'findScope.tooMany']) assert.notEqual(t(key), key)
})

test('默认三个问 Electron（文档、桌面可能在 OneDrive）；界面上的名字用「文档」「桌面」「下载」', () => {
  const places = { documents: 'D:\\OneDrive\\文档', desktop: 'C:\\Users\\a\\Desktop', downloads: 'C:\\Users\\a\\Downloads' }
  const got = defaultScopes((place) => places[place], { documents: '文档', desktop: '桌面', downloads: '下载' })
  assert.deepEqual(got.paths, Object.values(places))
  assert.deepEqual(scopeRows(got.paths, got.names).map((one) => one.name), ['文档', '桌面', '下载'])
  assert.deepEqual(scopeRows(['E:\\资料\\2026'], got.names), [{ path: 'E:\\资料\\2026', name: '2026' }])
  // Electron 问不到（用户目录被挪走、环境变量改过）：退回用户目录下的 Documents / Desktop / Downloads
  assert.deepEqual(defaultScopes(() => { throw new Error('x') }, {}, 'C:\\Users\\a').paths, ['C:\\Users\\a\\Documents', 'C:\\Users\\a\\Desktop', 'C:\\Users\\a\\Downloads'])
  assert.equal(placePath(() => '', 'desktop', 'C:\\Users\\a'), 'C:\\Users\\a\\Desktop')
  assert.equal(placePath(() => 'relative', 'nope', 'C:\\Users\\a'), '')
})

test('能力页那一行：名字 + 右边「修改范围」，第二行写现在在哪几个地方找（12-12 定的没第二行，0.5.2 改成写在哪找）；不是 Windows 不摆', () => {
  const rows = toolRows({}, { findScopes: [{ path: 'C:\\a', name: '文档' }, { path: 'C:\\b', name: '下载' }], platform: 'win32' })
  const find = rows.find((one) => one.id === 'find')
  assert.equal(find.name, t('abilities.find'))
  assert.equal(find.note, t('abilities.findWhere', { list: '文档、下载' }))
  assert.deepEqual(find.buttons, [{ id: 'find-edit', label: t('abilities.findEdit') }])
  assert.equal(find.toggle, false)
  assert.equal(toolRows({}, { findScopes: [], platform: 'win32' }).find((one) => one.id === 'find').note, t('abilities.findNoScope'))
  assert.equal(toolRows({}, { findScopes: [], platform: 'darwin' }).some((one) => one.id === 'find'), false)
  assert.equal(toolRows({}, {}).some((one) => one.id === 'find'), false, '没给范围（老调用）就不摆这一行')
})

test('find_files 工具：回候选的路径、日期、大小和找的范围；放宽了说一声；出错回 isError', async () => {
  const tool = createFindTool({
    scopes: (botId) => (botId === 'empty' ? [] : ['C:\\u\\Documents']),
    find: async ({ query, scopes, kind }) => {
      if (!scopes.length) return { ok: false, error: 'noScope' }
      if (query === '坏') return { ok: false, error: 'index' }
      if (query === '没有') return { ok: true, files: [], loose: false }
      return { ok: true, loose: kind === 'pdf', files: [{ path: 'C:\\u\\Documents\\元旦通知.docx', at: '2025-12-20T09:00:00', size: 30 * 1024 }] }
    },
  })
  assert.deepEqual(tool.tools()[0].inputSchema.required, ['query'])
  const found = await tool.call('desk', 'find_files', { query: '元旦 通知' })
  assert.equal(found.isError, undefined)
  assert.ok(found.text.includes('1. C:\\u\\Documents\\元旦通知.docx（2025-12-20，30 KB）'), found.text)
  assert.ok(found.text.includes('C:\\u\\Documents'))
  assert.ok((await tool.call('desk', 'find_files', { query: 'x', kind: 'pdf' })).text.startsWith(t('findFiles.foundLoose', { count: 1 })))
  assert.ok((await tool.call('desk', 'find_files', { query: '没有' })).text.startsWith(t('findFiles.none', { query: '没有' })))
  assert.equal((await tool.call('desk', 'find_files', { query: '坏' })).text, t('findFiles.indexDown'))
  assert.equal((await tool.call('empty', 'find_files', { query: 'x' })).text, t('findFiles.noScope'))
  assert.equal((await tool.call('desk', 'find_files', {})).isError, true)
})

test('找到的文件给完整绝对路径；一条没有就说可能还没进索引；说明里说用 present 挂成品卡', async () => {
  const tool = createFindTool({
    scopes: () => ['C:\\u\\Documents'],
    find: async () => ({ ok: true, loose: false, files: [{ path: 'D:\\资料\\元旦通知.docx', at: '2026-01-02T03:04:05', size: 2048 }] }),
  })
  assert.ok(tool.tools()[0].description.includes('present'), '要说清用哪个工具挂成品卡')
  const found = await tool.call('desk', 'find_files', { query: '元旦' })
  assert.ok(found.text.includes('D:\\资料\\元旦通知.docx'), found.text)
  assert.ok(/[A-Za-z]:\\/.test(found.text), '给的是完整路径，不是光文件名')
  const empty = createFindTool({ scopes: () => ['C:\\u\\Documents'], find: async () => ({ ok: true, loose: false, files: [] }) })
  const none = await empty.call('desk', 'find_files', { query: '元旦' })
  assert.ok(none.text.includes(t('findFiles.noneHint')), none.text)
})

test('真查 Windows 搜索索引（SIDEMATE_FIND_LIVE=1）：一秒左右回来，范围外的找不到', { skip: process.platform === 'win32' && process.env.SIDEMATE_FIND_LIVE ? false : 'set SIDEMATE_FIND_LIVE=1 on Windows' }, async () => {
  const docs = join(homedir(), 'Documents')
  const started = Date.now()
  const got = await findFiles({ query: 'the', scopes: [docs] })
  assert.equal(got.ok, true, JSON.stringify(got))
  assert.ok(Date.now() - started < 10_000)
  assert.ok(got.files.every((one) => one.path.toLowerCase().startsWith(docs.toLowerCase())))
})
