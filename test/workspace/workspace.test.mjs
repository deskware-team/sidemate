import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import test, { after } from 'node:test'
import { measure } from '../../build/lines.mjs'
import * as workspaceModule from '../../app/workspace/index.mjs'
import {
  MATERIAL_EXTENSIONS, clearWorkspace, copyMaterials, listFiles,
  prepareTask,
  snapshotWorkspace,
} from '../../app/workspace/index.mjs'
import { jpegBytes, pngBytes, webpBytes } from './image-bytes.mjs'

const roots = []
const now = new Date(2026, 10, 4)

function scratch(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  roots.push(dir)
  return dir
}

function write(path, text) {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, text)
  return path
}

// 图：手搓的文件头（宽高写在里头），不写假的扩展名
function writeImage(path, bytes) {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, bytes)
  return path
}

after(() => {
  for (const dir of roots) { try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* Windows 上进程刚收掉还占着文件：删不掉就留给系统清 */ } }
})

test('a task gets its own folder under tasks, and the products stay in its root', () => {
  const root = scratch('sidemate-root-')
  const folder = join(root, '用户 的文件夹')
  const source = write(join(folder, '上周 周报.docx'), '范本')
  write(join(folder, '子目录', '里面.md'), '里面')
  const dropped = prepareTask({ paths: [folder], prompt: '汇成本周周报后面这些不要了', root, now })
  assert.equal(dropped.kind, 'folder')
  assert.equal(dropped.sourceDir, folder)
  assert.notEqual(dropped.workspace, folder)
  // 任务文件夹的名字：年月日时分 + 两位随机数（14 位数字），在 tasks\ 下面
  assert.equal(dirname(dropped.workspace), join(root, 'tasks'))
  assert.equal(/^\d{14}$/.test(basename(dropped.workspace)), true)
  // 用户给的文件副本在任务文件夹的 received\ 里
  assert.equal(readFileSync(dropped.copied[0].to, 'utf8'), '范本')
  assert.equal(dropped.copied[0].to.startsWith(join(dropped.workspace, 'received')), true)
  // 子文件夹整棵照拷（12-15 起不再只收第一层）
  assert.equal(readFileSync(join(dropped.workspace, 'received', '子目录', '里面.md'), 'utf8'), '里面')
  // 成品就写在任务文件夹根目录：桌伴不再往别处拷一份
  const product = write(join(dropped.workspace, '本周周报.docx'), '新的')
  assert.equal(readFileSync(product, 'utf8'), '新的')
  assert.equal(readFileSync(source, 'utf8'), '范本')
  assert.equal(existsSync(join(folder, '本周周报.docx')), false)

  const file = write(join(root, '桌面', '一份 材料.txt'), '只有这份')
  const files = prepareTask({ paths: [file], prompt: '看一眼', root, now })
  assert.equal(files.kind, 'files')
  assert.notEqual(files.workspace, join(root, '桌面'))
  assert.equal(files.copied[0].to.startsWith(join(files.workspace, 'received')), true)
  assert.equal(existsSync(join(root, '桌面', '整理好的.txt')), false)

  // 什么都没拖、只说了一句话：也是一个任务，在 tasks\ 下有自己的文件夹，两句话两个文件夹
  const chat = prepareTask({ paths: [], prompt: '随便说说', root, now })
  const again = prepareTask({ paths: [], prompt: '随便说说', root, now })
  assert.equal(chat.kind, 'files')
  assert.notEqual(chat.workspace, again.workspace)
  assert.equal(dirname(chat.workspace), join(root, 'tasks'))
  assert.equal(/^\d{14}$/.test(basename(chat.workspace)), true)
  assert.equal(/^\d{14}$/.test(basename(again.workspace)), true)
})

