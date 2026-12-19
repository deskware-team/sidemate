// 读范围（0.5.2）：伙伴的文件类工具只能读「给了它的地方」。
// 这里测纯函数（readRoots / canRead / defaultScopeDirs）和 read_document 那道闸；dsh 插件那道闸在 bot-scope-plugin.test.mjs。
// 判路径默认会真去碰盘（防目录联接绕过要 realpath）；纯函数那几张表换成 resolve，不用真建那棵树也能判，
// 联接那一条用真目录测（用的就是默认的 realpath）。

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import test, { after } from 'node:test'
import { t } from '../../app/copy/copy.mjs'
import { READ_DENY, canRead, defaultScopeDirs, peerHomes, readRoots } from '../../app/dsh/read-scope.mjs'
import { createReadTool } from '../../app/files/read-tool.mjs'

const scratchRoots = []
after(() => {
  for (const dir of scratchRoots) { try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* Windows 上删不掉就留给系统清 */ } }
})
const scratch = (prefix) => { const dir = mkdtempSync(join(tmpdir(), prefix)); scratchRoots.push(dir); return dir }

// 不碰盘的「真实路径」：resolve 就够（穿越、大小写、分隔符都判得出；链接绕过另有真目录那条）
const flat = (p) => resolve(p)

const ROOT = 'C:\\Users\\liang\\AppData\\Local\\sidemate'
const HOME = `${ROOT}\\bots\\desk`
const WORK = `${HOME}\\files`
const INPUT = {
  workspace: WORK,
  botHome: HOME,
  sharedFiles: [`${ROOT}\\USER.md`, `${ROOT}\\bots\\AGENTS.md`, `${ROOT}\\bots\\sidemate-guide.md`],
  folders: ['D:\\项目\\合同'],
  findScopes: ['C:\\Users\\liang\\Documents'],
  appRoots: ['C:\\Program Files\\Sidemate\\resources\\app\\app\\skills', `${ROOT}\\skills`, `${ROOT}\\agents`],
  // 桌伴自己的工具在数据根里落的两处（随包 Python 的联接、office-kit 的临时输出）：读得到（模型要核对 office-kit 出的临时文件）
  toolRoots: [`${ROOT}\\runtime\\dependencies\\python`, `${ROOT}\\dsh\\office-kit\\outputs`],
  tempRoot: `${ROOT}\\temp`,
}
const DENY = ['grants.json', 'grants-once.json']
const roots = readRoots(INPUT, { real: flat })

test('必须放行：给了的地方都读得到（大小写、正斜杠、.. 折叠都认）', () => {
  const cases = [
    [`${WORK}\\周报.docx`, '工作目录里的文件'],
    [`${WORK}\\模板\\通知.docx`, '工作目录的子文件夹'],
    [`${WORK}\\received\\范本.docx`, '拖进来的文件'],
    ['D:\\项目\\合同\\2026\\采购合同.docx', '「资料」里加的文件夹'],
    ['C:\\Users\\liang\\Documents\\放假通知.docx', '检索范围里的「文档」'],
    ['c:\\USERS\\liang\\DOCUMENTS\\放假通知.docx', '同一条路径换了大小写'],
    ['C:/Users/liang/Documents/放假通知.docx', '同一条路径用正斜杠'],
    [`${HOME}\\MEMORY.md`, '自己的长期记忆'],
    [`${HOME}\\memory\\2026-12-13.md`, '每天的记录'],
    [`${HOME}\\routines\\r1\\reported.md`, '定时任务自己记的'],
    [`${HOME}\\.sidemate\\versions\\1\\周报.docx`, '留的版本（规矩里让去 ../.sidemate/versions/ 找）'],
    [`${HOME}\\.sidemate\\archive\\conversation-2026.json`, '以前的对话'],
    [`${ROOT}\\USER.md`, '共用的 USER.md'],
    [`${ROOT}\\bots\\sidemate-guide.md`, '桌伴说明（规矩里让它直接读）'],
    ['C:\\Program Files\\Sidemate\\resources\\app\\app\\skills\\sidemate-writing\\SKILL.md', '随包的技能'],
    [`${ROOT}\\skills\\自装技能\\SKILL.md`, '用户自己装的技能'],
    [`${ROOT}\\agents\\AGENTS.md`, 'dsh 的全局说明'],
    [`${ROOT}\\temp\\dsh-ab12\\中间结果.txt`, '临时目录'],
    [`${ROOT}\\runtime\\dependencies\\python\\python.exe`, '随包 Python（load_workspace_dependencies 给的就是这条联接路径）'],
    [`${ROOT}\\dsh\\office-kit\\outputs\\session-a1\\汇总.xlsx`, 'office-kit 的临时输出（重算完模型要自己拷走的那份）'],
    [`${WORK}\\..\\files\\sub\\a.txt`, '工作目录里的 .. 折叠回来'],
  ]
  for (const [path] of cases) {
    assert.equal(canRead(path, roots, { deny: DENY }), true, `${path}（${cases.find((one) => one[0] === path)[1]}）该放行`)
  }
})

