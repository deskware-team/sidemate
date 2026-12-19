// 「能力」页的纯逻辑：技能和外部工具服务的文件放在哪、每行显示什么、小标、第二行文字、
// 搜索次数、tools / mcpStatus 的读写，弹窗表单跟条目怎么换、「测试」「保存」各做什么。
// 不引 electron：node --test 直接测。技能走 app/abilities/skills.mjs、外部工具服务走
// app/abilities/mcp.mjs 的规矩，这里只管拼页面要看的和存状态那两个字段，不另造一套。

import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { t } from '../copy/copy.mjs'
import { errorLineText } from '../copy/line.mjs'
import { dayText } from './day.mjs'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { addMcp, fullServer, loadMcp, readSecrets, removeMcp, setMcpEnabled as toggleMcp, updateMcp } from '../abilities/mcp.mjs'
import { probeLocalMcp, probeMcp } from '../abilities/mcp-probe.mjs'
import { PROVENANCE_FILE_NAME, importSkill, listSkills, removeSkill, setEnabled as recordSkillEnabled } from '../abilities/skills.mjs'
import { appPaths, appRoot } from '../paths.mjs'

const here = dirname(fileURLToPath(import.meta.url))

// 存不上：这一类只有这一句、这一个码（Si907）
const SAVE_FAILED_LINE = errorLineText(t('stops.saveFailed'), 'Si907')

// 没有外部工具服务时列表里那一句话
export const MCP_EMPTY_TEXT = t('abilities.mcpEmpty')

// 路径算法跟任务壳给技能目录的那一套一致：仓库里的 app/skills、程序数据目录下的 skills\
export function abilitiesPaths(root = appRoot(), repo = resolve(here, '..', '..')) {
  const paths = appPaths(root)
  return {
    stateFile: paths.ability,
    mcpFile: paths.mcp,
    bundledDir: join(repo, 'app', 'skills'),
    userDir: paths.skills,
  }
}