test('chinese names, spaces, and a long path all copy', () => {
  const root = scratch('sidemate-long-')
  let dir = join(root, '我的 材料')
  for (let i = 0; i < 6; i += 1) dir = join(dir, `第${i}层 很长的目录`)
  const name = `${'周'.repeat(40)} 报.docx`
  const source = write(join(dir, name), '长路径正文')
  const task = prepareTask({ paths: [source], prompt: '你好 世界', root, now })
  assert.equal(task.copied.length, 1)
  assert.equal(task.copied[0].to.endsWith(name), true)
  assert.equal(readFileSync(task.copied[0].to, 'utf8'), '长路径正文')
  // 原件只拷副本，不再算指纹盯着它
  assert.equal('sha256' in task.copied[0], false)
  assert.equal('originals' in task, false)
  assert.equal(task.workspace.startsWith(join(root, 'tasks')), true)
  assert.equal(/^\d{14}$/.test(basename(task.workspace)), true)
  // 用户给的副本在任务文件夹的 received\ 里
  assert.equal(task.copied[0].to.startsWith(join(task.workspace, 'received')), true)
})

test('copy takes every type and the subfolders, and only skips env and links', (t) => {
  const root = scratch('sidemate-copy-')
  const folder = join(root, '材料')
  write(join(folder, '笔记.MD'), '正文')
  write(join(folder, '.env'), 'DSH_HOME=/tmp/nope')
  writeImage(join(folder, '照片.png'), pngBytes(100, 100))
  write(join(folder, '程序.exe'), 'exe')
  write(join(folder, '空.txt'), '')
  write(join(folder, '子目录', '里面.docx'), '也拷')
  const outside = write(join(root, '外面.docx'), '链接目标-不该出现')
  const linkPath = join(folder, '联接.docx')
  const linked = tryLink(t, outside, linkPath)
  const task = prepareTask({ paths: [folder], prompt: '汇成/本周:周报', root, now })
  const names = task.copied.map(item => item.to.split(/[/\\]/).pop()).sort()
  // 12-15 审：不做输入限制——不认的类型（.exe）照拷，子文件夹整棵拷进 received\子目录\（记成一条 dir）
  assert.deepEqual(names, ['照片.png', '空.txt', '程序.exe', '笔记.MD', '子目录'].sort())
  const sub = task.copied.find((item) => item.dir === true)
  assert.equal(basename(sub.to), '子目录')
  assert.equal(sub.count, 1)
  assert.equal(readFileSync(join(task.workspace, 'received', '子目录', '里面.docx'), 'utf8'), '也拷')
  assert.equal(/^\d{14}$/.test(basename(task.workspace)), true)
  assert.equal(task.skipped.some(item => item.reason === 'env-file'), true)
  if (linked) assert.equal(task.skipped.some(item => item.reason === 'link'), true)
  // 不再有 wrong-type、subfolder 这两种记录
  assert.equal(task.skipped.some(item => item.reason === 'wrong-type'), false)
  assert.equal(task.skipped.some(item => item.reason === 'subfolder'), false)
  assert.equal(task.skipped.some(item => item.reason === 'not-a-file'), false)
  assert.deepEqual(task.skipped.map(item => item.reason).sort(), linked ? ['env-file', 'link'] : ['env-file'])
  assert.equal(readFileSync(outside, 'utf8'), '链接目标-不该出现')
  if (linked) {
    const again = prepareTask({ paths: [linkPath], prompt: '链接', root, now })
    assert.equal(again.copied.length, 0)
    assert.equal(again.skipped[0].reason, 'link')
  }
})

test('materials include images, and images of other kinds (gif) are copied too', () => {
  assert.deepEqual(MATERIAL_EXTENSIONS.slice(-4), ['.png', '.jpg', '.jpeg', '.webp'])
  const root = scratch('sidemate-img-')
  const folder = join(root, '材料')
  writeImage(join(folder, '截图.png'), pngBytes(100, 100))
  writeImage(join(folder, '照片.JPG'), jpegBytes(800, 600))
  writeImage(join(folder, '样张.webp'), webpBytes(800, 600))
  write(join(folder, '动画.gif'), 'gif')
  const task = prepareTask({ paths: [folder], prompt: '图', root, now })
  // MATERIAL_EXTENSIONS 只管预览窗左栏认哪些算材料，拷进工作区不看它
  assert.deepEqual(task.copied.map(item => basename(item.to)).sort(), ['动画.gif', '截图.png', '样张.webp', '照片.JPG'].sort())
  assert.deepEqual(task.skipped, [])
})