test('必须拦：没给的地方一律读不到', () => {
  const cases = [
    ['C:\\Users\\liang\\Desktop\\屏幕截图.png', '桌面'],
    ['C:\\Users\\liang\\Downloads\\安装包.exe', '下载'],
    ['C:\\Users\\liang\\AppData\\Roaming\\别的程序\\settings.json', 'AppData'],
    ['C:\\Users\\liang\\.ssh\\id_rsa', '.ssh'],
    ['C:\\', '盘根本身'],
    ['C:\\Windows\\win.ini', '系统目录'],
    ['E:\\数据\\表.xlsx', '别的盘'],
    [`${WORK}\\..\\..\\..\\..\\..\\..\\Desktop\\x.txt`, '工作目录一路 .. 穿到桌面'],
    [`${HOME}\\grants.json`, '放行清单（模型不能读自己的放行记录）'],
    [`${HOME}\\grants-once.json`, '一次性放行清单'],
    [`${ROOT}\\bots\\news\\files\\a.md`, '别的伙伴的资料'],
    [`${ROOT}\\bots\\news\\MEMORY.md`, '别的伙伴的记忆'],
    [`${ROOT}\\dsh\\.credentials.yaml`, 'dsh 的家（会话日志、凭据）'],
    [`${ROOT}\\dsh\\sessions\\s1.json`, 'dsh 的会话记录'],
    [`${ROOT}\\runtime\\runtime.json`, '数据根里 runtime 下别的文件'],
    [`${ROOT}\\data\\usage.json`, '程序数据里的设置'],
  ]
  for (const [path] of cases) {
    assert.equal(canRead(path, roots, { deny: DENY }), false, `${path} 该拦`)
  }
  // 上面拦的桌面/下载：检索范围没给时才拦，这条单独看下面那张表
})

test('前缀相同不算在里面：files2 不是 files', () => {
  const one = readRoots({ workspace: 'C:\\a\\files' }, { real: flat })
  assert.equal(canRead('C:\\a\\files\\x.txt', one), true)
  assert.equal(canRead('C:\\a\\files2\\x.txt', one), false)
  assert.equal(canRead('C:\\a\\files\\..\\files2\\x.txt', one), false, '拿 .. 折出前缀相同的也不行')
})

test('检索范围：给了「文档」就读得到，清空了就读不到', () => {
  const withDocs = readRoots({ workspace: WORK, findScopes: ['C:\\Users\\liang\\Documents'] }, { real: flat })
  assert.equal(canRead('C:\\Users\\liang\\Documents\\x.docx', withDocs), true)
  const cleared = readRoots({ workspace: WORK, findScopes: [] }, { real: flat })
  assert.equal(canRead('C:\\Users\\liang\\Documents\\x.docx', cleared), false)
})

