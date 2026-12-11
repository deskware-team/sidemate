// 「加一个 MCP」弹窗：永远灰着、鼠标停上去写「下一步接上」的占位按钮不摆出来。
// 规矩是「点不中的别像按钮」——这种按钮看着能点其实点不动，直接不显示。
// 界面代码跑在渲染进程里，这里用一个够用的假 DOM 把弹窗摆起来，只验看得见的事。
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { openMcpDialog } from '../../app/settings/abilities-view.js'

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

// 一个够用的假节点：建节点、挂事件、append、remove、几个属性，够摆弹窗用了
class FakeNode {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase()
    this.className = ''
    this.children = []
    this.parentNode = null
    this.attributes = {}
    this.listeners = new Map()
    this.textContent = ''
    this.value = ''
    this.checked = false
    this.hidden = false
    this.disabled = false
    this.readOnly = false
    this.dataset = {}
    this.scrollHeight = 0
    this.clientHeight = 0
    this.scrollTop = 0
  }

  setAttribute(name, value) { this.attributes[name] = String(value) }
  getAttribute(name) { return name in this.attributes ? this.attributes[name] : null }

  get classList() {
    const node = this
    const list = () => node.className.split(/\s+/).filter(Boolean)
    const write = (items) => { node.className = items.join(' ') }
    return {
      add(name) { if (!list().includes(name)) write([...list(), name]) },
      remove(name) { write(list().filter((one) => one !== name)) },
      contains(name) { return list().includes(name) },
      toggle(name, force) {
        const has = list().includes(name)
        const want = force === undefined ? !has : force === true
        if (want && !has) write([...list(), name])
        if (!want && has) write(list().filter((one) => one !== name))
        return want
      },
    }
  }

  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set())
    this.listeners.get(type).add(fn)
  }

  removeEventListener(type, fn) {
    const set = this.listeners.get(type)
    if (set) set.delete(fn)
  }

  dispatch(type, extra = {}) {
    for (const fn of [...(this.listeners.get(type) || [])]) fn({ type, target: this, ...extra })
  }

  querySelector(selector) {
    return findNode(this, (one) => {
      if (selector.startsWith('#')) return one.attributes.id === selector.slice(1)
      return one.tagName === selector.toUpperCase()
    })
  }

  append(...nodes) {
    for (const node of nodes) {
      if (!node) continue
      if (node.parentNode) node.parentNode.removeChild(node)
      node.parentNode = this
      this.children.push(node)
    }
  }

  replaceChildren(...nodes) {
    this.children = []
    this.append(...nodes)
  }

  removeChild(node) {
    const index = this.children.indexOf(node)
    if (index >= 0) this.children.splice(index, 1)
    node.parentNode = null
  }

  remove() { if (this.parentNode) this.parentNode.removeChild(this) }
}

// 树上找第一个符合条件的节点
function findNode(node, test_) {
  if (test_(node)) return node
  for (const child of node.children) {
    const hit = findNode(child, test_)
    if (hit) return hit
  }
  return null
}

// 树上按字找第一个节点
function findByText(node, text) {
  return findNode(node, (one) => one.textContent === text)
}

// 树上所有符合条件的节点
function findAll(node, test_) {
  const hits = []
  const walk = (one) => {
    if (test_(one)) hits.push(one)
    for (const child of one.children) walk(child)
  }
  walk(node)
  return hits
}

// 假 document：body 装着弹窗，keydown 的监听记下来
function makeDocument() {
  const doc = {
    body: new FakeNode('body'),
    listeners: new Map(),
    createElement(tag) { return new FakeNode(tag) },
    addEventListener(type, fn) {
      if (!doc.listeners.has(type)) doc.listeners.set(type, new Set())
      doc.listeners.get(type).add(fn)
    },
    removeEventListener(type, fn) {
      const set = doc.listeners.get(type)
      if (set) set.delete(fn)
    },
    dispatch(type, extra = {}) {
      for (const fn of [...(doc.listeners.get(type) || [])]) fn({ type, ...extra })
    },
  }
  return doc
}