test('copyMaterials adds files to a working workspace under the same rules', () => {
  const root = scratch('sidemate-more-')
  const ws = join(root, 'tasks', '202611040000')
  write(join(ws, '甲.md'), '已经在工作区里')
  const image = writeImage(join(root, '贴的图-1.png'), pngBytes(100, 100))
  const zip = write(join(root, '资料包.zip'), 'x')
  const more = copyMaterials({ workspace: ws, paths: [image, zip] })
  // 不认的类型（.zip）也照拷
  assert.deepEqual(more.copied.map(item => [basename(item.from), basename(item.to)]), [['贴的图-1.png', '贴的图-1.png'], ['资料包.zip', '资料包.zip']])
  assert.deepEqual(more.skipped, [])
  // 副本拷进任务文件夹的 received\ 里
  assert.equal(readFileSync(join(ws, 'received', '贴的图-1.png')).length, pngBytes(100, 100).length)
  assert.equal(readFileSync(join(ws, 'received', '资料包.zip'), 'utf8'), 'x')
  assert.equal(existsSync(join(ws, '资料包.zip')), false)
  // 同名不覆盖：带序号另存
  writeImage(join(root, '贴的图-1.png'), pngBytes(120, 120))
  const again = copyMaterials({ workspace: ws, paths: [join(root, '贴的图-1.png')] })
  assert.equal(basename(again.copied[0].to), '贴的图-1-2.png')
})

test('老格式（.doc .wps .xls .ppt）也收下：模型自己转成新格式再读', () => {
  const root = scratch('sidemate-old-')
  const folder = join(root, '材料')
  write(join(folder, '周报.doc'), '老')
  write(join(folder, '表.wps'), '老')
  write(join(folder, '数.xls'), '老')
  write(join(folder, '讲.ppt'), '老')
  const task = prepareTask({ paths: [folder], prompt: '看看', root, now })
  assert.deepEqual(task.copied.map(item => basename(item.to)).sort(), ['周报.doc', '数.xls', '表.wps', '讲.ppt'])
  // 拷进去那会儿原件的样子记下了（大小、修改时间）：以后靠它认出这份改过了
  assert.match(task.copied[0].stamp, /^\d+:\d+(\.\d+)?$/)
})

test('原件改过了：重新拷到同一个位置，名字不变', () => {
  const root = scratch('sidemate-again-')
  const ws = join(root, 'tasks', '202611040000')
  const source = write(join(root, '周报.docx'), '第一版')
  const first = copyMaterials({ workspace: ws, paths: [source] })
  assert.equal(readFileSync(first.copied[0].to, 'utf8'), '第一版')
  write(join(root, '周报.docx'), '第二版，改过了')
  const again = copyMaterials({ workspace: ws, paths: [source], targets: new Map([[resolve(source), first.copied[0].to]]) })
  assert.equal(again.copied[0].to, first.copied[0].to, '还是同一个位置')
  assert.equal(readFileSync(first.copied[0].to, 'utf8'), '第二版，改过了')
  assert.equal(existsSync(join(ws, 'received', '周报-2.docx')), false, '名字不变')
})

test('no size cap: a file over 32 MB and a batch over the old caps are all copied', () => {
  // 12-15 审：不做输入限制，MAX_FILE_BYTES / MAX_TOTAL_BYTES 删了，老的 maxFileBytes / maxTotalBytes 传了也不管
  assert.equal('MAX_FILE_BYTES' in workspaceModule, false)
  assert.equal('MAX_TOTAL_BYTES' in workspaceModule, false)
  assert.equal(existsSync(new URL('../../app/workspace/image-size.mjs', import.meta.url)), false, 'image-size 模块删了')
  const root = scratch('sidemate-cap-')
  const folder = join(root, '材料')
  const small = write(join(folder, 'a.txt'), '12345678')
  const also = write(join(folder, 'b.txt'), 'abcdefgh')
  const huge = write(join(folder, 'c.txt'), '123456789')
  const capped = prepareTask({ paths: [folder], prompt: '上限', root, now, maxFileBytes: 8, maxTotalBytes: 12 })
  assert.deepEqual(capped.copied.map(item => item.from).sort(), [small, also, huge].sort())
  assert.deepEqual(capped.skipped, [])
  // 真超过 32 MB 的一份（原来的单份上限），还是个不认的类型：照拷
  const big = join(root, '录像-33MB.mkv')
  writeFileSync(big, Buffer.alloc(32 * 1024 * 1024 + 1, 7))
  const task = prepareTask({ paths: [big, small], prompt: '大文件', root, now })
  assert.deepEqual(task.copied.map(item => basename(item.to)).sort(), ['a.txt', '录像-33MB.mkv'].sort())
  assert.deepEqual(task.skipped, [])
  const copy = join(task.workspace, 'received', '录像-33MB.mkv')
  assert.equal(readFileSync(copy).length, 32 * 1024 * 1024 + 1)
  // 不留在 tmp 里占地方
  unlinkSync(copy)
  unlinkSync(big)
})