// 读整个文件：缺了、坏了都当空对象，别的字段原样留着
function readWhole(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

// 先写临时文件再改名顶上，中途断电不会写坏
function writeWhole(file, raw) {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  writeFileSync(tmp, `${JSON.stringify(raw, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  renameSync(tmp, file)
}

// —————————————————————————————— 技能 ——————————————————————————————

// 自带的技能（写材料、交付前自查、出一期新闻、画流程图，还有说一句就装技能那个）一直开着、页面上不列
//（12-10，照 Grok Bot 不展示自带的）：「技能」那块只列用户自己装的（导入的、在对话里让伙伴装的）。
// 没有就一句空状态
export const SKILLS_EMPTY_TEXT = t('abilities.skillsEmpty')

// 我加的技能第二行：SKILL.md 的修改日期写成「导入于 12 月 3 日」（day.mjs，跟设置窗别处一样）
export function importedAtText(at, now = Date.now()) {
  return t('abilities.imported', { date: skillDay(at, now) })
}

// 日子：读不到修改时间就按今天
function skillDay(at, now = Date.now()) {
  return dayText(Number.isFinite(at) ? at : now, { now })
}

// AI 装的能力和技能放在一起的那份来历说明
export { PROVENANCE_FILE_NAME }
// 只认 GitHub 公开仓库的地址
const GITHUB_REPO_RE = /^https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9_.-]*)\/([A-Za-z0-9][A-Za-z0-9_.-]*?)(?:\.git)?\/?$/
// 提交号：GitHub 给的是一串十六进制
const COMMIT_RE = /^[0-9a-f]{7,40}$/i

// 只放行 GitHub 仓库的地址：别的地址不给点
export function allowedRepoUrl(url) {
  const text = typeof url === 'string' ? url.trim() : ''
  if (!/^https:\/\/github\.com\//i.test(text)) return ''
  return text
}

// 读技能文件夹里的 origin.json：读不出来、字段类型不对、地址不是 GitHub，都当没有这份说明
export function readProvenance(dir) {
  const path = join(String(dir ?? ''), PROVENANCE_FILE_NAME)
  let raw = null
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const source = typeof raw.source === 'string' ? raw.source.trim() : ''
  const match = GITHUB_REPO_RE.exec(source)
  if (!match) return null
  // 哪个字段类型不对，这份说明就不可信，当没有
  for (const key of ['license', 'commit', 'installedAt', 'by']) {
    if (raw[key] !== undefined && typeof raw[key] !== 'string') return null
  }
  const license = String(raw.license ?? '').trim()
  const commit = String(raw.commit ?? '').trim()
  return {
    source,
    owner: match[1],
    repo: match[2],
    repoText: `github.com/${match[1]}/${match[2]}`,
    url: `https://github.com/${match[1]}/${match[2]}`,
    license: license === '' ? t('abilities.noLicense') : t('abilities.license', { name: license }),
    commit: COMMIT_RE.test(commit) ? commit : '',
    installedAt: String(raw.installedAt ?? '').trim(),
    by: String(raw.by ?? '').trim(),
  }
}

// 装的那一天：来历里写了安装时间就用它，没写就照 SKILL.md 的修改日期
function installedDay(prov, skill) {
  const at = parseTime(prov.installedAt)
  if (at) return dayText(at.getTime())
  return skillDay(mtimeOf(join(String(skill.dir ?? ''), 'SKILL.md')))
}

// 认时间：认 ISO 那种写法
function parseTime(text) {
  if (typeof text !== 'string' || text.trim() === '') return null
  const date = new Date(text.trim())
  if (Number.isNaN(date.getTime())) return null
  return date
}

// 我加的技能第二行：AI 按用户的话装的写「对话中安装于 MM-DD，仓库，许可证 X」，
// 仓库那一段能点；没有 origin.json 的照旧写「导入于 MM-DD」。几段之间用「，」（页面那边同一个），设置里的行不用「· 」隔开。
export function mineNoteParts(skill) {
  const one = skill && typeof skill === 'object' ? skill : {}
  const prov = readProvenance(String(one.dir ?? ''))
  if (!prov) return null
  const title = prov.commit !== ''
    ? t('abilities.commit', { commit: prov.commit.slice(0, 7) })
    : t('abilities.openRepo')
  return [
    { text: t('abilities.aiInstalled', { date: installedDay(prov, one) }) },
    { text: prov.repoText, url: prov.url, title },
    { text: prov.license },
  ]
}

// 一个文件的修改时间，读不到就不写日子
function mtimeOf(path) {
  try {
    return statSync(path).mtimeMs
  } catch {
    return NaN
  }
}

// 第二行字：写导入日期（导入时记了来处的，后面接上来自哪个文件夹或压缩包：同名的两个才分得清）
// 伙伴替用户存的（partner）：写「伙伴存于 某天」
export function skillNote(skill) {
  const one = skill && typeof skill === 'object' ? skill : {}
  const at = mtimeOf(join(String(one.dir ?? ''), 'SKILL.md'))
  const from = one.from && typeof one.from.name === 'string' && one.from.name !== '' ? one.from : null
  if (from && from.kind === 'partner') return t('abilities.partnerSaved', { date: skillDay(at) })
  const day = importedAtText(at)
  if (!from) return day
  return `${day}，${t(from.kind === 'zip' ? 'abilities.fromZip' : 'abilities.fromFolder', { name: from.name })}`
}

// 技能列表每行（只有用户自己装的）：名字、第二行字、右边「删除」和开关
export function skillRows(list) {
  return (Array.isArray(list) ? list : []).filter((skill) => skill && skill.source === 'mine')
    .map((skill) => {
      const parts = mineNoteParts(skill)
      return {
        id: String(skill.id ?? ''),
        source: 'mine',
        name: String(skill.name ?? ''),
        note: parts ? parts.map((one) => one.text).join('，') : skillNote(skill),
        // 第二行分成几段：仓库那一段能点，其余就是字
        parts: parts || [],
        enabled: skill.enabled !== false,
        removable: true,
        buttons: [{ id: 'remove', label: t('abilities.remove') }],
      }
    })
}

// 技能开关：只记状态，文件里别的字段不动；自带的关不掉，只认用户自己装的
export function setSkillEnabled(stateFile, source, id, on) {
  if (source !== 'mine') return
  recordSkillEnabled(stateFile, 'mine', String(id ?? ''), on === true)
}

// 导入技能：结果原样带回，界面只挑 ok / problems 用
// stateFile 给了就把改过的名字记成显示名：界面上还是用户自己起的那个名
export function importUserSkill(userDir, from, stateFile = '') {
  return importSkill(String(from ?? ''), userDir, { stateFile: String(stateFile ?? '') })
}

// 删技能：只能删我加的那批
export function removeUserSkill(userDir, id) {
  return removeSkill(userDir, String(id ?? ''))
}

// —————————————————————————————— 联网搜索 ——————————————————————————————

// tools 字段只存「允许访问本地网络」这一个开关；用不用由任务壳决定（app/abilities/launch.mjs）。
// 联网搜索 0.4.1 起、读网页 0.5 起都没有开关（12-11：联网几行并成一行，跟 Grok Bot 一样内置的不让关），
// 以前存下的 search / fetch: false 不再认
export function loadTools(file) {
  const tools = readWhole(file).tools
  const safe = tools && typeof tools === 'object' && !Array.isArray(tools) ? tools : {}
  // 「允许访问本地网络」默认关：开着模型才能读本机和局域网里的网页
  return { localNet: typeof safe.localNet === 'boolean' ? safe.localNet : false }
}

// 记那个开关：只动 tools 字段，skills / mcp 等别的字段原样留着（tools 里以前存的别的键也原样留着）
export function saveTool(file, name, on) {
  if (name !== 'localNet') return { ok: false, message: t('common.badConfig'), tools: loadTools(file) }
  const raw = readWhole(file)
  const old = raw.tools && typeof raw.tools === 'object' && !Array.isArray(raw.tools) ? raw.tools : {}
  raw.tools = { ...old, localNet: on === true }
  writeWhole(file, raw)
  return { ok: true, message: '', tools: loadTools(file) }
}

// 「联网」卡（12-11：联网搜索、读取网页、读取打不开的网页三行并成一行「联网搜索和读网页」）：
// 一行搜索和读网页，没有开关，右边写现在走哪家（options.searchRoute：'deepseek' / 'sidepass' / 没有），
// 没有就灰着写搜索要先配好哪个（读网页不用钥匙，照样能读）。本机读不到的网页由模型自己换通行证 / DeepSeek
// 那条线再读一次（app/abilities/deepseek-tools.mjs 的 fetch_blocked_page），算在这一行里，不单列。
// 下面是「允许访问本地网络」开关（第二行写打开以后会怎样）、识别扫描件和图片。
// 用了几次看用量页「用到的工具」，这里不写
const SEARCH_STATUS = { deepseek: 'abilities.searchByDeepseek', sidepass: 'abilities.searchByPass' }
export function toolRows(tools, options = {}) {
  const safe = tools && typeof tools === 'object' ? tools : {}
  const route = SEARCH_STATUS[options.searchRoute] ? options.searchRoute : null
  const builtin = [{ text: t('abilities.tagBuiltin'), kind: 'bg' }]
  return [
    {
      id: 'search',
      name: t('abilities.search'),
      badges: builtin,
      toggle: false,
      status: t(route ? SEARCH_STATUS[route] : 'abilities.searchNeedSetup'),
      statusMuted: !route,
    },
    // 「允许访问本地网络」：默认关
    {
      id: 'localNet',
      name: t('abilities.localNet'),
      badges: builtin,
      note: t('abilities.localNetNote'),
      enabled: safe.localNet === true,
      disabled: false,
    },
    // 识别扫描件和图片：模型自己决定什么时候用（app/abilities/deepseek-tools.mjs）。
    // 没有开关；默认模型不是通行证或 DeepSeek 时用不了，灰着写怎样才能用。
    // 能用时右边不写（由谁提供跟上面那行一样，写一次就够）
    {
      id: 'ocr',
      name: t('abilities.ocr'),
      badges: builtin,
      toggle: false,
      status: TOOLS_STATUS[options.toolsRoute] ? '' : t('abilities.toolsNeedSetup'),
      statusMuted: !TOOLS_STATUS[options.toolsRoute],
    },
    // 检索电脑里的文件（0.5.1，app/files/find.mjs）：没有开关、没有第二行，右边「修改范围」点开小窗。
    // options.findScopes 是 [{ path, name }]（app/files/scopes.mjs 的 scopeRows）；不是 Windows 不摆这一行
    ...(Array.isArray(options.findScopes) && (options.platform ?? process.platform) === 'win32' ? [findRow(builtin, options.findScopes)] : []),
  ]
}

// 那一行的第二行：现在在哪几个地方找（最多三个都写出来，超过三个写前两个加总数；一个都没有就说找不了）
function findRow(badges, scopes) {
  const list = (Array.isArray(scopes) ? scopes : []).filter(Boolean)
  const names = list.map((one) => String(one.name ?? '')).filter(Boolean)
  const note = !names.length
    ? t('abilities.findNoScope')
    : names.length <= 3
      ? t('abilities.findWhere', { list: names.join('、') })
      : t('abilities.findWhereMore', { first: names.slice(0, 2).join('、'), count: names.length })
  return { id: 'find', name: t('abilities.find'), badges, toggle: false, note, buttons: [{ id: 'find-edit', label: t('abilities.findEdit') }] }
}
const TOOLS_STATUS = { deepseek: 'abilities.searchByDeepseek', sidepass: 'abilities.searchByPass' }

// —————————————————————————————— 外部工具服务 ——————————————————————————————

// 测过的结果记在 mcp.json 的 mcpStatus 里；条目自己只留那几个字段，不把结果塞进条目
export function loadMcpStatus(file) {
  const status = readWhole(file).mcpStatus
  const safe = status && typeof status === 'object' && !Array.isArray(status) ? status : {}
  const out = {}
  for (const [id, one] of Object.entries(safe)) {
    if (!one || typeof one !== 'object') continue
    out[id] = {
      ok: one.ok === true,
      tools: Number.isFinite(one.tools) ? one.tools : 0,
      message: typeof one.message === 'string' ? one.message : '',
      at: Number.isFinite(one.at) ? one.at : 0,
    }
  }
  return out
}

// 记一条测过的结果，只动 mcpStatus 字段；status 给 null 就是没测过（把旧结果清掉）
export function saveMcpStatus(file, id, status) {
  const key = String(id ?? '')
  if (!key) return { ok: false }
  const raw = readWhole(file)
  const map = raw.mcpStatus && typeof raw.mcpStatus === 'object' && !Array.isArray(raw.mcpStatus) ? { ...raw.mcpStatus } : {}
  if (status) map[key] = status
  else delete map[key]
  raw.mcpStatus = map
  writeWhole(file, raw)
  return { ok: true }
}

// 第二行字：未测试 / 已连接 N 个工具 / 没测通还是存下了（设置里的行不用「· 」隔开）
export function mcpNote(entry, status) {
  if (!status || typeof status !== 'object') return t('abilities.mcpNotTested')
  if (status.ok !== true) return t('common.savedUnverified')
  return t('abilities.mcpOk', { count: status.tools })
}

// 服务列表每行：名字、「我加的」小标、第二行字、右边「改」和开关
export function mcpRows(entries, statusMap = {}) {
  const map = statusMap && typeof statusMap === 'object' ? statusMap : {}
  return (Array.isArray(entries) ? entries : []).filter(Boolean).map((entry) => ({
    id: String(entry.id ?? ''),
    name: String(entry.name ?? ''),
    badge: { text: t('abilities.tagMine'), kind: 'bg' },
    note: mcpNote(entry, map[entry.id]),
    enabled: entry.enabled !== false,
    buttons: [{ id: 'edit', label: t('common.edit') }],
  }))
}

// 服务开关：只改 enabled，钥匙和别的字段不动
export function setMcpEnabled(file, id, on) {
  return toggleMcp(file, String(id ?? ''), on === true)
}

// 删一条：条目和钥匙串里的钥匙一起删，测过的结果也不留
export function removeMcpEntry(file, id, keyring) {
  const key = String(id ?? '')
  const back = removeMcp(file, key, keyring)
  if (back.ok) {
    const raw = readWhole(file)
    if (raw.mcpStatus && typeof raw.mcpStatus === 'object' && key in raw.mcpStatus) {
      delete raw.mcpStatus[key]
      writeWhole(file, raw)
    }
  }
  return back
}

// —————————————————————————————— 弹窗 ——————————————————————————————

const str = (raw) => (typeof raw === 'string' ? raw : '')

// 条目换成弹窗表单。网址型一排排请求头、本机程序型一排排环境变量（名字 + 值），照 dsh 的写法摆。
// 存过的值原文回页面（看得见才查得出自己填的少了 Bearer；跟服务商给的配置文件一样是明文），
// 网址也给带钥匙的完整那个。full 是合好密文的完整那份；钥匙串读不出来时没有 full，值是空的、网址是打了码的。
// 新建的给一排空着的 Authorization。
export function mcpForm(entry = null, full = null) {
  const src = entry && typeof entry === 'object' ? entry : {}
  const stdio = src.type === 'stdio'
  const values = full && typeof full === 'object' ? (stdio ? full.env : full.headers) : null
  const rows = (map) => Object.keys(map && typeof map === 'object' ? map : {}).map((name) => ({ name, value: str(values?.[name]) }))
  return {
    id: str(src.id),
    name: str(src.name),
    type: stdio ? 'stdio' : 'http',
    url: stdio ? '' : str(full?.url) || str(src.url),
    headers: stdio ? [] : src.id ? rows(src.headers) : [{ name: 'Authorization', value: '' }],
    command: stdio ? str(src.command) : '',
    args: stdio && Array.isArray(src.args) ? src.args.join('\n') : '',
    env: stdio ? rows(src.env) : [],
    enabled: src.enabled !== false,
  }
}

// 本机程序的参数：表单里一行一个，存盘时去掉空行
export function argsFromForm(text) {
  return String(text ?? '').split(/\r?\n/).map((one) => one.trim()).filter((one) => one !== '')
}

// 表单收成完整的一份（钥匙原文都在里面），测试和保存用同一份：照页面上看到的收——
// 存过的值本来就显示在页面上，清空了就是不要了；名字空着、值空着的那一排不要。
// 网址还是打了码的那个（钥匙串读不出来时页面上只有这个）就用存着的完整网址。名称没填就拿主机名或程序名。
export function serverFromForm(form, current = null, secrets = null) {
  const src = form && typeof form === 'object' ? form : {}
  const old = current ? fullServer(current, secrets) : null
  const toMap = (rows) => {
    const out = {}
    for (const row of Array.isArray(rows) ? rows : []) {
      const name = str(row?.name).trim()
      const value = str(row?.value).trim()
      if (name !== '' && value !== '') out[name] = value
    }
    return out
  }
  const name = str(src.name).trim()
  if (src.type === 'stdio') {
    const command = str(src.command).trim()
    return { name: name || (command ? basename(command, extname(command)) : ''), enabled: src.enabled !== false, type: 'stdio', command, args: argsFromForm(src.args), env: toMap(src.env) }
  }
  const typed = str(src.url).trim()
  const url = old?.type === 'http' && current.url === typed ? old.url : typed
  let host = ''
  try {
    host = new URL(url).hostname
  } catch {
    host = ''
  }
  return { name: name || host, enabled: src.enabled !== false, type: 'http', url, headers: toMap(src.headers) }
}

// 正在改的那一条和它的密文（钥匙串读不出来就当没存过值）
function currentOf(file, id, keyring) {
  const key = String(id ?? '')
  const current = key ? loadMcp(file).find((one) => one.id === key) ?? null : null
  if (!current) return { key, current: null, secrets: null }
  let secrets = null
  try {
    secrets = readSecrets(current, keyring)
  } catch {
    secrets = null
  }
  return { key, current, secrets }
}

// 「测试」：照表单合出来的那一份连一遍（跟交给 dsh 的同一份），只测不存。钥匙不进返回值、不进日志。
export async function probeForm(file, form, keyring) {
  const { current, secrets } = currentOf(file, form?.id, keyring)
  const server = serverFromForm(form, current, secrets)
  if (server.type === 'stdio') return probeLocalMcp({ command: server.command, args: server.args, env: server.env })
  return probeMcp({ url: server.url, headers: server.headers })
}

// 「保存」：填了什么存什么，测没测过、测没测通都能存（网址、程序这种必填的没填才拦）。
// test 是页面上最后一次「测试」的结果（测完又改了表单就不带）：通了记「已连接 N 个工具」，
// 没通记下来，那一行写「没测通，先存下了」；没带就是没测过，旧的结果清掉。
export function saveMcpForm(file, form, test, keyring) {
  const src = form && typeof form === 'object' ? form : {}
  const { key, current, secrets } = currentOf(file, src.id, keyring)
  if (key && !current) return { ok: false, errors: [t('common.badConfig')], detail: `no entry: ${key}` }
  let back
  try {
    const server = serverFromForm(src, current, secrets)
    back = current ? updateMcp(file, current.id, server, keyring) : addMcp(file, server, keyring)
  } catch {
    // 写盘失败：存不上只有这一句、这一个码（Si907）
    return { ok: false, errors: [SAVE_FAILED_LINE] }
  }
  if (!back.ok) return { ok: false, errors: back.errors?.length ? back.errors : [SAVE_FAILED_LINE], detail: back.detail || '' }
  const tested = test && typeof test === 'object' && typeof test.ok === 'boolean' ? test : null
  const count = Array.isArray(tested?.tools) ? tested.tools.length : Number.isFinite(tested?.tools) ? tested.tools : 0
  saveMcpStatus(file, back.id, tested ? { ok: tested.ok, tools: tested.ok ? count : 0, message: str(tested.message), at: Date.now() } : null)
  return { ok: true, id: back.id, errors: [] }
}

// 弹窗要的那份表单（存过的值带原文）
export function mcpDialogPayload(file, id, keyring) {
  const { key, current, secrets } = currentOf(file, id, keyring)
  if (key && !current) return { ok: false, errors: [t('common.badConfig')] }
  return { ok: true, form: mcpForm(current, current && secrets ? fullServer(current, secrets) : null) }
}

// —————————————————————————————— 整页 ——————————————————————————————

// 整页的数据：技能行、联网搜索两行、服务行和空状态那句话
// 分享统计数据里带的几个数（想知道大家装了多少技能、配了多少外部工具服务）：只有个数，不带名字。
// skills / skillsOn 是用户自己装的技能、其中开着的（自带的一直开、不算，12-10），mcps / mcpsOn 是配了、开着的外部工具服务
export function abilityCounts(view) {
  const skills = (Array.isArray(view?.skills) ? view.skills : []).filter((one) => one?.source === 'mine')
  const mcp = Array.isArray(view?.mcp) ? view.mcp : []
  return {
    skills: skills.length,
    skillsOn: skills.filter((one) => one.enabled).length,
    mcps: mcp.length,
    mcpsOn: mcp.filter((one) => one.enabled).length,
  }
}

export function abilitiesView(paths, options = {}) {
  const p = paths && typeof paths === 'object' ? paths : {}
  const stateFile = String(p.stateFile ?? '')
  const mcpFile = String(p.mcpFile ?? stateFile)
  // 自带的不列：只读用户自己装的那个目录
  const skills = listSkills({ userDir: p.userDir, stateFile })
  const entries = loadMcp(mcpFile)
  return {
    skills: skillRows(skills),
    skillsEmptyText: SKILLS_EMPTY_TEXT,
    tools: toolRows(loadTools(stateFile), {
      searchRoute: options.searchRoute ?? null,
      toolsRoute: options.toolsRoute ?? null,
      findScopes: options.findScopes,
    }),
    hasKey: options.hasKey === true,
    mcp: mcpRows(entries, loadMcpStatus(mcpFile)),
    mcpEmpty: entries.length === 0,
    mcpEmptyText: MCP_EMPTY_TEXT,
  }
}
