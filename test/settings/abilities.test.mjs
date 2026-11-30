// 「能力」页的纯逻辑：小标、第二行字、tools / mcpStatus 的读写、弹窗表单跟条目怎么换、
// 「存下」什么时候能点。存取走临时目录里的 ~/桌伴/能力.json，跟 test/settings/news.test.mjs 那一套。
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  BUNDLED_DISPLAY,
  MCP_EMPTY_TEXT,
  PROVENANCE_FILE_NAME,
  RECOMMENDED_DISPLAY,
  abilitiesPaths,
  abilitiesView,
  allowedRepoUrl,
  importUserSkill,
  importedAtText,
  loadMcpStatus,
  loadTools,
  mcpDialogPayload,
  mcpForm,
  mcpNote,
  mcpRows,
  mineNoteParts,
  monthSearches,
  readProvenance,
  removeMcpEntry,
  removeUserSkill,
  saveMcpForm,
  saveMcpStatus,
  saveTool,
  serverFromForm,
  setMcpEnabled,
  setSkillEnabled,
  skillBadge,
  skillRows,
  toolRows,
} from '../../app/settings/abilities.mjs'
import { loadMcp } from '../../app/abilities/mcp.mjs'

// 搭一个临时桌伴根：能力.json 和三种来历的技能目录都落在里面
function stage() {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-settings-ab-'))
  const paths = abilitiesPaths(root, join(root, 'repo'))
  for (const dir of [paths.bundledDir, paths.recommendedDir, paths.userDir, join(root, 'incoming')]) {
    mkdirSync(dir, { recursive: true })
  }
  return { root, ...paths, done: () => rmSync(root, { recursive: true, force: true }) }
}

// 造一个技能文件夹：SKILL.md 带 frontmatter
function makeSkill(dir, id, name, description) {
  mkdirSync(join(dir, id), { recursive: true })
  writeFileSync(
    join(dir, id, 'SKILL.md'),
    `---\nname: ${name}\ndescription: ${description}\n---\n\n正文第一行\n`,
    'utf8',
  )
  return join(dir, id)
}

// 一个不落盘明文的假钥匙串
function fakeKeyring() {
  const store = new Map()
  return {
    has: (id) => store.has(id),
    save: (id, text) => {
      store.set(id, String(text))
      return { ok: true }
    },
    read: (id) => store.get(id) ?? null,
    remove: (id) => store.delete(id),
    dump: () => store,
  }
}

test('路径：状态在 ability.json，工具服务在 mcp.json，三种技能目录跟任务壳那套算法一致', () => {
  const paths = abilitiesPaths(join('C:', '桌'), join('C:', '仓'))
  assert.equal(paths.stateFile, join(join('C:', '桌'), 'ability.json'))
  assert.equal(paths.mcpFile, join(join('C:', '桌'), 'mcp.json'))
  assert.equal(paths.bundledDir, join(join('C:', '仓'), 'app', 'skills'))
  assert.equal(paths.recommendedDir, join(join('C:', '仓'), 'app', 'skills-recommended'))
  assert.equal(paths.userDir, join(join('C:', '桌'), 'skills'))
})

test('来历小标：自带和我加的是纸底，推荐是红边', () => {
  assert.deepEqual(skillBadge('bundled'), { text: '内置', kind: 'bg' })
  assert.deepEqual(skillBadge('mine'), { text: '自定义', kind: 'bg' })
  assert.deepEqual(skillBadge('recommended'), { text: '推荐', kind: 'line' })
})

test('导入日期写成「导入于 MM-DD」', () => {
  assert.equal(importedAtText(new Date(2026, 10, 12, 9, 30).getTime()), '导入于 11-12')
  assert.equal(importedAtText(new Date(2026, 0, 3).getTime()), '导入于 01-03')
})

// 在技能文件夹里写一份 origin.json
function writeProvenance(dir, raw) {
  writeFileSync(join(dir, PROVENANCE_FILE_NAME), JSON.stringify(raw), 'utf8')
}

// AI 装的能力：origin.json 里有仓库、许可证、提交号和安装时间
const PROVENANCE = {
  name: 'Markdown 转 PDF',
  source: 'https://github.com/some-author/md2pdf-skill',
  license: 'MIT',
  updated: '2026-11-11',
  does: '把 Markdown 转成 PDF',
  commit: '1a2b3c4d5e6f70819a2b3c4d5e6f70819a2b3c4d',
  installedAt: '2026-11-13T06:00:00.000Z',
  by: 'sidemate',
}