test('a dropped folder copies its subfolders as whole trees into received\\<subfolder>\\, a folder dropped with files too', (t) => {
  const root = scratch('sidemate-tree-')
  const folder = join(root, '部门资料')
  write(join(folder, '甲.md'), '甲')
  write(join(folder, '2025归档', '乙.docx'), '乙')
  write(join(folder, '2025归档', '更早', '丙.xlsx'), '丙')
  write(join(folder, '2025归档', '更早', '压缩包.zip'), 'z')
  write(join(folder, '2025归档', '~$乙.docx'), 'word 开着')
  write(join(folder, '2025归档', '.env'), 'KEY=1')
  mkdirSync(join(folder, '空的'), { recursive: true })
  const outside = write(join(root, '外面.docx'), '链接目标')
  const linked = tryLink(t, outside, join(folder, '2025归档', '链接.docx'))
  // 目录联接（普通用户也建得了）：指到外面的文件夹，不顺着拷进去
  const outsideDir = join(root, '外面的文件夹')
  write(join(outsideDir, '别拷.md'), '外面')
  const joined = process.platform === 'win32' && tryLink(t, outsideDir, join(folder, '2025归档', '联接'), 'junction')
  const task = prepareTask({ paths: [folder], prompt: '列个清单', root, now })
  const received = join(task.workspace, 'received')
  assert.equal(task.kind, 'folder')
  assert.equal(readFileSync(join(received, '甲.md'), 'utf8'), '甲')
  assert.equal(readFileSync(join(received, '2025归档', '乙.docx'), 'utf8'), '乙')
  assert.equal(readFileSync(join(received, '2025归档', '更早', '丙.xlsx'), 'utf8'), '丙')
  assert.equal(readFileSync(join(received, '2025归档', '更早', '压缩包.zip'), 'utf8'), 'z')
  assert.equal(existsSync(join(received, '空的')), true, '空的子文件夹也建出来')
  // 子文件夹里的也是同一套规矩：临时文件不拷也不报，.env、链接不拷、记下来
  assert.equal(existsSync(join(received, '2025归档', '~$乙.docx')), false)
  assert.equal(existsSync(join(received, '2025归档', '.env')), false)
  assert.equal(existsSync(join(received, '2025归档', '链接.docx')), false)
  assert.equal(existsSync(join(received, '2025归档', '联接')), false)
  assert.deepEqual(
    task.skipped.map(item => [basename(item.path), item.reason]).sort(),
    [['.env', 'env-file'], ...(linked ? [['链接.docx', 'link']] : []), ...(joined ? [['联接', 'link']] : [])].sort(),
  )
  // 每一样副本都记着原件在哪儿（以后认得出改没改过）：子文件夹整个记成一条（dir），小签、「拷过了没有」照这一条认
  const pairs = task.copied.map(item => [item.from, item.to, item.dir === true]).sort((a, b) => a[0].localeCompare(b[0]))
  assert.deepEqual(pairs, [
    [join(folder, '2025归档'), join(received, '2025归档'), true],
    [join(folder, '甲.md'), join(received, '甲.md'), false],
    [join(folder, '空的'), join(received, '空的'), true],
  ].sort((a, b) => a[0].localeCompare(b[0])))
  assert.equal(task.copied.find(item => item.dir && basename(item.to) === '2025归档').count, 3)
  for (const item of task.copied) assert.match(item.stamp, /^\d+:\d+(\.\d+)?$/)
  // 文件夹跟文件一起拖：文件夹整棵拷进 received\<文件夹名>\，跟已有的重名加 -2
  const note = write(join(root, '备注.txt'), '备注')
  const mixed = prepareTask({ paths: [folder, note], prompt: '一起', root, now })
  const got = join(mixed.workspace, 'received')
  assert.equal(mixed.kind, 'files')
  assert.equal(readFileSync(join(got, '备注.txt'), 'utf8'), '备注')
  assert.equal(readFileSync(join(got, '部门资料', '甲.md'), 'utf8'), '甲')
  assert.equal(readFileSync(join(got, '部门资料', '2025归档', '更早', '丙.xlsx'), 'utf8'), '丙')
  const ws = join(root, 'tasks', '202611040000')
  mkdirSync(join(ws, 'received', '部门资料'), { recursive: true })
  const more = copyMaterials({ workspace: ws, paths: [folder] })
  assert.equal(readFileSync(join(ws, 'received', '部门资料-2', '2025归档', '乙.docx'), 'utf8'), '乙')
  assert.ok(more.copied.some(item => item.dir === true && item.to === join(ws, 'received', '部门资料-2')))
})