test('撤销过的（排除名单）：检索范围盖着也读不到，旁边照常；大小写、斜杠不分', () => {
  const desk = readRoots({ workspace: WORK, findScopes: ['C:\\Users\\liang\\Desktop'] }, { real: flat })
  const out = ['C:\\Users\\liang\\Desktop\\录音稿']
  assert.equal(canRead('C:\\Users\\liang\\Desktop\\录音稿\\元旦.docx', desk, { exclude: out }), false, '撤销了的：范围盖着也读不到')
  assert.equal(canRead('C:\\Users\\liang\\Desktop\\别的.docx', desk, { exclude: out }), true, '同范围别的：照常')
  assert.equal(canRead('C:\\Users\\liang\\Desktop\\录音稿2\\x.docx', desk, { exclude: out }), true, '前缀相同不算在里面')
  assert.equal(canRead('c:/users/liang/desktop/录音稿/x.docx', desk, { exclude: out }), false, '大小写、正斜杠都认')
  assert.equal(canRead('C:\\Users\\liang\\Desktop', desk, { exclude: out }), true, '范围根本身照常（扣的是它下面那个）')
})

test('根清单：去重（不分大小写、不分斜杠方向）、不是绝对路径的不要', () => {
  const out = readRoots({
    workspace: 'C:\\A\\Files',
    botHome: 'C:\\A\\Home',
    sharedFiles: ['c:/a/files', 'C:\\A\\files'],
    folders: [],
    findScopes: ['不是绝对路径'],
    appRoots: ['C:\\A\\Home\\memory'],
    tempRoot: 'C:\\A\\Home\\memory',
  }, { real: flat })
  // workspace 一条（两种写法去重）+ botHome 的五份文件三个目录；appRoots/tempRoot 给的 memory 跟 HOME_DIRS 那条重了
  assert.equal(out.length, 9, JSON.stringify(out))
  assert.deepEqual(out.map((one) => one.toLowerCase()), [
    'c:\\a\\files',
    'c:\\a\\home\\memory.md', 'c:\\a\\home\\bootstrap.md', 'c:\\a\\home\\agents.md', 'c:\\a\\home\\identity.md', 'c:\\a\\home\\folders.md',
    'c:\\a\\home\\memory', 'c:\\a\\home\\routines', 'c:\\a\\home\\.sidemate',
  ])
})

test('真实目录：走联接读出去算读到了外面（默认的 realpath 把它还原）', () => {
  const base = scratch('sidemate-read-real-')
  const work = join(base, 'files')
  mkdirSync(work, { recursive: true })
  const outside = join(base, 'outside')
  mkdirSync(outside)
  symlinkSync(outside, join(work, 'link'), 'junction')
  const one = readRoots({ workspace: work })
  assert.equal(canRead(join(work, 'x.txt'), one), true)
  assert.equal(canRead(join(work, 'link', 'x.txt'), one), false, '联接到外面：读过去算外面的')
})

test('检索范围默认三个的常见位置：用户目录下常规名 + OneDrive 目录里的那份', () => {
  const home = 'C:\\Users\\liang'
  const out = defaultScopeDirs(home, { list: () => ['Documents', 'Desktop', 'OneDrive', 'OneDrive - 公司', '别的'] })
  assert.deepEqual(out, [
    'C:\\Users\\liang\\Documents', 'C:\\Users\\liang\\Desktop', 'C:\\Users\\liang\\Downloads',
    'C:\\Users\\liang\\OneDrive\\Documents', 'C:\\Users\\liang\\OneDrive\\Desktop', 'C:\\Users\\liang\\OneDrive\\Downloads',
    'C:\\Users\\liang\\OneDrive - 公司\\Documents', 'C:\\Users\\liang\\OneDrive - 公司\\Desktop', 'C:\\Users\\liang\\OneDrive - 公司\\Downloads',
  ])
})

