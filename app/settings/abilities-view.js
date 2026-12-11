// 「能力」页和「加一个 MCP」弹窗（界面上叫「外部工具（MCP）」，12-10 要写明 MCP）：只管摆界面、收输入、调 IPC。
// 这一页跑在沙箱渲染进程里，引不了带 node 模块的文件，纯逻辑都在主进程那边，这里只 import 同目录的浏览器模块：
// 纯逻辑都在主进程那边（app/settings/abilities.mjs），这里只管看得见的样子。
// 样子：三张列表卡加弹窗，弹窗 480 宽、块间距 16、内边距 24、圆角 12。
// Esc 和滚动那条线这两件共用事放在 overlay.js 里，跟另外两个弹窗同一套。

import { makeEscStack, markScroll } from './overlay.js'
import { openAskDialog } from './ask-view.js'
import { t } from '../copy/copy.mjs'

// 跟 app/settings/abilities.mjs 里同一套话（渲染进程引不了那个文件，这里抄一份）
const MCP_EMPTY_TEXT = t('abilities.mcpEmpty')
const SKILLS_EMPTY_TEXT = t('abilities.skillsEmpty')
const AUTH_PLACEHOLDER = t('mcp.authPlaceholder')
const HOW_TO_FILL_TEXT = t('mcp.howToText')
const MCP_WARN_TEXT = t('mcp.warn')

// 摆一个节点：class / text / checked / disabled / value / on 开头的事件，其余走属性（权限那一块 ./perms-view.js 也用）
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag)
  for (const [name, value] of Object.entries(props || {})) {
    if (name === 'class') node.className = value
    else if (name === 'text') node.textContent = value
    else if (name === 'checked') node.checked = value === true
    else if (name === 'hidden') node.hidden = value === true
    else if (name === 'disabled') node.disabled = value === true
    else if (name === 'value') node.value = value ?? ''
    else if (name.startsWith('on') && typeof value === 'function') node.addEventListener(name.slice(2), value)
    else node.setAttribute(name, value)
  }
  node.append(...children.filter(Boolean))
  return node
}

// 开关：32×18 的轨条加圆点，勾上墨底白点滑到右边
function switchBox(checked, onChange, disabled = false) {
  const input = el('input', { type: 'checkbox', checked, onchange: () => onChange(input.checked) })
  return el('label', { class: `switch${disabled ? ' off' : ''}` }, input, el('span', { class: 'track' }))
}

// —————————————————————————————— 页面 ——————————————————————————————

// 第二行：能点的那一段（仓库地址）单独摆一个按钮，其余就是字；几段之间用「，」（跟 abilities.mjs 拼 note 同一个）
function noteNode(row, handlers) {
  const parts = Array.isArray(row.parts) ? row.parts.filter(Boolean) : []
  if (parts.length === 0) {
    const props = { class: 'note', text: row.note || '' }
    if (row.note) props.title = row.note
    return el('p', props)
  }
  const node = el('p', { class: 'note' })
  parts.forEach((part, index) => {
    if (index > 0) node.append(document.createTextNode('，'))
    if (part.url) {
      node.append(el('button', {
        type: 'button',
        class: 'textlink',
        text: part.text,
        title: part.title || part.text,
        onclick: () => handlers?.onLink?.(part.url, row),
      }))
    } else {
      node.append(document.createTextNode(part.text))
    }
  })
  node.title = row.note || ''
  return node
}