// 新建弹窗的那份表单（跟主进程 mcpForm(null) 一样）
const NEW_FORM = { id: '', name: '', type: 'http', url: '', headers: [{ name: 'Authorization', value: '' }], command: '', args: '', env: [], enabled: true }

// 摆一个「加一个 MCP」弹窗出来，返回整棵弹窗树
function openDialog() {
  const doc = makeDocument()
  global.document = doc
  global.window = {
    settings: {
      abilitiesProbe: async () => ({ ok: true, tools: [] }),
      abilitiesMcpSave: async () => ({ ok: true }),
      abilitiesParse: async () => ({ entries: [], problems: [] }),
    },
    confirm: () => true,
  }
  openMcpDialog({ form: NEW_FORM })
  return doc.body.children[0]
}

// 占位按钮：点不动的、鼠标停上去写「下一步接上」的那种
function isPlaceholder(node) {
  if (node.tagName !== 'BUTTON') return false
  if (node.disabled !== true) return false
  return node.getAttribute('title') === '下一步接上'
}

// 等页面里的 await 走完
const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

// 一个装着假 window.settings 的弹窗：记下交给主进程的每一次测试和保存
function harness(form, overrides = {}) {
  const doc = makeDocument()
  global.document = doc
  const probed = []
  const saved = []
  const saveCalls = []
  global.window = {
    settings: {
      abilitiesProbe: async (one) => { probed.push(one); return overrides.probe ? overrides.probe(one) : { ok: true, tools: ['search'] } },
      abilitiesMcpSave: async (one, test) => { saveCalls.push({ form: one, test }); saved.push(one); return { ok: true } },
      abilitiesParse: overrides.parse || (async () => ({ entries: [], problems: [] })),
    },
    confirm: () => true,
  }
  let savedBack = 0
  openMcpDialog({ form }, { onSaved: () => { savedBack += 1 } })
  const dialog = doc.body.children[0]
  return { doc, dialog, probed, saved, saveCalls, savedTimes: () => savedBack }
}

function cleanup() {
  delete global.document
  delete global.window
}

test('MCP 弹窗：不摆永远灰着的占位按钮', () => {
  const dialog = openDialog()

  // 「＋ 再加一个请求头」那个永远灰着的占位按钮不摆了（现在「＋ 加一行」是真能点的）
  assert.equal(findByText(dialog, '＋ 再加一个请求头'), null, '弹窗里不再有「＋ 再加一个请求头」')
  assert.equal(findAll(dialog, (one) => (one.textContent || '').includes('再加一个请求头')).length, 0, '没有任何地方还写「再加一个请求头」')

  // 一个点不动的占位按钮都不剩
  const placeholders = findAll(dialog, isPlaceholder)
  assert.deepEqual(placeholders.map((one) => one.textContent), [], '弹窗里没有灰着、写着「下一步接上」的按钮')

  // 找得出来才算数：往树里塞一个同样的占位按钮，检查器得能揪出来
  const probe = new FakeNode('button')
  probe.setAttribute('title', '下一步接上')
  probe.disabled = true
  probe.textContent = '＋ 检查器用的假按钮'
  dialog.append(probe)
  assert.equal(findAll(dialog, isPlaceholder).length, 1, '检查器能认出占位按钮（反向验证）')
})

// 值看得见才查得出自己少填了 Bearer（密码框、存过的只写「已保存，留空不修改」都看不出来）
test('MCP 弹窗：值是明文框，改的时候显示存着的原文；Authorization 那格灰字提示带上 Bearer，别的名字不提示', () => {
  const edit = { ...NEW_FORM, id: 'mcp-one', name: '搜索', url: 'https://a.example.test/mcp', headers: [{ name: 'Authorization', value: 'sk-abc' }, { name: 'X-Org', value: 'side' }] }
  const h = harness(edit)
  try {
    const headerField = findNode(h.dialog, (one) => (one.children || []).some((kid) => kid.textContent === '请求头（选填）'))
    const [authName, authValue, orgName, orgValue] = findAll(headerField, (one) => one.tagName === 'INPUT')
    assert.equal(authValue.getAttribute('type'), 'text', '不是密码框')
    assert.equal(authValue.value, 'sk-abc', '存着的原文直接显示')
    assert.equal(orgValue.value, 'side')
    assert.equal(authValue.getAttribute('placeholder'), '例如 Bearer 你的密钥')
    assert.equal(orgValue.getAttribute('placeholder') || '', '', '别的请求头不提示')
    assert.equal(findByText(h.dialog, '已保存，留空不修改'), null, '不再写「已保存，留空不修改」')
    // 名字改了，提示跟着变
    orgName.value = 'authorization'
    orgName.dispatch('input')
    assert.equal(orgValue.getAttribute('placeholder'), '例如 Bearer 你的密钥')
    authName.value = 'X-Key'
    authName.dispatch('input')
    assert.equal(authValue.getAttribute('placeholder') || '', '')
  } finally {
    cleanup()
  }
})