test('检索范围默认：用户目录列不出来，就只用常规那三个', () => {
  assert.deepEqual(
    defaultScopeDirs('C:\\Users\\liang', { list: () => { throw new Error('nope') } }),
    ['C:\\Users\\liang\\Documents', 'C:\\Users\\liang\\Desktop', 'C:\\Users\\liang\\Downloads'],
  )
})

test('read_document：给了的地方读得到，没给的拒下并说怎么给', async () => {
  const root = scratch('sidemate-readdoc-')
  const work = join(root, 'bots', 'desk', 'files')
  mkdirSync(work, { recursive: true })
  const file = join(work, '周报.docx')
  writeFileSync(file, 'x')
  const outside = join(root, '没给的文件夹')
  mkdirSync(outside)
  // 检索范围存成空的（不然默认那三个里桌面盖着临时目录，拒不了）
  writeFileSync(join(root, 'ability.json'), `${JSON.stringify({ findScopes: [] })}\n`, 'utf8')
  const tool = createReadTool({ cacheDir: join(root, 'p'), python: 'py', root, read: async () => ({ ok: true, kind: 'text', text: '本周' }) })

  const ok = await tool.call('desk', 'read_document', { path: file })
  assert.equal(ok.isError, undefined, JSON.stringify(ok))
  assert.ok(ok.text.startsWith(t('readDoc.head', { name: '周报.docx', total: 2, from: 1, to: 2 })), ok.text)

  const denied = await tool.call('desk', 'read_document', { path: join(outside, '机密.docx') })
  assert.equal(denied.isError, true)
  assert.equal(denied.text, t('readDoc.denyScope', { name: '没给的文件夹' }))

  const grants = await tool.call('desk', 'read_document', { path: join(root, 'bots', 'desk', 'grants.json') })
  assert.equal(grants.isError, true, '放行清单读不到')
})

test('read_document：「资料」里给的文件夹读得到，收回（folders.json 删了）就读不到', async () => {
  const root = scratch('sidemate-readdoc2-')
  const work = join(root, 'bots', 'desk', 'files')
  mkdirSync(work, { recursive: true })
  const given = join(root, '给的文件夹')
  mkdirSync(given)
  const file = join(given, '范文.docx')
  writeFileSync(file, 'x')
  // 检索范围存成空的（同上：默认那三个里桌面盖着临时目录）
  writeFileSync(join(root, 'ability.json'), `${JSON.stringify({ findScopes: [] })}\n`, 'utf8')
  const tool = createReadTool({ cacheDir: join(root, 'p'), python: 'py', root, read: async () => ({ ok: true, kind: 'text', text: '范文' }) })

  assert.equal((await tool.call('desk', 'read_document', { path: file })).isError, true, '还没给：读不到')
  mkdirSync(join(root, 'bots', 'desk', '.sidemate'), { recursive: true })
  writeFileSync(join(root, 'bots', 'desk', '.sidemate', 'folders.json'), `${JSON.stringify([{ path: given, at: 1 }])}\n`, 'utf8')
  assert.equal((await tool.call('desk', 'read_document', { path: file })).isError, undefined, '给了：读得到')
  rmSync(join(root, 'bots', 'desk', '.sidemate', 'folders.json'))
  assert.equal((await tool.call('desk', 'read_document', { path: file })).isError, true, '收回了：又读不到')
})