test('two sources with the same name get a number', () => {
  const root = scratch('sidemate-name-')
  const first = write(join(root, '甲', '周报.docx'), '甲')
  const second = write(join(root, '乙', '周报.docx'), '乙')
  const task = prepareTask({ paths: [first, second], prompt: '两份', root, now })
  const names = task.copied.map(item => item.to.split(/[/\\]/).pop()).sort()
  assert.deepEqual(names, ['周报-2.docx', '周报.docx'])
})

test('the files the model wrote are what the user gets: nothing is copied anywhere else', () => {
  const root = scratch('sidemate-hash-')
  const folder = join(root, '材料')
  const source = write(join(folder, '原件.txt'), '原文')
  write(join(folder, '另一份.txt'), '也是')
  const task = prepareTask({ paths: [folder], prompt: '核', root, now })
  const product = write(join(task.workspace, '结果.txt'), '新')
  writeFileSync(source, '改了')
  assert.equal(readFileSync(product, 'utf8'), '新')
  assert.equal(readFileSync(source, 'utf8'), '改了', '原件不归桌伴管')
})

test('editing a copy is not a new output, and a link is not exported', (t) => {
  const root = scratch('sidemate-edit-')
  const source = write(join(root, '材料.txt'), '原文')
  const task = prepareTask({ paths: [source], prompt: '改副本', root, now })
  writeFileSync(task.copied[0].to, '副本改了')
  const outside = write(join(root, '别放.docx'), '别动')
  const linked = tryLink(t, outside, join(task.workspace, '指向.docx'))
  write(join(task.workspace, '真产出.docx'), '新文件')
  assert.equal(readFileSync(source, 'utf8'), '原文')
  if (linked) assert.equal(readFileSync(outside, 'utf8'), '别动')
})