test('MCP 弹窗：钥匙那行不再摆「加密存在这台电脑上」那句小字', () => {
  const dialog = openDialog()
  assert.equal(findByText(dialog, '加密存在这台电脑上'), null, '那句小字删了')
})

test('MCP 弹窗：「本机程序」那一页填程序、参数和环境变量，测试交给主进程的是 stdio 那份', async () => {
  const h = harness(NEW_FORM)
  try {
    findByText(h.dialog, '本机程序').dispatch('click')
    const inputs = findAll(h.dialog, (one) => one.tagName === 'INPUT' || one.tagName === 'TEXTAREA')
    const command = inputs.find((one) => one.getAttribute('placeholder') === '程序的完整路径，或服务商说明里写的启动命令')
    assert.ok(command, '有程序那一格')
    command.value = 'C:\\tools\\search.exe'
    const area = inputs.find((one) => one.tagName === 'TEXTAREA' && one.parentNode && (one.parentNode.children || []).some((kid) => kid.textContent === '参数（一行一个，选填）'))
    assert.ok(area, '有参数那一格')
    area.value = 'serve\n--fast'
    // 环境变量那一段：一排名字和值
    const envField = findNode(h.dialog, (one) => (one.children || []).some((kid) => kid.textContent === '环境变量（选填）'))
    const [envName, envValue] = findAll(envField, (one) => one.tagName === 'INPUT')
    envName.value = 'SEARCH_API_KEY'
    envValue.value = 'kk-1'
    findByText(h.dialog, '测试').dispatch('click')
    await tick()
    assert.equal(h.probed.length, 1, '测试交给了主进程')
    assert.equal(h.probed[0].type, 'stdio')
    assert.equal(h.probed[0].command, 'C:\\tools\\search.exe')
    assert.equal(h.probed[0].args, 'serve\n--fast')
    assert.deepEqual(h.probed[0].env, [{ name: 'SEARCH_API_KEY', value: 'kk-1' }])
    assert.equal(h.saved.length, 0, '测试不存')
  } finally {
    cleanup()
  }
})

test('MCP 弹窗：「保存」不用先测就能点；测试没通照样存，并把没通的结果带给主进程；测完又改了就不带', async () => {
  const h = harness(NEW_FORM, { probe: () => ({ ok: false, tools: [], message: '密钥无效' }) })
  try {
    const save = findByText(h.dialog, '保存')
    assert.equal(save.disabled, false, '保存一开始就能点')
    const [nameInput, urlInput] = findAll(h.dialog, (one) => one.tagName === 'INPUT')
    nameInput.value = 'web-search-prime'
    urlInput.value = 'https://open.bigmodel.cn/api/mcp/web_search_prime/mcp'
    const headerField = findNode(h.dialog, (one) => (one.children || []).some((kid) => kid.textContent === '请求头（选填）'))
    const [headerName, headerValue] = findAll(headerField, (one) => one.tagName === 'INPUT')
    assert.equal(headerName.value, 'Authorization', '新建默认一排 Authorization')
    headerValue.value = 'Bearer YOUR_API_KEY'
    findByText(h.dialog, '测试').dispatch('click')
    await tick()
    assert.equal(findByText(h.dialog, '密钥无效') !== null, true, '没通写出原因')
    save.dispatch('click')
    await tick()
    assert.equal(h.saveCalls.length, 1, '没测通也交给主进程存')
    assert.deepEqual(h.saveCalls[0].test, { ok: false, tools: [], message: '密钥无效' })
    assert.deepEqual(h.saveCalls[0].form.headers, [{ name: 'Authorization', value: 'Bearer YOUR_API_KEY' }])
    assert.equal(h.doc.body.children.length, 0, '存好关掉弹窗')
    assert.equal(h.savedTimes(), 1)
  } finally {
    cleanup()
  }
  // 测完又改了请求头：测的结果不算数，保存时不带
  const h2 = harness(NEW_FORM)
  try {
    const [, urlInput] = findAll(h2.dialog, (one) => one.tagName === 'INPUT')
    urlInput.value = 'https://a.example.test/mcp'
    findByText(h2.dialog, '测试').dispatch('click')
    await tick()
    urlInput.value = 'https://b.example.test/mcp'
    findByText(h2.dialog, '保存').dispatch('click')
    await tick()
    assert.equal(h2.saveCalls[0].test, null)
  } finally {
    cleanup()
  }
})