// 一行：第一行名字加小标，第二行一句话（超长省略号，全文放 title）；右边小按钮和开关
function entryRow(row, handlers) {
  const text = el('div', { class: 'text' })
  const name = el('p', { class: 'name', text: row.name || '' })
  for (const badge of row.badges || []) name.append(el('span', { class: 'tag', text: badge.text }))
  // 没有第二行就不摆（空的一行也占地方）
  text.append(name)
  if (row.note || row.parts?.length) text.append(noteNode(row, handlers))
  const side = el('div', { class: 'side' })
  for (const one of row.buttons || []) {
    side.append(el('button', {
      type: 'button',
      class: 'btn',
      text: one.label,
      onclick: () => handlers?.onButton?.(one.id, row),
    }))
  }
  if (row.toggle !== false) side.append(switchBox(row.enabled === true, (on) => handlers?.onToggle?.(row, on), row.disabled === true))
  // 没有开关的那种（联网搜索）：右边写一句现在的状态
  else if (row.status) side.append(el('span', { class: `state${row.statusMuted ? ' muted' : ''}`, text: row.status }))
  const item = el('li', {}, text, side)
  return item
}

// 画一整张列表：没条目时摆一句空状态的话
function renderList(selector, rows, emptyText, handlers) {
  const list = document.querySelector(selector)
  if (!list) return
  list.replaceChildren()
  if (!rows || rows.length === 0) {
    list.append(el('li', { class: 'empty', text: emptyText || '' }))
    return
  }
  for (const row of rows) list.append(entryRow(row, handlers))
}

// 画整页：技能（只有自己装的，没有就一句空状态）、联网搜索、MCP 三张卡
export function renderAbilities(view, handlers = {}) {
  const safe = view || {}
  renderList('#ab-skills', safe.skills, safe.skillsEmptyText || SKILLS_EMPTY_TEXT, {
    onButton: (id, row) => handlers?.onSkillButton?.(id, row),
    onToggle: (row, on) => handlers?.onSkillToggle?.(row, on),
    onLink: (url, row) => handlers?.onSkillLink?.(url, row),
  })
  renderList('#ab-tools', safe.tools, '', {
    onToggle: (row, on) => handlers?.onToolToggle?.(row, on),
    onButton: (id, row) => handlers?.onToolButton?.(id, row),
  })
  renderList('#ab-mcp', safe.mcp, safe.mcpEmptyText || MCP_EMPTY_TEXT, {
    onButton: (id, row) => handlers?.onMcpButton?.(id, row),
    onToggle: (row, on) => handlers?.onMcpToggle?.(row, on),
  })
}

// 导入失败的问题清单：摆在「＋ 导入技能」按钮下面，一行一句红字
export function renderImportProblems(problems) {
  const box = document.querySelector('#ab-import-problems')
  if (!box) return
  box.replaceChildren()
  for (const one of Array.isArray(problems) ? problems : []) {
    box.append(el('li', { text: String(one ?? '') }))
  }
}

// —————————————————————————————— 弹窗 ——————————————————————————————

// 一小段哈希：给表单算指纹用（只在这里和页面内存里过一下，不往外传）
function shortHash(text) {
  let h = 5381
  for (const ch of String(text)) h = ((h * 33) ^ ch.codePointAt(0)) >>> 0
  return h.toString(36)
}

// 开着的那个弹窗：同一时间只开一个（连点「＋ 加一个 MCP」会叠出好几个一样的）
let openOverlay = null

// { 名: 值 } 换成一排排 [{ name, value }]
const pairsOf = (map) => Object.entries(map && typeof map === 'object' ? map : {}).map(([name, value]) => ({ name, value: String(value ?? '') }))

