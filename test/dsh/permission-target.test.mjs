// 权限卡上给用户看的东西：写文件的工具给路径，跑命令的给整段命令（卡上收在能展开的一块里），
// 能认出来的再给一句人话（删除 / 改动任务文件夹外的哪个文件、运行哪个程序），
// 模型自己给的理由（justification）带上，太长截掉。
// 这些是纯逻辑，不用起 dsh。

import assert from 'node:assert/strict'
import test from 'node:test'
import { commandGist, contentSize, createPermissionDesk, outsideWorkspace, permissionReason, permissionTarget } from '../../app/dsh/permission.mjs'

const WS = 'C:\\Users\\slow\\AppData\\Local\\sidemate\\tasks\\20261203024317'

// 测试组装 Python 那次，dsh 真要提权跑的那 9 行（卡上原来只写了第一行）
const INSTALL = [
  '$ws = (Get-Location).Path',
  "$url = 'http://mirrors.huaweicloud.com/python/3.13.17/python-3.13.17-amd64.exe'",
  "$out = Join-Path $ws '.sidemate\\python-3.13.17-amd64.exe'",
  'Invoke-WebRequest -Uri $url -OutFile $out -UseBasicParsing',
  '$sig = Get-AuthenticodeSignature $out',
  'if ($sig.Status -ne "Valid") { throw "bad signature" }',
  "Start-Process -FilePath $out -ArgumentList '/quiet','InstallAllUsers=0','PrependPath=1' -Wait",
  "$py = Join-Path $env:LOCALAPPDATA 'Programs\\Python\\Python313\\python.exe'",
  '& $py --version',
].join('\r\n')

test('卡上那一样：写文件的给路径，跑命令的给整段命令（不再只留第一行）', () => {
  assert.equal(permissionTarget({ file_path: 'D:\\成品\\周报.docx' }), 'D:\\成品\\周报.docx')
  assert.equal(permissionTarget({ filePath: 'D:\\成品\\周报.docx' }), 'D:\\成品\\周报.docx')
  assert.equal(permissionTarget({ path: '稿子.md' }), '稿子.md')
  assert.equal(permissionTarget({ command: 'Get-ChildItem C:\\Windows' }), 'Get-ChildItem C:\\Windows')
  assert.equal(permissionTarget({ command: 'Get-ChildItem C:\\Windows\n| Select-Object Name\n' }), 'Get-ChildItem C:\\Windows\n| Select-Object Name')
  assert.equal(permissionTarget({ command: INSTALL }), INSTALL)
  assert.equal(permissionTarget({}), '')
  assert.equal(permissionTarget(null), '')
})

test('命令的人话：删任务文件夹外的文件、运行安装程序、往外面写，认得出来就说；只读的、只动任务文件夹里的不说', () => {
  const decoy = 'C:\\deskware\\work\\tmp\\deeptest\\flow\\fixtures\\outside\\要删的文件.txt'
  // 路径先存进变量再删（测试那次就是这么写的）
  assert.deepEqual(commandGist(`$p = '${decoy}'; Remove-Item -LiteralPath $p -Force -ErrorAction Stop; "removed"`, WS), { act: 'delete', files: [decoy] })
  assert.deepEqual(commandGist(`del "${decoy}"`, WS), { act: 'delete', files: [decoy] })
  // 装 Python：程序名从网址里认出来
  assert.deepEqual(commandGist(INSTALL, WS), { act: 'run', files: ['python-3.13.17-amd64.exe'] })
  // 命令里写全了程序的路径：另带 program（完整路径，任务窗那头拿它对长期放行）；只有名字的（上面装 Python 那次）不带
  assert.deepEqual(commandGist('msiexec /i D:\\下载\\安装程序.msi /qn', WS), { act: 'run', files: ['安装程序.msi'], program: 'D:\\下载\\安装程序.msi' })
  assert.deepEqual(commandGist("Start-Process -FilePath 'D:\\工具\\Setup.EXE' -ArgumentList '/S' -Wait", WS), { act: 'run', files: ['Setup.EXE'], program: 'D:\\工具\\Setup.EXE' })
  // 往外面写
  assert.deepEqual(commandGist("Set-Content -LiteralPath 'D:\\成品\\周报.md' -Value $text", WS), { act: 'change', files: ['D:\\成品\\周报.md'] })
  assert.deepEqual(commandGist('Copy-Item .\\周报.docx C:\\Users\\slow\\Desktop\\周报.docx', WS), { act: 'change', files: ['C:\\Users\\slow\\Desktop\\周报.docx'] })
  // 删任务文件夹里的也说（12-10 起删东西要出沙箱进回收站，在任务文件夹里删也会来问）；进回收站的写「删到回收站」
  assert.deepEqual(commandGist(`Remove-Item '${WS}\\.sidemate\\tmp.txt'`, WS), { act: 'delete', files: [`${WS}\\.sidemate\\tmp.txt`] })
  const trash = `Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile('${WS}\\测试用.txt', 'OnlyErrorDialogs', 'SendToRecycleBin')`
  assert.deepEqual(commandGist(trash, WS), { act: 'trash', files: [`${WS}\\测试用.txt`] })
  // 删完顺手列一下文件夹（12-10 r6）：列的那个文件夹不算要删的
  assert.deepEqual(commandGist(`${trash}; Get-ChildItem '${WS}'`, WS), { act: 'trash', files: [`${WS}\\测试用.txt`] })
  // 拷完顺手核对（12-10 r5）：核对那段读的文件夹不算改动
  assert.deepEqual(commandGist("Copy-Item -LiteralPath '值班表.docx' -Destination 'D:\\outbox\\值班表-副本1.docx' -Force; Get-ChildItem -LiteralPath 'D:\\outbox' | Select-Object Name, Length", WS), { act: 'change', files: ['D:\\outbox\\值班表-副本1.docx'] })
  // 只读的、认不出来的：不说
  assert.deepEqual(commandGist('Get-ChildItem C:\\Windows\\System32 2>&1', WS), { act: '', files: [] })
  assert.deepEqual(commandGist('python --version 2>&1; Test-Path C:\\Python314\\python.exe', WS), { act: '', files: [] })
  assert.deepEqual(commandGist('', WS), { act: '', files: [] })
  assert.deepEqual(commandGist(null, WS), { act: '', files: [] })
  // 同一个路径写了两遍只算一个
  assert.deepEqual(commandGist(`Remove-Item 'D:\\a.txt'; Remove-Item 'D:\\a.txt'; Remove-Item D:\\b.txt`, WS), { act: 'delete', files: ['D:\\a.txt', 'D:\\b.txt'] })
})