test('MCP 弹窗：粘贴一个服务填回「填写网址」那一页，请求头一排排原样带上', async () => {
  const entry = { name: 'web-search-prime', type: 'http', url: 'https://open.bigmodel.cn/api/mcp/web_search_prime/mcp', headers: { Authorization: 'Bearer YOUR_API_KEY', 'X-Extra': 'abc' } }
  const h = harness(NEW_FORM, { parse: async () => ({ entries: [entry], problems: [] }) })
  try {
    findByText(h.dialog, '粘贴配置').dispatch('click')
    const area = findAll(h.dialog, (one) => one.tagName === 'TEXTAREA').find((one) => one.getAttribute('placeholder') === '贴上服务商给的那段配置，整段或其中一条都行')
    area.value = '{"mcpServers": {}}'
    area.dispatch('input')
    await new Promise((resolve) => setTimeout(resolve, 400))
    findByText(h.dialog, '保存').dispatch('click')
    await tick()
    assert.equal(h.saveCalls.length, 1)
    assert.deepEqual(h.saveCalls[0].form, {
      id: '', name: 'web-search-prime', enabled: true, type: 'http', url: entry.url,
      headers: [{ name: 'Authorization', value: 'Bearer YOUR_API_KEY' }, { name: 'X-Extra', value: 'abc' }],
    })
  } finally {
    cleanup()
  }
})

test('MCP 弹窗：新加时粘贴好几个服务，留在粘贴那一页，一起测、一起存（各带各的测试结果）', async () => {
  const entries = [
    { name: 'search', type: 'http', url: 'https://s.example.test/mcp', headers: { Authorization: 'Bearer a' } },
    { name: 'files', type: 'stdio', command: 'C:\\t\\f.exe', args: ['serve'], env: { API_KEY: 'k' } },
  ]
  const h = harness(NEW_FORM, {
    parse: async () => ({ entries, problems: [] }),
    probe: (one) => (one.type === 'http' ? { ok: true, tools: ['search'] } : { ok: false, tools: [], message: '找不到这个程序' }),
  })
  try {
    findByText(h.dialog, '粘贴配置').dispatch('click')
    const area = findAll(h.dialog, (one) => one.tagName === 'TEXTAREA').find((one) => one.getAttribute('placeholder') === '贴上服务商给的那段配置，整段或其中一条都行')
    area.value = '{"mcpServers": {}}'
    area.dispatch('input')
    await new Promise((resolve) => setTimeout(resolve, 400))
    assert.ok(findByText(h.dialog, '认出 2 个：search、files，保存时一起加上'), '写出认出了哪几个')
    findByText(h.dialog, '测试').dispatch('click')
    await tick()
    await tick()
    assert.equal(h.probed.length, 2)
    assert.ok(findByText(h.dialog, 'files：找不到这个程序'))
    findByText(h.dialog, '保存').dispatch('click')
    await tick()
    await tick()
    assert.equal(h.saveCalls.length, 2, '两个都存')
    assert.deepEqual(h.saveCalls.map((one) => one.form.name), ['search', 'files'])
    assert.deepEqual(h.saveCalls[0].test, { ok: true, tools: ['search'], message: '' })
    assert.equal(h.saveCalls[1].test.ok, false, '没测通的也存，带着没通的结果')
    assert.deepEqual(h.saveCalls[1].form.env, [{ name: 'API_KEY', value: 'k' }])
    assert.equal(h.doc.body.children.length, 0)
  } finally {
    cleanup()
  }
})
test('MCP 弹窗：连点几下也只开一个；关了以后能再开', () => {
  const doc = makeDocument()
  global.document = doc
  global.window = { settings: { abilitiesParse: async () => ({ entries: [], problems: [] }) }, confirm: () => true }
  try {
    const payload = { form: NEW_FORM }
    openMcpDialog(payload)
    openMcpDialog(payload)
    openMcpDialog(payload)
    assert.equal(doc.body.children.length, 1, '只叠一个弹窗')
    // Esc 关掉以后再点：照常开一个
    doc.dispatch('keydown', { key: 'Escape' })
    assert.equal(doc.body.children.length, 0)
    openMcpDialog(payload)
    assert.equal(doc.body.children.length, 1)
  } finally {
    delete global.document
    delete global.window
  }
})