// 一排排「名字 + 值」：请求头、环境变量都用它，照 dsh 的写法一个名字一个值。
// 值是明文（看得见才查得出少填了 Bearer），存过的原文直接填在框里；名字空着的那一排不算。
// 名字是 Authorization 的那一排，值框灰字提示「例如 Bearer 你的密钥」（名字改了跟着变）。
function pairList() {
  const box = el('div', {})
  let rows = []
  const add = (one = {}) => {
    const nameInput = el('input', { type: 'text', value: one.name || '', spellcheck: 'false' })
    const valueInput = el('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', value: one.value || '' })
    const hint = () => valueInput.setAttribute('placeholder', nameInput.value.trim().toLowerCase() === 'authorization' ? AUTH_PLACEHOLDER : '')
    hint()
    nameInput.addEventListener('input', hint)
    const row = { nameInput, valueInput }
    row.node = el('div', { class: 'keyrow' },
      el('label', { class: 'keyname' }, el('span', { class: 'klabel', text: t('common.name') }), nameInput),
      el('label', { class: 'keyvalue' }, el('span', { class: 'klabel', text: t('mcp.labelKeyValue') }), valueInput),
      el('button', { type: 'button', class: 'textlink', text: t('common.delete'), onclick: () => {
        rows = rows.filter((other) => other !== row)
        row.node.remove()
      } }))
    rows.push(row)
    box.append(row.node)
  }
  return {
    el: box,
    add,
    // 整个换掉（打开时、粘贴配置填回来时）：一排都没有就留一排空的
    set(list) {
      rows = []
      box.replaceChildren()
      const items = Array.isArray(list) ? list.filter(Boolean) : []
      for (const one of items.length ? items : [{}]) add(one)
    },
    value: () => rows.map((row) => ({ name: row.nameInput.value.trim(), value: row.valueInput.value })).filter((one) => one.name !== ''),
  }
}