test('AI 装的能力：第二行写「对话中安装于 MM-DD，仓库，许可证 X」，仓库那一段能点', () => {
  const s = stage()
  try {
    const dir = makeSkill(s.userDir, 'md2pdf-skill', 'Markdown 转 PDF', '把 Markdown 转成 PDF')
    writeProvenance(dir, PROVENANCE)
    const rows = skillRows([
      { id: 'md2pdf-skill', source: 'mine', name: 'Markdown 转 PDF', description: '把 Markdown 转成 PDF', enabled: true, dir },
    ])
    assert.equal(rows[0].note, '对话中安装于 11-13，github.com/some-author/md2pdf-skill，许可证 MIT')
    // 第二行分成几段，仓库那一段带地址；设置里的行不用「· 」隔开
    const parts = rows[0].parts
    assert.equal(parts.length, 3)
    assert.equal(parts[0].text, '对话中安装于 11-13')
    assert.equal(parts[1].text, 'github.com/some-author/md2pdf-skill')
    assert.equal(parts[1].url, 'https://github.com/some-author/md2pdf-skill')
    // 鼠标停上去写前 7 位提交号
    assert.ok(parts[1].title.includes('1a2b3c4'), parts[1].title)
    assert.equal(parts[2].text, '许可证 MIT')
    assert.equal(rows[0].note.includes(' · '), false)
  } finally {
    s.done()
  }
})

test('AI 装的能力：没写许可证就写「许可证未注明」', () => {
  const s = stage()
  try {
    const dir = makeSkill(s.userDir, 'md2pdf-skill', 'Markdown 转 PDF', '把 Markdown 转成 PDF')
    writeProvenance(dir, { ...PROVENANCE, license: '' })
    const rows = skillRows([
      { id: 'md2pdf-skill', source: 'mine', name: 'Markdown 转 PDF', description: '', enabled: true, dir },
    ])
    assert.equal(rows[0].note, '对话中安装于 11-13，github.com/some-author/md2pdf-skill，许可证未注明')
  } finally {
    s.done()
  }
})

test('自己拖进来的技能：没有 origin.json 就照旧写「导入于 MM-DD」', () => {
  const s = stage()
  try {
    const dir = makeSkill(s.userDir, 'week-report', '周报写法', '照老规矩写周报')
    const rows = skillRows([
      { id: 'week-report', source: 'mine', name: '周报写法', description: '照老规矩写周报', enabled: true, dir },
    ])
    assert.equal(rows[0].note, importedAtText(statSync(join(dir, 'SKILL.md')).mtimeMs))
    assert.match(rows[0].note, /^导入于 \d{2}-\d{2}$/)
    assert.deepEqual(rows[0].parts, [])
  } finally {
    s.done()
  }
})

test('同名技能从文件夹、zip 各导一次：第二行写来自哪个文件夹、哪个压缩包，分得清', () => {
  const s = stage()
  try {
    const folder = makeSkill(join(s.root, 'incoming'), '周报写法', '周报写法', '照老规矩写周报')
    assert.equal(importUserSkill(s.userDir, folder, s.stateFile).ok, true)
    // 同一个文件夹打成 zip（存储不压缩）再导一次
    const body = readFileSync(join(folder, 'SKILL.md'))
    const zip = join(s.root, 'incoming', '周报写法.zip')
    writeFileSync(zip, storedZip('周报写法/SKILL.md', body))
    assert.equal(importUserSkill(s.userDir, zip, s.stateFile).ok, true)
    const view = abilitiesView(s, {})
    const mine = view.skills.filter((one) => one.source === 'mine')
    assert.deepEqual(mine.map((one) => one.name), ['周报写法', '周报写法'])
    assert.match(mine[0].note, /^导入于 \d{2}-\d{2}，来自文件夹「周报写法」$/)
    assert.match(mine[1].note, /^导入于 \d{2}-\d{2}，来自压缩包「周报写法\.zip」$/)
  } finally {
    s.done()
  }
})

// 拼一个只有一个文件、不压缩的 zip（导入只认 stored 和 deflate）
function storedZip(name, data) {
  const file = Buffer.from(name, 'utf8')
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50, 0)
  local.writeUInt16LE(20, 4)
  local.writeUInt32LE(data.length, 18)
  local.writeUInt32LE(data.length, 22)
  local.writeUInt16LE(file.length, 26)
  const central = Buffer.alloc(46)
  central.writeUInt32LE(0x02014b50, 0)
  central.writeUInt32LE(data.length, 20)
  central.writeUInt32LE(data.length, 24)
  central.writeUInt16LE(file.length, 28)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(1, 8)
  end.writeUInt16LE(1, 10)
  end.writeUInt32LE(46 + file.length, 12)
  end.writeUInt32LE(30 + file.length + data.length, 16)
  return Buffer.concat([local, file, data, central, file, end])
}