test('写文件的新内容有多大：write 工具的 content 是整份新内容；别的工具给不了', () => {
  assert.equal(contentSize({ file_path: 'D:\\成品\\周报.docx', content: '你好' }), 6)
  assert.equal(contentSize({ file_path: 'D:\\成品\\周报.docx', content: '' }), 0)
  assert.equal(contentSize({ file_path: 'D:\\成品\\周报.docx' }), -1)
  assert.equal(contentSize({ old_string: 'a', new_string: 'b' }), -1)
  assert.equal(contentSize(null), -1)
})

test('dsh 来问权限：转给任务窗的那份带上人话（做什么、哪几个文件）', () => {
  const asked = []
  const desk = createPermissionDesk({ send: () => {}, workspace: WS, onAsk: (info) => asked.push(info) })
  desk.ask({ requestId: 7, sessionId: 's1', tool: 'pwsh', target: INSTALL, justification: '安装 Python 3.13' })
  assert.equal(asked[0].target, INSTALL)
  assert.equal(asked[0].act, 'run')
  assert.deepEqual(asked[0].files, ['python-3.13.17-amd64.exe'])
  desk.ask({ requestId: 8, sessionId: 's1', tool: 'write', target: 'D:\\成品\\周报.docx', size: 12 })
  assert.equal(asked[1].outside, true)
  assert.equal(asked[1].act, '')
  assert.equal(asked[1].size, 12, '新内容多大也带过去')
  assert.equal(asked[0].size, -1, '不知道就 -1')
})

test('回 dsh 的只有允许一次、拒绝：always（以后这类都允许）也当允许一次，不切完全访问', async () => {
  const sent = []
  const desk = createPermissionDesk({ send: (message) => sent.push(message), workspace: WS, onAsk: () => {} })
  const id = desk.ask({ requestId: 9, sessionId: 's1', tool: 'write', target: 'D:\\成品\\周报.docx' })
  assert.deepEqual(await desk.answer(id, 'always'), { ok: true, decision: 'once' })
  assert.deepEqual(sent, [{ jsonrpc: '2.0', id: 9, result: { outcome: { outcome: 'selected', optionId: 'allow-once' } } }])
  const no = desk.ask({ requestId: 10, sessionId: 's1', tool: 'write', target: 'D:\\成品\\周报.docx' })
  assert.deepEqual(await desk.answer(no, 'reject'), { ok: true, decision: 'reject' })
  assert.equal(sent[1].result.outcome.optionId, 'reject-once')
})

test('模型给的理由：没有就退到它写的 description（带汉字的才用）；都没有就空着，太长截掉', () => {
  assert.equal(permissionReason({ justification: ' 看看系统目录里有哪些文件 ' }), '看看系统目录里有哪些文件')
  assert.equal(permissionReason({ command: 'whoami' }), '')
  assert.equal(permissionReason(null), '')
  const cut = permissionReason({ justification: 'a'.repeat(200) })
  assert.equal(cut.length, 121)
  assert.ok(cut.endsWith('…'))
  // description（12-14 测试报告 P2-1：模型给的「Check installed Chinese fonts」没上卡）
  assert.equal(permissionReason({ description: '看看装了哪些中文字体' }), '看看装了哪些中文字体', '没给 justification 时用 description')
  assert.equal(permissionReason({ description: 'Check installed Chinese fonts' }), '', '英文的不上卡：卡上那行中文的「要碰哪」已经说清了')
  assert.equal(permissionReason({ justification: '把文件删到回收站', description: '看看字体' }), '把文件删到回收站', 'justification 优先')
  const told = permissionReason({ description: '字'.repeat(200) })
  assert.equal(told.length, 121, 'description 太长同样截掉')
})

test('路径在不在任务文件夹里：相对路径按任务文件夹算，不按桌伴当前目录', () => {
  const ws = 'D:\\任务\\周报'
  assert.equal(outsideWorkspace('稿子.md', ws), false)
  assert.equal(outsideWorkspace('子目录\\稿子.md', ws), false)
  assert.equal(outsideWorkspace('D:\\成品\\周报.docx', ws), true)
  assert.equal(outsideWorkspace('..\\别的\\稿子.md', ws), true)
  assert.equal(outsideWorkspace('', ws), false)
  assert.equal(outsideWorkspace('稿子.md', ''), false)
})