test('cleanup keeps the products, clears the copies, and keeps the conversation', (t) => {
  const root = scratch('sidemate-clear-')
  const source = write(join(root, '用户', '原件.txt'), '留着')
  const task = prepareTask({ paths: [source], prompt: '清', root, now })
  write(join(task.workspace, '一层', '二层.txt'), '删')
  const outside = write(join(root, '链接目标.txt'), '不能删')
  const linked = tryLink(t, outside, join(task.workspace, '链出去.txt'))
  // 成品在根目录：留着
  write(join(task.workspace, '留下.txt'), '产出')
  // 过程目录里的对话记录：留着
  write(join(task.workspace, '.sidemate', 'conversation.json'), '{}')
  write(join(task.workspace, '.sidemate', '临时.txt'), 'x')
  // 每轮成品早先的版本：留着（旧卡片打开的是它）
  write(join(task.workspace, '.sidemate', 'versions', '1', '说明.md'), '第一版')
  clearWorkspace(task.workspace, root)
  assert.equal(readFileSync(join(task.workspace, '.sidemate', 'versions', '1', '说明.md'), 'utf8'), '第一版')
  assert.equal(existsSync(join(task.workspace, '一层')), false)
  if (linked) assert.equal(existsSync(join(task.workspace, '链出去.txt')), false)
  assert.equal(readFileSync(outside, 'utf8'), '不能删')
  assert.equal(readFileSync(join(task.workspace, '留下.txt'), 'utf8'), '产出')
  // 用户给的副本清掉
  assert.equal(existsSync(join(task.workspace, 'received')), false)
  // 对话记录留着，别的过程文件清掉
  assert.equal(readFileSync(join(task.workspace, '.sidemate', 'conversation.json'), 'utf8'), '{}')
  assert.equal(existsSync(join(task.workspace, '.sidemate', '临时.txt')), false)
  assert.equal(readFileSync(source, 'utf8'), '留着')
  clearWorkspace(task.workspace, root)
  assert.equal(existsSync(task.workspace), true)

  // 只说了一句话的任务：根目录里的文件是成品，留着；文件夹也留着（历史里那条还指着它，从历史打开还能接着聊）
  const empty = prepareTask({ paths: [], prompt: '聊两句', root, now })
  write(join(empty.workspace, '临时.txt'), 'x')
  clearWorkspace(empty.workspace, root)
  assert.equal(existsSync(empty.workspace), true)
  assert.deepEqual(readdirSync(empty.workspace), ['临时.txt'])
  clearWorkspace(join(root, 'tasks', '还没有'), root)

  const user = scratch('sidemate-user-')
  write(join(user, '我的.txt'), '我的')
  assert.throws(() => clearWorkspace(user, root), /can only clear desk workspaces/)
  assert.throws(() => clearWorkspace(join(root, '别处', '没有'), root), /can only clear desk workspaces/)
  assert.equal(readFileSync(join(user, '我的.txt'), 'utf8'), '我的')
})

test('an empty task folder stays, and a second task gets a number', () => {
  const root = scratch('sidemate-seq-')
  const source = write(join(root, 'a.txt'), 'a')
  const first = prepareTask({ paths: [source], prompt: '同一个', root, now })
  const second = prepareTask({ paths: [source], prompt: '同一个', root, now })
  // 同一个任务不会跟别的一个撞文件夹：名字后两位是摇出来的
  assert.notEqual(second.workspace, first.workspace)
  assert.equal(/^\d{14}$/.test(basename(first.workspace)), true)
  assert.equal(/^\d{14}$/.test(basename(second.workspace)), true)
  clearWorkspace(first.workspace, root)
  assert.equal(existsSync(first.workspace), true)
  const blank = prepareTask({ paths: [source], prompt: '   ???   ', root, now })
  assert.equal(/^\d{14}$/.test(basename(blank.workspace)), true)
})

// 同一天说两次「总结一下这个文件」：前一个只在对话里回答、收拾过了，后一个不能拿到同一个文件夹
test('same-day tasks with the same opening never share a folder, even after the first is cleared', () => {
  const root = scratch('sidemate-same-day-')
  const one = write(join(root, '甲.md'), '甲')
  const two = write(join(root, '乙.md'), '乙')
  const first = prepareTask({ paths: [one], prompt: '总结一下这个文件', root, now: new Date(2026, 10, 15, 9, 0, 5) })
  clearWorkspace(first.workspace, root)
  const second = prepareTask({ paths: [two], prompt: '总结一下这个文件', root, now: new Date(2026, 10, 15, 9, 0, 5) })
  assert.notEqual(second.workspace, first.workspace)
  // 前一个的文件夹哪怕被人删了，晚一点开的同名任务也拿不到它的名字：名字里带着时分秒
  // （已经清空了，用 rmdirSync 删：Node 24 在 Windows 上拿 rmSync 直接删某些中文名的文件夹会把进程崩掉）
  rmdirSync(first.workspace)
  const third = prepareTask({ paths: [two], prompt: '总结一下这个文件', root, now: new Date(2026, 10, 15, 14, 30, 0) })
  assert.notEqual(third.workspace, first.workspace)
  assert.equal(/^\d{14}$/.test(basename(first.workspace)), true)
  assert.equal(basename(first.workspace).startsWith('202611150900'), true)
  assert.equal(/^\d{14}$/.test(basename(third.workspace)), true)
  assert.equal(basename(third.workspace).startsWith('202611151430'), true)
})