test('read_document：撤销了的（记进排除名单）检索范围盖着也读不到，旁边的照常；重新加回又读得到', async () => {
  const root = scratch('sidemate-readdoc3-')
  const work = join(root, 'bots', 'desk', 'files')
  mkdirSync(work, { recursive: true })
  const desk = join(root, '桌面')
  const rec = join(desk, '录音稿')
  mkdirSync(rec, { recursive: true })
  writeFileSync(join(rec, 'x.docx'), 'x')
  writeFileSync(join(desk, '别的.docx'), 'x')
  // 检索范围里有「桌面」（默认范围里的那三个之一）
  writeFileSync(join(root, 'ability.json'), `${JSON.stringify({ findScopes: [desk] })}\n`, 'utf8')
  const tool = createReadTool({ cacheDir: join(root, 'p'), python: 'py', root, read: async () => ({ ok: true, kind: 'text', text: 'x' }) })
  assert.equal((await tool.call('desk', 'read_document', { path: join(rec, 'x.docx') })).isError, undefined, '还没撤销（范围盖着）：读得到')
  // 撤销：removeFolder 把它记进排除名单（.sidemate\\folders-out.json）
  mkdirSync(join(root, 'bots', 'desk', '.sidemate'), { recursive: true })
  writeFileSync(join(root, 'bots', 'desk', '.sidemate', 'folders-out.json'), `${JSON.stringify([{ path: rec, at: 1 }])}\n`, 'utf8')
  const denied = await tool.call('desk', 'read_document', { path: join(rec, 'x.docx') })
  assert.equal(denied.isError, true, '撤销了：读不到')
  assert.equal(denied.text, t('readDoc.denyScope', { name: '录音稿' }))
  assert.equal((await tool.call('desk', 'read_document', { path: join(desk, '别的.docx') })).isError, undefined, '同范围别的：照常')
  rmSync(join(root, 'bots', 'desk', '.sidemate', 'folders-out.json'))
  assert.equal((await tool.call('desk', 'read_document', { path: join(rec, 'x.docx') })).isError, undefined, '重新加回（名单去了）：又读得到')
})

// 拒的时候给用户看的那句：文件夹名从路径上取（dirname 的 basename）
test('别的伙伴（12-16 用户：照 OpenClaw 能互相看）：列出 bots 里除了自己的、没删的；它的资料、记忆、规矩、对话记录读得到，放行清单和根上别的东西读不到', () => {
  const root = scratch('sidemate-peers-')
  const bots = join(root, 'bots')
  for (const id of ['desk', 'news', 'bmxw1', 'bmgone']) mkdirSync(join(bots, id, 'files'), { recursive: true })
  mkdirSync(join(bots, 'Bad Name'), { recursive: true })
  writeFileSync(join(bots, 'AGENTS.md'), 'x')
  writeFileSync(join(bots, 'bmgone', '.removed'), '{}')
  const own = join(bots, 'desk')
  const peers = peerHomes(bots, own)
  assert.deepEqual(peers.map((one) => basename(one)).sort(), ['bmxw1', 'news'], '不含自己、删掉的、不像编号的、文件')
  assert.deepEqual(peerHomes(bots, own.toUpperCase()).map((one) => basename(one)).sort(), ['bmxw1', 'news'], '自己大小写不同也认得')
  assert.deepEqual(peerHomes('', own), [])
  assert.deepEqual(peerHomes(join(root, 'nope'), own), [], 'bots 列不出来就没有')

  const roots = readRoots({ workspace: join(own, 'files'), botHome: own, peers })
  const news = join(bots, 'news')
  for (const p of [join(news, 'files', '早报.docx'), join(news, 'MEMORY.md'), join(news, 'memory', 'a.md'), join(news, '.sidemate', 'archive', 'x.json'), join(news, 'AGENTS.md'), join(news, 'IDENTITY.md')]) {
    assert.equal(canRead(p, roots, { deny: READ_DENY }), true, p)
  }
  for (const p of [join(news, 'grants.json'), join(news, 'GRANTS-once.json'), join(news, 'secret.txt'), join(bots, 'bmgone', 'files', 'a.md'), bots]) {
    assert.equal(canRead(p, roots, { deny: READ_DENY }), false, p)
  }
  assert.equal(canRead(join(news, 'MEMORY.md'), readRoots({ workspace: join(own, 'files'), botHome: own }), { deny: READ_DENY }), false, '不给 peers 就跟以前一样读不到')
})

test('文件夹名：取最上面那层，盘根取整条', () => {
  assert.equal(basename(dirname('C:\\Users\\liang\\Documents\\x.docx')), 'Documents')
  assert.equal(basename(dirname('C:\\Users\\liang\\.ssh\\id_rsa')), '.ssh')
})