test('origin.json 不可信：地址不是 GitHub、字段类型不对，都当没有', () => {
  const s = stage()
  try {
    const dir = makeSkill(s.userDir, 'bad-skill', '坏技能', '来历不可信')
    writeProvenance(dir, { ...PROVENANCE, source: 'https://evil.example.com/a/b' })
    assert.equal(readProvenance(dir), null)
    const rows = skillRows([
      { id: 'bad-skill', source: 'mine', name: '坏技能', description: '', enabled: true, dir },
    ])
    assert.match(rows[0].note, /^导入于 \d{2}-\d{2}$/)
    assert.deepEqual(rows[0].parts, [])
    // 字段类型不对的也一样当没有
    writeProvenance(dir, { ...PROVENANCE, license: 123 })
    assert.equal(readProvenance(dir), null)
    writeProvenance(dir, { ...PROVENANCE, source: 42 })
    assert.equal(readProvenance(dir), null)
    // 只有 GitHub 仓库地址才给点
    assert.equal(allowedRepoUrl('https://github.com/some-author/md2pdf-skill'), 'https://github.com/some-author/md2pdf-skill')
    assert.equal(allowedRepoUrl('https://evil.example.com/a/b'), '')
    assert.equal(allowedRepoUrl('http://github.com/a/b'), '')
    assert.equal(allowedRepoUrl(''), '')
    assert.equal(mineNoteParts({ dir }), null)
  } finally {
    s.done()
  }
})

test('技能行：名字、小标、第二行字、删按钮和开关', () => {
  const s = stage()
  try {
    makeSkill(s.bundledDir, 'word-count', '数字数', '数一份文件有多少字')
    makeSkill(s.recommendedDir, 'flow-chart', '画流程图', '画流程图、时间线')
    const mine = makeSkill(s.userDir, 'week-report', '周报写法', '照老规矩写周报')
    const rows = skillRows(
      [
        { id: 'word-count', source: 'bundled', name: '数字数', description: '数一份文件有多少字', enabled: true, dir: join(s.bundledDir, 'word-count') },
        { id: 'flow-chart', source: 'recommended', name: '画流程图', description: '画流程图、时间线', enabled: false, dir: join(s.recommendedDir, 'flow-chart') },
        { id: 'week-report', source: 'mine', name: '周报写法', description: '照老规矩写周报', enabled: true, dir: mine },
      ],
    )
    assert.equal(rows[0].badge.text, '内置')
    assert.equal(rows[0].note, '数一份文件有多少字')
    assert.deepEqual(rows[0].buttons, [])
    assert.equal(rows[1].badge.kind, 'line')
    assert.equal(rows[1].enabled, false)
    assert.equal(rows[2].removable, true)
    assert.deepEqual(rows[2].buttons, [{ id: 'remove', label: '删除' }])
    // 我加的第二行是 SKILL.md 的修改日期
    const mtime = statSync(join(mine, 'SKILL.md')).mtimeMs
    assert.equal(rows[2].note, importedAtText(mtime))
    assert.match(rows[2].note, /^导入于 \d{2}-\d{2}$/)
  } finally {
    s.done()
  }
})

test('推荐技能的显示表：表里的用页面名字，表外的还用 SKILL.md 那两行', () => {
  // 名字和第二行：画流程图
  assert.equal(RECOMMENDED_DISPLAY['sidemate-diagram'].name, '画流程图')
  assert.equal(RECOMMENDED_DISPLAY['sidemate-diagram'].note, '流程图、分工图、时间线')
  for (const word of ['terminal', 'git', 'patch', 'MCP', 'token']) {
    for (const one of Object.values(RECOMMENDED_DISPLAY)) {
      assert.equal(one.note.includes(word), false, `说明里不该出现 ${word}`)
    }
  }
  const rows = skillRows([
    { id: 'sidemate-diagram', source: 'recommended', name: 'sidemate-diagram', description: '用随包脚本画图。', enabled: false, dir: 'x' },
    { id: 'flow-chart', source: 'recommended', name: '画流程图', description: '画流程图、时间线', enabled: false, dir: 'x' },
  ])
  const diagram = rows.find((row) => row.id === 'sidemate-diagram')
  assert.equal(diagram.name, '画流程图')
  assert.equal(diagram.note, RECOMMENDED_DISPLAY['sidemate-diagram'].note)
  assert.equal(diagram.badge.text, '推荐')
  // 表里没有的推荐技能还用 SKILL.md 的 name / description
  const flow = rows.find((row) => row.id === 'flow-chart')
  assert.equal(flow.name, '画流程图')
  assert.equal(flow.note, '画流程图、时间线')
})