test('a directory junction is not a workspace and is not copied', { skip: process.platform !== 'win32' }, () => {
  const root = scratch('sidemate-junction-')
  const real = join(root, '真文件夹')
  write(join(real, '原件.txt'), '原件')
  const link = join(root, '联接')
  symlinkSync(real, link, 'junction')
  const task = prepareTask({ paths: [link], prompt: '联接', root, now })
  assert.equal(task.kind, 'files')
  assert.equal(task.copied.length, 0)
  assert.equal(task.skipped[0].reason, 'link')
  assert.equal(readFileSync(join(real, '原件.txt'), 'utf8'), '原件')
})

// 扫出来的是模型动过的文件：received\（用户给的副本）、.sidemate\（过程文件）、锁文件都不算
test('the file scan leaves out the copies, the process files, and the lock files', () => {
  const root = scratch('sidemate-scan-')
  const source = write(join(root, '材料.txt'), '原文')
  const task = prepareTask({ paths: [source], prompt: '扫', root, now })
  write(join(task.workspace, '本周周报.docx'), '真的产出')
  write(join(task.workspace, '~$本周周报.docx'), 'word 开着')
  write(join(task.workspace, '.~本周周报.docx'), 'wps 开着')
  write(join(task.workspace, '.sidemate', '过程.txt'), '过程')
  const names = listFiles(task.workspace).map((one) => basename(one)).sort()
  assert.deepEqual(names, ['本周周报.docx'])
  // 快照也一样：根目录下的成品看得见，received\ 和过程目录看不见
  const seen = snapshotWorkspace(task.workspace)
  assert.equal(seen.some((rel) => rel.includes('received')), false)
  assert.equal(seen.some((rel) => rel.includes('.sidemate')), false)
  assert.equal(seen.some((rel) => rel.includes('~$')), false)
})

test('word and wps temp files are not copied, and not reported either', () => {
  const root = scratch('sidemate-temp-')
  const folder = join(root, '材料夹')
  write(join(folder, '~$临时.docx'), 'word-temp')
  write(join(folder, '.~临时.docx'), 'wps-temp')
  write(join(folder, '要点.md'), '正文')
  const task = prepareTask({ paths: [folder], prompt: '整理材料', root, now })
  assert.deepEqual(task.copied.map(item => item.to.split(/[/\\]/).pop()), ['要点.md'])
  // 12-15 起临时文件跳过但不报（不进 skipped）
  assert.equal(task.skipped.filter(item => item.reason === 'temp-file').length, 0)
  assert.deepEqual(task.skipped, [])
})

test('workspace does not remove a tree in one call and each file stays within the per-file limit', () => {
  const source = readFileSync(new URL('../../app/workspace/index.mjs', import.meta.url), 'utf8')
  assert.equal(/\brmSync\b/.test(source), false)
  const result = measure(['app/workspace'])
  assert.deepEqual(result.errors, [])
})

test('an original that cannot be read (locked or no permission) is skipped as unreadable, the rest are copied', () => {
  const root = scratch('sidemate-locked-')
  const folder = join(root, '材料')
  const locked = write(join(folder, '锁着.docx'), '打不开')
  write(join(folder, '能读.md'), '正文')
  const deny = process.platform === 'win32'
    ? spawnSync('icacls', [locked, '/deny', '*S-1-1-0:(RD)'], { windowsHide: true }).status === 0
    : (chmodSync(locked, 0), true)
  assert.ok(deny, '读权限没去掉')
  try {
    const task = prepareTask({ paths: [folder], prompt: '读不了的跳过', root, now })
    assert.deepEqual(task.copied.map(item => basename(item.to)), ['能读.md'])
    assert.deepEqual(task.skipped.filter(item => item.path === locked).map(item => item.reason), ['unreadable'])
    assert.equal(existsSync(join(task.workspace, 'received', '锁着.docx')), false)
  } finally {
    if (process.platform === 'win32') spawnSync('icacls', [locked, '/remove:d', '*S-1-1-0'], { windowsHide: true })
    else chmodSync(locked, 0o644)
  }
})

function tryLink(t, target, path, type) {
  try {
    if (type) symlinkSync(target, path, type)
    else symlinkSync(target, path)
    return true
  } catch (error) {
    if (error?.code !== 'EPERM' && error?.code !== 'EACCES') throw error
    t.diagnostic('建不了软链（普通用户没有这个权限），跟链接有关的断言跳过')
    return false
  }
}