// 「加一个 MCP」弹窗：改条目也用它。payload.form 由主进程给，存好了回调 onSaved 重画这一页。
// 底下两个钮：「测试」只测不存，「保存」填了什么存什么（测没测通都能存）。
// 已经开着一个就不再开，留着那个
export function openMcpDialog(payload, { onSaved, onRemove } = {}) {
  if (openOverlay && openOverlay.parentNode === document.body) return
  const safe = payload || {}
  const form = { ...(safe.form || {}) }

  const overlay = el('div', { class: 'overlay' })
  openOverlay = overlay
  // Esc 关这个弹窗；关掉时把 keydown 监听撤掉
  const stack = makeEscStack(document)
  let release = () => {}
  const close = () => {
    overlay.remove()
    release()
  }
  release = stack.push({ close })

  const title = el('h2', { text: form.id ? t('common.titleEdit', { name: form.name || '' }) : t('mcp.titleAdd') })

  // 最后一次「测试」的结果，连同那时表单的指纹：测完又改了，保存时就不带这个结果
  let tested = null
  // 新加时粘贴了好几个服务：留在粘贴那一页，一起测、一起存；batchTests 记每个的测试结果
  let batch = []
  let batchTests = new Map()
  let busy = false

  // 怎么连：填网址 / 本机程序 / 粘贴配置
  const MODES = ['url', 'local', 'paste']
  let mode = form.type === 'stdio' ? 'local' : 'url'
  // 现在填的是哪一种：本机程序那一页是 stdio，别的是网址型
  const transport = () => (mode === 'local' ? 'stdio' : 'http')
  const modeButtons = [
    { id: 'url', label: t('mcp.modeUrl') },
    { id: 'local', label: t('mcp.modeLocal') },
    { id: 'paste', label: t('mcp.modeConfig') },
  ].map((one) => el('button', { type: 'button', class: 'segbtn', text: one.label, onclick: () => pickMode(one.id) }))
  const modeSeg = el('div', { class: 'seg', role: 'group' }, ...modeButtons)
  function pickMode(value) {
    mode = value
    modeButtons.forEach((button, index) => button.classList.toggle('on', MODES[index] === value))
    pasteBox.hidden = value !== 'paste'
    nameField.hidden = value === 'paste'
    urlField.hidden = value !== 'url'
    headerField.hidden = value !== 'url'
    localFields.forEach((one) => { one.hidden = value !== 'local' })
    pasteResult.replaceChildren()
    if (value === 'paste') {
      pasteArea.value = ''
      batch = []
    }
    // 换了一页，上一次「测试」的结果（红字、几个工具）作废：收起来
    probeCard.hidden = true
  }

  // 名字和网址
  const nameInput = el('input', { type: 'text', value: form.name || '', spellcheck: 'false' })
  const urlInput = el('input', { type: 'text', value: form.url || '', spellcheck: 'false' })
  const nameField = el('label', { class: 'field' }, el('span', { class: 'flabel', text: t('common.name') }), nameInput)
  const urlField = el('label', { class: 'field' }, el('span', { class: 'flabel', text: t('mcp.labelUrl') }), urlInput)

  // 请求头：一排一个，跟服务商配置里的 headers 一样（钥匙一般就在 Authorization 里）
  const headerList = pairList()
  headerList.set(form.headers)
  const headerField = el('div', { class: 'field' },
    el('span', { class: 'flabel', text: t('mcp.labelHeaders') }),
    headerList.el,
    el('button', { type: 'button', class: 'textlink addrow', text: t('mcp.addRow'), onclick: () => headerList.add() }))

  // 本机程序那一页：程序（完整路径或 npx 这类名字）、参数一行一个、环境变量一排一个
  const commandInput = el('input', { type: 'text', value: form.command || '', spellcheck: 'false', placeholder: t('mcp.commandPlaceholder') })
  const argsArea = el('textarea', { class: 'area', rows: '3', spellcheck: 'false' })
  argsArea.value = form.args || ''
  const envList = pairList()
  envList.set(form.env)
  const localFields = [
    el('label', { class: 'field' }, el('span', { class: 'flabel', text: t('mcp.labelCommand') }), commandInput),
    el('label', { class: 'field' }, el('span', { class: 'flabel', text: t('mcp.labelArgs') }), argsArea),
    el('div', { class: 'field' },
      el('span', { class: 'flabel', text: t('mcp.labelEnv') }),
      envList.el,
      el('button', { type: 'button', class: 'textlink addrow', text: t('mcp.addRow'), onclick: () => envList.add() })),
  ]

  // 粘贴配置那一页：一个多行框，贴进去自动解析（整段 mcpServers、其中一条、单个服务都认）
  const pasteArea = el('textarea', { class: 'area', rows: '4', spellcheck: 'false', placeholder: t('mcp.configPlaceholder') })
  const pasteResult = el('div', { class: 'pasteresult' })
  const pasteBox = el('label', { class: 'field', hidden: true }, el('span', { class: 'flabel', text: t('mcp.labelConfig') }), pasteArea, pasteResult)
  let pasteTimer = 0
  pasteArea.addEventListener('input', () => {
    clearTimeout(pasteTimer)
    pasteTimer = setTimeout(runPaste, 350)
  })
  async function runPaste() {
    const text = pasteArea.value.trim()
    pasteResult.replaceChildren()
    probeCard.hidden = true
    batch = []
    batchTests = new Map()
    if (!text) return
    const back = await window.settings.abilitiesParse(text)
    const parsed = back && typeof back === 'object' ? back : {}
    const entries = Array.isArray(parsed.entries) ? parsed.entries.filter(Boolean) : []
    const problems = (Array.isArray(parsed.problems) ? parsed.problems : []).filter(Boolean).map((one) => `${one.name ? `${one.name}：` : ''}${one.message ?? ''}`)
    for (const line of problems) pasteResult.append(el('p', { text: line }))
    if (entries.length === 0) return
    if (entries.length > 1 && !form.id) {
      batch = entries
      pasteResult.append(el('p', { class: 'ok', text: t('mcp.multiFound', { count: entries.length, names: entries.map((one) => one.name).join('、') }) }))
      return
    }
    // 只有一个（或者正在改某一条）：填回「填写网址」或「本机程序」那一页，一排排请求头 / 环境变量原样带上
    fillFrom(entries[0])
    problem.textContent = entries.length > 1 ? t('mcp.multiPaste', { count: entries.length }) : problems[0] || ''
  }
  function fillFrom(entry) {
    nameInput.value = String(entry.name ?? '')
    if (entry.type === 'stdio') {
      commandInput.value = String(entry.command ?? '')
      argsArea.value = (Array.isArray(entry.args) ? entry.args : []).map((one) => String(one)).join('\n')
      envList.set(pairsOf(entry.env))
      pickMode('local')
    } else {
      urlInput.value = String(entry.url ?? '')
      headerList.set(pairsOf(entry.headers))
      pickMode('url')
    }
  }

  // 这一次「测试」/「保存」交给主进程的那份：照 dsh 的写法，一排排名字和值
  function formPayload() {
    const base = { id: form.id || '', name: nameInput.value, enabled: form.enabled !== false }
    if (transport() === 'stdio') return { ...base, type: 'stdio', command: commandInput.value.trim(), args: argsArea.value, env: envList.value() }
    return { ...base, type: 'http', url: urlInput.value.trim(), headers: headerList.value() }
  }
  // 粘贴来的一个服务换成同样的一份
  function entryForm(entry) {
    const base = { id: '', name: String(entry.name ?? ''), enabled: true }
    if (entry.type === 'stdio') return { ...base, type: 'stdio', command: String(entry.command ?? ''), args: (entry.args || []).join('\n'), env: pairsOf(entry.env) }
    return { ...base, type: 'http', url: String(entry.url ?? ''), headers: pairsOf(entry.headers) }
  }
  // 表单的指纹（名字不算）：测完又改了网址、请求头、程序这些，测的结果就不算数
  const fingerprint = () => shortHash(JSON.stringify({ ...formPayload(), name: '' }))

  // 测了以后的白卡：通了勾一下写有几个工具，没通写红字原因；好几个就一个一行，前面带名字
  const probeCard = el('div', { class: 'probe', hidden: true })
  function showProbe(list) {
    probeCard.hidden = false
    probeCard.replaceChildren(...list.flatMap(({ prefix = '', result }) => (result.ok === true
      ? [
          el('p', { class: 'okline', text: `${prefix}${t('mcp.testOk', { count: (result.tools || []).length })}` }),
          (result.tools || []).length ? el('p', { class: 'tools', text: result.tools.join('、') }) : null,
        ]
      : [el('p', { class: 'badline', text: `${prefix}${result.message || t('stops.mcpOther')}` })])).filter(Boolean))
  }

  // 底下：改条目时最左边「删除 MCP」；「填写说明」点开一段说明；右边「测试」「保存」
  const problem = el('span', { class: 'result bad', role: 'status' })
  const removeLink = form.id
    ? el('button', { type: 'button', class: 'textlink deletelink', text: t('mcp.removeLink'), onclick: async () => {
        const yes = await openAskDialog({ text: t('mcp.removeConfirm', { name: form.name || form.id }), ok: t('common.delete'), cancel: t('common.cancel'), danger: true })
        if (!yes) return
        if (typeof onRemove === 'function') onRemove(form, close)
      } })
    : null
  const howtoText = el('p', { class: 'howto', text: HOW_TO_FILL_TEXT, hidden: true })
  const howtoLink = el('button', { type: 'button', class: 'textlink', text: t('mcp.howTo'), onclick: () => {
    howtoText.hidden = !howtoText.hidden
  } })
  const testButton = el('button', { class: 'ghost', type: 'button', text: t('common.test'), onclick: runTest })
  const saveButton = el('button', { class: 'primary', type: 'button', text: t('mcp.save'), onclick: runSave })
  function setBusy(on) {
    busy = on
    testButton.disabled = on
    saveButton.disabled = on
  }
  const asResult = (back) => {
    const one = back && typeof back === 'object' ? back : {}
    return { ok: one.ok === true, tools: Array.isArray(one.tools) ? one.tools : [], message: String(one.message ?? '') }
  }

  async function runTest() {
    if (busy) return
    problem.textContent = ''
    if (mode === 'paste') {
      if (batch.length === 0) return showProbe([{ result: { ok: false, message: t('mcp.noServer') } }])
      setBusy(true)
      try {
        const lines = []
        for (const entry of batch) {
          const result = asResult(await window.settings.abilitiesProbe(entryForm(entry)))
          batchTests.set(entry, result)
          lines.push({ prefix: `${entry.name}：`, result })
        }
        showProbe(lines)
      } finally {
        setBusy(false)
      }
      return
    }
    const missing = transport() === 'stdio'
      ? (commandInput.value.trim() ? '' : t('mcp.testNeedCommand'))
      : (urlInput.value.trim() ? '' : t('mcp.testNeedUrl'))
    if (missing) {
      tested = null
      return showProbe([{ result: { ok: false, message: missing } }])
    }
    setBusy(true)
    try {
      const mark = fingerprint()
      const result = asResult(await window.settings.abilitiesProbe(formPayload()))
      showProbe([{ result }])
      tested = { ...result, fingerprint: mark }
    } finally {
      setBusy(false)
    }
  }

  async function runSave() {
    if (busy) return
    problem.textContent = ''
    if (mode === 'paste') return saveBatch()
    setBusy(true)
    try {
      // 测完没改过才带上测的结果：没测通的也照存，那一行写「没测通，先存下了」
      const test = tested && tested.fingerprint === fingerprint() ? { ok: tested.ok, tools: tested.tools, message: tested.message } : null
      const back = await window.settings.abilitiesMcpSave(formPayload(), test)
      if (!back || back.ok !== true) {
        problem.textContent = (back && back.errors && back.errors[0]) || t('stops.saveFailed')
        return
      }
      close()
      if (typeof onSaved === 'function') onSaved(back)
    } finally {
      setBusy(false)
    }
  }

  // 好几个一起存：一个一个存，存上的从清单里拿掉（再点「保存」不会重复加），哪个存不上就停下说是哪个
  async function saveBatch() {
    if (batch.length === 0) {
      problem.textContent = t('mcp.noServer')
      return
    }
    setBusy(true)
    let saved = 0
    try {
      for (const entry of batch.slice()) {
        const back = await window.settings.abilitiesMcpSave(entryForm(entry), batchTests.get(entry) || null)
        if (!back || back.ok !== true) {
          problem.textContent = `${entry.name}：${(back && back.errors && back.errors[0]) || t('stops.saveFailed')}`
          return
        }
        saved += 1
        batch = batch.filter((one) => one !== entry)
      }
      close()
    } finally {
      setBusy(false)
      if (saved > 0 && typeof onSaved === 'function') onSaved({ ok: true })
    }
  }

  // 弹窗分三段：标题在上、中间自己滚、底下按钮那一排永远露在弹窗里
  const body = el('div', { class: 'dialog-body' })
  body.append(
    el('div', { class: 'field' }, el('span', { class: 'flabel', text: t('mcp.labelHow') }), modeSeg),
    nameField,
    urlField,
    headerField,
    ...localFields,
    pasteBox,
    probeCard,
    el('p', { class: 'ab-warn', text: MCP_WARN_TEXT }),
  )
  const dialog = el('div', { class: 'dialog ab-dialog' },
    title,
    body,
    el('div', { class: 'actions' },
      removeLink,
      howtoLink,
      el('span', { class: 'grow' }),
      problem,
      testButton,
      // 跟「添加自定义模型」弹窗一样有「取消」：以前只能按 Esc 关（P2-2）
      el('button', { class: 'ghost', type: 'button', text: t('common.cancel'), onclick: close }),
      saveButton),
    // 「填写说明」点开的那段说明放在按钮排底下，一直看得见
    howtoText)
  overlay.append(dialog)

  pickMode(mode)
  document.body.append(overlay)
  markScroll(dialog, body)
}