// 弹窗开着的时候再点一次「＋ 加一个 MCP」：第二个面板不叠出来，
// 第一个面板也不被换掉（用户填了一半的东西还在）。
test('MCP 弹窗开着时再开一次：不叠第二个面板，第一个面板原样留着', () => {
  const doc = makeDocument()
  global.document = doc
  global.window = { settings: { abilitiesParse: async () => ({ entries: [], problems: [] }) }, confirm: () => true }
  try {
    const first = { ...NEW_FORM, name: '第一个' }
    const second = { ...NEW_FORM, name: '第二个' }
    openMcpDialog({ form: first })
    const dialog = doc.body.children[0]
    // 第一个面板填了名字
    const nameInput = findAll(dialog, (one) => one.tagName === 'INPUT').find((one) => one.value === '第一个')
    assert.ok(nameInput, '第一个面板里有名字那一格')
    nameInput.value = '改过的名字'
    // 弹窗还开着的时候又点了一次
    openMcpDialog({ form: second })
    assert.equal(doc.body.children.length, 1, '没有第二个面板叠上来')
    assert.equal(doc.body.children[0], dialog, '还是原来那个面板')
    const names = findAll(dialog, (one) => one.tagName === 'INPUT').map((one) => one.value)
    assert.ok(names.includes('改过的名字'), '第一个面板里填的东西没丢')
    assert.equal(names.includes('第二个'), false, '第二个面板没开出来')
  } finally {
    cleanup()
  }
})

test('能力页的代码里不再有「下一步接上」这句占位话', () => {
  for (const file of ['app/settings/abilities-view.js', 'app/settings/abilities.mjs']) {
    const text = readFileSync(resolve(appRoot, file), 'utf8')
    assert.equal(text.includes('下一步接上'), false, `${file} 里不再写「下一步接上」`)
    assert.equal(text.includes('再加一个请求头'), false, `${file} 里不再写「再加一个请求头」`)
  }
})

test('外部工具弹窗（P2-1、P2-2）：标题写明「外部工具（MCP）」（12-10），别处不写 MCP、mcpServers、npx；有「取消」，点了就关', () => {
  const h = harness(NEW_FORM)
  try {
    const title = findByText(h.dialog, '添加外部工具（MCP）')
    assert.ok(title, '标题叫「添加外部工具（MCP）」')
    const shown = findAll(h.dialog, (one) => one !== title).flatMap((one) => [one.textContent || '', one.getAttribute?.('placeholder') || '', one.getAttribute?.('title') || ''])
    for (const word of ['MCP', 'mcpServers', 'npx']) assert.equal(shown.some((text) => text.includes(word)), false, `弹窗里出现了 ${word}`)
    const cancel = findByText(h.dialog, '取消')
    assert.ok(cancel, '有「取消」')
    cancel.dispatch('click')
    assert.equal(h.doc.body.children.length, 0, '点「取消」弹窗关了')
  } finally {
    cleanup()
  }
})