test('随包的推荐技能出现在能力页：「画流程图」默认开', () => {
  // 用仓库里的真实目录，不搭临时目录：页面看到的就是随包那套
  const root = mkdtempSync(join(tmpdir(), 'sidemate-settings-rec-'))
  try {
    const paths = abilitiesPaths(root)
    const view = abilitiesView(paths, {})
    // 画流程图是推荐技能，页面叫「画流程图」，默认开
    const diagram = view.skills.find((one) => one.id === 'sidemate-diagram')
    assert.ok(diagram, '能力页里要有 sidemate-diagram')
    assert.equal(diagram.source, 'recommended')
    assert.equal(diagram.name, '画流程图')
    assert.equal(diagram.note, '流程图、分工图、时间线')
    assert.equal(diagram.enabled, true, '「画流程图」默认开着')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('自带技能的显示表：表里的用页面名字，内部用的不列出来', () => {
  assert.equal(BUNDLED_DISPLAY['sidemate-writing'].name, '写材料')
  assert.equal(BUNDLED_DISPLAY['sidemate-writing'].note, '列提纲、成段写、通读改')
  const rows = skillRows([
    { id: 'sidemate-skill-install', source: 'bundled', name: 'sidemate-skill-install', description: '说一句就装技能', enabled: true, dir: 'x' },
    { id: 'sidemate-writing', source: 'bundled', name: 'sidemate-writing', description: '写方案、报告、总结，长长的一句', enabled: true, dir: 'x' },
    { id: 'word-count', source: 'bundled', name: '数字数', description: '数一份文件有多少字', enabled: true, dir: 'x' },
    { id: 'flow-chart', source: 'recommended', name: '画流程图', description: '画流程图、时间线', enabled: true, dir: 'x' },
  ])
  // 内部用的那个不列出来
  assert.equal(rows.some((row) => row.id === 'sidemate-skill-install'), false)
  // 表里的用页面名字和稿上那句
  const writing = rows.find((row) => row.id === 'sidemate-writing')
  assert.equal(writing.name, '写材料')
  assert.equal(writing.note, '列提纲、成段写、通读改')
  // 表里没有的还用 SKILL.md 的 name / description；推荐的不受影响
  assert.equal(rows.find((row) => row.id === 'word-count').name, '数字数')
  assert.equal(rows.find((row) => row.id === 'word-count').note, '数一份文件有多少字')
  assert.equal(rows.find((row) => row.id === 'flow-chart').badge.kind, 'line')
})

test('技能开关只记状态，tools / mcp 等别的字段不动', () => {
  const s = stage()
  try {
    writeFileSync(s.stateFile, JSON.stringify({ tools: { search: false } }), 'utf8')
    writeFileSync(s.mcpFile, JSON.stringify({ mcp: [{ id: 'mcp-one', name: '一', url: 'https://a.example.test', auth: { kind: 'none', name: '' }, enabled: true }] }), 'utf8')
    setSkillEnabled(s.stateFile, 'mine', 'week-report', false)
    const raw = JSON.parse(readFileSync(s.stateFile, 'utf8'))
    assert.equal(raw.skills['mine:week-report'], false)
    assert.deepEqual(raw.tools, { search: false })
    // 工具服务的条目在 mcp.json 里，技能开关不碰它
    assert.equal(JSON.parse(readFileSync(s.mcpFile, 'utf8')).mcp.length, 1)
  } finally {
    s.done()
  }
})

test('导入和删技能：走 app/abilities/skills.mjs 那套检查', () => {
  const s = stage()
  try {
    // 这里用 ASCII 目录当用户技能目录：本机 node 的 cpSync 遇上中文目的路径会静默不拷，
    // 那是 app/abilities/skills.mjs 自己的毛病，在 test/abilities 里测
    const user = join(s.root, 'user')
    const from = makeSkill(join(s.root, 'incoming'), 'my-skill', '我的技能', '一句话说明')
    const back = importUserSkill(user, from)
    assert.equal(back.ok, true)
    assert.equal(back.id, 'my-skill')
    const again = importUserSkill(user, from)
    assert.equal(again.ok, false)
    const removed = removeUserSkill(user, 'my-skill')
    assert.equal(removed.ok, true)
    const missing = removeUserSkill(user, 'my-skill')
    assert.equal(missing.ok, false)
  } finally {
    s.done()
  }
})

test('tools 字段：默认搜索和读网页都开、允许访问本地网络关着，记一个开关不动别的字段', () => {
  const s = stage()
  try {
    assert.deepEqual(loadTools(s.stateFile), { search: true, fetch: true, localNet: false })
    writeFileSync(s.stateFile, JSON.stringify({ skills: { 'bundled:a': false }, mcp: [] }), 'utf8')
    const back = saveTool(s.stateFile, 'search', false)
    assert.equal(back.ok, true)
    assert.deepEqual(loadTools(s.stateFile), { search: false, fetch: true, localNet: false })
    const raw = JSON.parse(readFileSync(s.stateFile, 'utf8'))
    assert.deepEqual(raw.skills, { 'bundled:a': false })
    assert.equal(saveTool(s.stateFile, '别的', true).ok, false)
  } finally {
    s.done()
  }
})

test('允许访问本地网络：记下开关，读网页关着时那一行置灰', () => {
  const s = stage()
  try {
    const back = saveTool(s.stateFile, 'localNet', true)
    assert.equal(back.ok, true)
    assert.equal(loadTools(s.stateFile).localNet, true)
    const rows = toolRows(loadTools(s.stateFile), { hasKey: true, searches: 0 })
    const one = rows.find((row) => row.id === 'localNet')
    assert.equal(one.name, '允许访问本地网络')
    assert.equal(one.note, '打开后，读网页时可以访问本机和局域网里的地址')
    assert.equal(one.enabled, true)
    assert.equal(one.disabled, false)
    // 读网页关着：这一行置灰
    const off = toolRows({ search: true, fetch: false, localNet: true }, { hasKey: true, searches: 0 })
    const grey = off.find((row) => row.id === 'localNet')
    assert.equal(grey.disabled, true)
    assert.equal(grey.enabled, false)
  } finally {
    s.done()
  }
})

test('这个月搜了几次：按自然月加起来', () => {
  const now = new Date(2026, 10, 12, 15, 0).getTime()
  const records = [
    { at: new Date(2026, 10, 1).getTime(), searches: 3 },
    { at: new Date(2026, 10, 12).getTime(), searches: 4 },
    { at: new Date(2026, 9, 20).getTime(), searches: 100 },
    { at: new Date(2026, 10, 2).getTime() },
  ]
  assert.equal(monthSearches(records, now), 7)
  assert.equal(monthSearches([], now), 0)
})

test('联网搜索那一行没有开关，右边写走哪家；读网页照旧有开关、不用钥匙（11-27）', () => {
  const none = toolRows({ search: true, fetch: true }, { searchRoute: null, searches: 126 })
  assert.equal(none[0].name, '联网搜索')
  assert.deepEqual(none[0].badges.map((one) => one.text), ['内置'])
  assert.equal(none[0].note, '本月搜索 126 次')
  assert.equal(none[0].toggle, false)
  assert.equal(none[0].status, '需要配置 DeepSeek API 或登录桌伴通行证')
  assert.equal(none[0].statusMuted, true)
  assert.equal(none[1].name, '读取网页')
  assert.equal(none[1].note, '读取网页文字，无需密钥')
  assert.equal(none[1].disabled, false)
  assert.equal(none[1].enabled, true)
  // 以前存下的 search: false 不管用：照样写走哪家
  const ds = toolRows({ search: false, fetch: true }, { searchRoute: 'deepseek', searches: 0 })
  assert.equal(ds[0].status, '使用 DeepSeek API')
  assert.equal(ds[0].statusMuted, false)
  assert.equal(toolRows({}, { searchRoute: 'sidepass' })[0].status, '使用桌伴通行证')
})

test('服务第二行字：通了几个工具、没测、没测通还是存下了', () => {
  assert.equal(mcpNote({}, { ok: true, tools: 3, message: '', at: 1 }), '已连接 3 个工具')
  assert.equal(mcpNote({}, null), '未测试')
  assert.equal(mcpNote({}, undefined), '未测试')
  assert.equal(mcpNote({}, { ok: false, tools: 0, message: '密钥无效 · Si401 错误', at: 1 }), '没测通，先存下了')
})

test('服务行：我加的小标、改按钮和开关', () => {
  const rows = mcpRows(
    [
      { id: 'mcp-one', name: '另一家搜索', type: 'http', url: 'https://a.example.test', headers: {}, enabled: true },
      { id: 'mcp-two', name: '公司知识库', type: 'http', url: 'https://b.example.test', headers: {}, enabled: false },
    ],
    { 'mcp-one': { ok: true, tools: 3, message: '', at: 1 } },
  )
  assert.equal(rows[0].badge.text, '自定义')
  assert.equal(rows[0].note, '已连接 3 个工具')
  assert.deepEqual(rows[0].buttons, [{ id: 'edit', label: '修改' }])
  assert.equal(rows[1].enabled, false)
  assert.equal(rows[1].note, '未测试')
})

test('mcpStatus：只动那一个字段，结果只留四个字段；给 null 就清掉', () => {
  const s = stage()
  try {
    writeFileSync(s.stateFile, JSON.stringify({ skills: { 'mine:a': true }, tools: { fetch: false } }), 'utf8')
    saveMcpStatus(s.mcpFile, 'mcp-one', { ok: true, tools: 3, message: '连上了', at: 123 })
    assert.deepEqual(loadMcpStatus(s.mcpFile), { 'mcp-one': { ok: true, tools: 3, message: '连上了', at: 123 } })
    saveMcpStatus(s.mcpFile, 'mcp-one', null)
    assert.deepEqual(loadMcpStatus(s.mcpFile), {})
    const raw = JSON.parse(readFileSync(s.stateFile, 'utf8'))
    assert.deepEqual(raw.skills, { 'mine:a': true })
    assert.deepEqual(raw.tools, { fetch: false })
  } finally {
    s.done()
  }
})

// 11-30：存过的值直接显示全文（以前只写「已保存，留空不修改」，看不出自己填的 Authorization 少了 Bearer）
test('弹窗表单：新建给一排空着的 Authorization；改的时候请求头、环境变量、网址都带存着的原文', () => {
  const empty = mcpForm(null)
  assert.equal(empty.id, '')
  assert.equal(empty.type, 'http')
  assert.deepEqual(empty.headers, [{ name: 'Authorization', value: '' }])
  assert.deepEqual(empty.env, [])
  const entry = { id: 'mcp-one', name: '另一家搜索', type: 'http', url: 'https://a.example.test/mcp?key=', headers: { Authorization: '', 'X-Org': '' }, enabled: false }
  const filled = mcpForm(entry, { type: 'http', url: 'https://a.example.test/mcp?key=kk', headers: { Authorization: 'Bearer kk', 'X-Org': '' } })
  assert.equal(filled.url, 'https://a.example.test/mcp?key=kk', '网址带着钥匙原文')
  assert.deepEqual(filled.headers, [{ name: 'Authorization', value: 'Bearer kk' }, { name: 'X-Org', value: '' }])
  assert.equal(filled.enabled, false)
  // 钥匙串读不出来：值是空的，网址是打了码的那个
  const unread = mcpForm(entry, null)
  assert.equal(unread.url, 'https://a.example.test/mcp?key=')
  assert.deepEqual(unread.headers, [{ name: 'Authorization', value: '' }, { name: 'X-Org', value: '' }])
  const local = mcpForm({ id: 'mcp-l', name: '本地', type: 'stdio', command: 'C:\\t\\s.exe', args: ['serve', '--fast'], env: { API_KEY: '' }, enabled: true }, { type: 'stdio', env: { API_KEY: 'x1' } })
  assert.equal(local.type, 'stdio')
  assert.equal(local.args, 'serve\n--fast')
  assert.deepEqual(local.env, [{ name: 'API_KEY', value: 'x1' }])
})

test('表单收成完整的一份：照页面上看到的收，空着名字的、空着值的那排不要；网址还是打了码的那个就用存着的完整网址', () => {
  const base = { id: '', name: ' 另一家搜索 ', type: 'http', url: ' https://a.example.test/mcp ', enabled: true }
  assert.deepEqual(serverFromForm({ ...base, headers: [{ name: 'Authorization', value: ' Bearer abc ' }, { name: '', value: 'x' }, { name: 'X-Empty', value: '' }] }), {
    name: '另一家搜索', enabled: true, type: 'http', url: 'https://a.example.test/mcp', headers: { Authorization: 'Bearer abc' },
  })
  // 名称没填：拿主机名、程序名
  assert.equal(serverFromForm({ ...base, name: '', headers: [] }).name, 'a.example.test')
  assert.equal(serverFromForm({ type: 'stdio', name: '', command: 'C:\\tools\\search.exe', args: '' }).name, 'search')
  // 改的时候：页面上显示着原文，清空了就是不要了（不再偷偷沿用旧值）；网址还是打了码的那个就用旧的完整网址
  const current = { id: 'mcp-one', name: '一', type: 'http', url: 'https://a.example.test/mcp?key=', headers: { Authorization: '', 'X-Org': '' }, enabled: true }
  const secrets = { url: 'https://a.example.test/mcp?key=kk', headers: { Authorization: 'Bearer old', 'X-Org': 'side' } }
  const kept = serverFromForm({ id: 'mcp-one', name: '一', type: 'http', url: 'https://a.example.test/mcp?key=', headers: [{ name: 'Authorization', value: '' }, { name: 'X-Org', value: 'side' }, { name: 'X-New', value: 'n' }] }, current, secrets)
  assert.deepEqual(kept, { name: '一', enabled: true, type: 'http', url: 'https://a.example.test/mcp?key=kk', headers: { 'X-Org': 'side', 'X-New': 'n' } })
  const changed = serverFromForm({ id: 'mcp-one', name: '一', type: 'http', url: 'https://b.example.test/mcp', headers: [{ name: 'Authorization', value: 'Bearer new' }] }, current, secrets)
  assert.equal(changed.url, 'https://b.example.test/mcp')
  assert.deepEqual(changed.headers, { Authorization: 'Bearer new' })
  // 本机程序：参数一行一个，环境变量一排一个
  assert.deepEqual(serverFromForm({ type: 'stdio', name: '本地', command: ' C:\\t\\s.exe ', args: 'serve\n\n --fast \n', env: [{ name: 'API_KEY', value: 'k' }, { name: 'REGION', value: 'cn' }] }), {
    name: '本地', enabled: true, type: 'stdio', command: 'C:\\t\\s.exe', args: ['serve', '--fast'], env: { API_KEY: 'k', REGION: 'cn' },
  })
})

test('「保存」写盘失败：是那一句、那一个码（Si907）', () => {
  const s = stage()
  try {
    const blocker = join(tmpdir(), `sidemate-mcp-block-${process.pid}`)
    writeFileSync(blocker, 'x')
    const form = { id: '', name: '公司知识库', type: 'http', url: 'https://kb.example.test/mcp', headers: [{ name: 'Authorization', value: 'k1' }], enabled: true }
    const back = saveMcpForm(join(blocker, '能力.json'), form, null, fakeKeyring())
    assert.equal(back.ok, false)
    assert.deepEqual(back.errors, ['保存失败 · Si907 错误'])
  } finally {
    s.done()
  }
})

test('弹窗那份 payload：新建给空表单，改给填好的（存过的值带原文），没有的条目报错', () => {
  const s = stage()
  try {
    const keyring = fakeKeyring()
    assert.equal(mcpDialogPayload(s.mcpFile, null, keyring).form.id, '')
    const saved = saveMcpForm(s.mcpFile, { name: '另一家搜索', type: 'http', url: 'https://a.example.test/mcp', headers: [{ name: 'Authorization', value: 'abc123' }], enabled: true }, null, keyring)
    assert.equal(saved.ok, true)
    const edit = mcpDialogPayload(s.mcpFile, saved.id, keyring)
    assert.equal(edit.ok, true)
    assert.equal(edit.form.name, '另一家搜索')
    assert.deepEqual(edit.form.headers, [{ name: 'Authorization', value: 'abc123' }])
    assert.equal(mcpDialogPayload(s.mcpFile, 'mcp-nope', keyring).ok, false)
  } finally {
    s.done()
  }
})

test('「保存」测没测通都能存：没测过不记结果（未测试），测通了记几个工具，没测通照存、那一行写「没测通，先存下了」', () => {
  const s = stage()
  try {
    const keyring = fakeKeyring()
    writeFileSync(s.stateFile, JSON.stringify({ skills: { 'bundled:a': true } }), 'utf8')
    const form = { id: '', name: '公司知识库', type: 'http', url: 'https://kb.example.test/mcp', headers: [{ name: 'Authorization', value: 'Bearer k1' }], enabled: true }
    const never = saveMcpForm(s.mcpFile, form, null, keyring)
    assert.equal(never.ok, true, '没测过也能存')
    assert.equal(loadMcpStatus(s.mcpFile)[never.id], undefined)
    assert.deepEqual(JSON.parse(keyring.dump().get(never.id)), { headers: { Authorization: 'Bearer k1' } })
    const failed = saveMcpForm(s.mcpFile, { ...form, name: '没测通的' }, { ok: false, tools: [], message: '密钥无效 · Si401 错误' }, keyring)
    assert.equal(failed.ok, true, '没测通也能存')
    assert.equal(loadMcpStatus(s.mcpFile)[failed.id].ok, false)
    const passed = saveMcpForm(s.mcpFile, { ...form, name: '测通的' }, { ok: true, tools: ['搜网页', '读网页'], message: '已连接 2 个工具' }, keyring)
    assert.equal(loadMcpStatus(s.mcpFile)[passed.id].tools, 2)
    const rows = abilitiesView({ ...s }).mcp
    assert.deepEqual(rows.map((one) => one.note), ['未测试', '没测通，先存下了', '已连接 2 个工具'])
    // 必填的没填还是拦：网址空着
    assert.deepEqual(saveMcpForm(s.mcpFile, { ...form, url: '' }, null, keyring).errors, ['网址未填写'])
    // 改的时候没带测试结果：旧结果清掉，回到「未测试」（页面上显示着原文，没动就原样交回来）
    saveMcpForm(s.mcpFile, { ...form, id: passed.id, name: '测通的', headers: [{ name: 'Authorization', value: 'Bearer k1' }] }, null, keyring)
    assert.equal(loadMcpStatus(s.mcpFile)[passed.id], undefined)
    assert.deepEqual(JSON.parse(keyring.dump().get(passed.id)), { headers: { Authorization: 'Bearer k1' } }, '没动就是原来那把')
    // 值清空了就是不要了：那一排请求头去掉，钥匙一起删
    saveMcpForm(s.mcpFile, { ...form, id: passed.id, name: '测通的', headers: [{ name: 'Authorization', value: '' }] }, null, keyring)
    assert.equal(keyring.dump().has(passed.id), false, '清空就删')
    // 别的文件不动
    assert.deepEqual(JSON.parse(readFileSync(s.stateFile, 'utf8')).skills, { 'bundled:a': true })
  } finally {
    s.done()
  }
})

test('服务开关只改 enabled；删条目连结果和钥匙一起清', () => {
  const s = stage()
  try {
    const keyring = fakeKeyring()
    const form = { id: '', name: '一', type: 'http', url: 'https://a.example.test/mcp', headers: [{ name: 'Authorization', value: 'k1' }], enabled: true }
    const added = saveMcpForm(s.mcpFile, form, { ok: true, tools: ['x'], message: '' }, keyring)
    setMcpEnabled(s.mcpFile, added.id, false)
    assert.equal(loadMcp(s.mcpFile)[0].enabled, false)
    assert.equal(keyring.dump().has(added.id), true, '开关不动钥匙')
    const back = removeMcpEntry(s.mcpFile, added.id, keyring)
    assert.equal(back.ok, true)
    assert.equal(loadMcp(s.mcpFile).length, 0)
    assert.deepEqual(loadMcpStatus(s.mcpFile), {})
    assert.equal(keyring.dump().has(added.id), false)
  } finally {
    s.done()
  }
})

test('整页的数据：三张卡的行都拼得出来，空状态那句话写死', () => {
  const s = stage()
  try {
    makeSkill(s.bundledDir, 'word-count', '数字数', '数一份文件有多少字')
    makeSkill(s.recommendedDir, 'flow-chart', '画流程图', '画流程图')
    makeSkill(s.userDir, 'week-report', '周报写法', '照老规矩写周报')
    setSkillEnabled(s.stateFile, 'recommended', 'flow-chart', true)
    const form = { id: '', name: '另一家搜索', type: 'http', url: 'https://a.example.test/mcp', headers: [{ name: 'Authorization', value: 'k1' }], enabled: true }
    saveMcpForm(s.mcpFile, form, { ok: true, tools: ['a', 'b', 'c'], message: '' }, fakeKeyring())
    const now = new Date(2026, 10, 12, 15, 0).getTime()
    const view = abilitiesView(s, {
      hasKey: false,
      records: [{ at: now, searches: 5 }],
    })
    assert.equal(view.skills.length, 3)
    assert.equal(view.skills[1].badge.kind, 'line')
    assert.equal(view.skills[1].enabled, true)
    assert.equal(view.skills[2].note, importedAtText(statSync(join(s.userDir, 'week-report', 'SKILL.md')).mtimeMs))
    assert.equal(view.tools[0].note, '本月搜索 5 次')
    assert.equal(view.tools[0].toggle, false)
    assert.equal(view.tools[0].status, '需要配置 DeepSeek API 或登录桌伴通行证')
    assert.equal(view.mcp.length, 1)
    assert.equal(view.mcp[0].note, '已连接 3 个工具')
    assert.equal(view.mcpEmpty, false)
    assert.equal(view.hasKey, false)
    const empty = abilitiesView(s, {})
    assert.equal(empty.mcpEmpty, false)
    assert.equal(MCP_EMPTY_TEXT, '无 MCP')
  } finally {
    s.done()
  }
})

test('分享统计带的个数：用户自己装的技能、开着的技能（含自带的）、配了和开着的外部工具服务', async () => {
  const { abilityCounts } = await import('../../app/settings/abilities.mjs')
  const view = {
    skills: [{ source: 'bundled', enabled: true }, { source: 'mine', enabled: true }, { source: 'mine', enabled: false }, { source: 'recommended', enabled: false }],
    mcp: [{ enabled: true }, { enabled: false }],
  }
  assert.deepEqual(abilityCounts(view), { skills: 2, skillsOn: 2, mcps: 2, mcpsOn: 1 })
  assert.deepEqual(abilityCounts({}), { skills: 0, skillsOn: 0, mcps: 0, mcpsOn: 0 })
})
