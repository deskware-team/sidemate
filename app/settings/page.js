import { openCustomDialog, showDetail } from './custom-view.js'
import { openAskDialog, withAsk } from './ask-view.js'
import { openMcpDialog, renderAbilities, renderImportProblems } from './abilities-view.js'
import { renderPerms, renderExecMode } from './perms-view.js'
import { openFindScopeDialog } from './find-scope-view.js'
import { renderLoginItem, renderUpdate } from './about-view.js'
import { renderDoc } from './doc-view.js'
import { renderDisplay, renderHotkey } from './display-view.js'
import { renderUsage } from './usage-view.js'
import { openCodeDialog, openManageDialog, openTermsDialog, openWechatDialog, renderUser, renderUserLoading } from './user-view.js'
import { renderFeedback } from './feedback-view.js'
import { paint, t } from '../copy/copy.mjs'

// 页面里写死的字换成文案表里的那一份（窗口第一次显示前调一次）
paint(document)

// 右上角的圆形关闭按钮：窗口没有系统标题栏，关窗走这里
document.getElementById('win-close').addEventListener('click', () => window.close())

// 链接右边那个小箭头：画一个 svg，不用 emoji
const ARROW_SVG = '<svg class="arrow" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M2.5 7.5L7.5 2.5M7.5 2.5H3.5M7.5 2.5v4" fill="none" stroke="currentColor" stroke-width="1.2"></path></svg>'

const PAGES = ['usage', 'models', 'caps', 'display', 'about', 'user']

const wanted = new URLSearchParams(location.search).get('page')
const initial = PAGES.includes(wanted) ? wanted : 'usage'

function showPage(id) {
  for (const name of PAGES) {
    document.querySelector(`#page-${name}`).hidden = name !== id
  }
  for (const item of document.querySelectorAll('#menu .item')) {
    item.classList.toggle('active', item.dataset.page === id)
  }
  window.settings.pageSeen(id)
  // 切到通行证页：额度重新问一遍；切到用量页：刚干完的活立刻算进去
  if (id === 'user') refreshUser()
  if (id === 'usage') initUsage()
  // 能力页：联网搜索走哪条、本月搜了几次跟着默认模型和通行证变，切过来也重新问一遍（P1-3）
  if (id === 'caps') refreshAbilities()
  // 模型页：通行证那一行只有名字和「去通行证页」，不用再问额度
  if (id === 'models') window.settings.models().then(renderModels).catch(() => {})
}

// 用户页上面那一块：桌伴通行证（画法在 ./user-view.js）
// 问服务器那一下（额度、微信开关）超过 150 毫秒才摆加载中的样子，快的时候不闪一下
async function refreshUser() {
  const box = document.querySelector('#user-pass')
  const slow = setTimeout(() => renderUserLoading(box), 150)
  const view = await window.settings.user()
  clearTimeout(slow)
  renderUser(box, view, userHandlers)
  showFeedback(view)
}

// 问题反馈：登录了就摆；只有凭据不能用了（额度问回来是 bad）才收起来。额度一时没问到（连不上、服务器出错）照样摆着——
// 通行证出毛病的时候正是要反馈的时候。写到一半的字切页回来不清（只在登录状态变了才重画），只有退出登录才清掉
const feedbackHandlers = {
  pick: (room) => window.settings.feedbackPick(room),
  diag: () => window.settings.feedbackDiag(),
  submit: (form) => window.settings.feedbackSubmit(form),
  list: () => window.settings.feedbackList(),
}
let feedbackFor = ''
function showFeedback(view) {
  const box = document.querySelector('#user-feedback')
  const on = Boolean(view?.loggedIn) && view.error !== 'bad'
  box.hidden = !on
  if (!view?.loggedIn) { box.replaceChildren(); feedbackFor = ''; return }
  if (!on) return
  const who = String(view.login || '')
  if (who === feedbackFor && box.childElementCount) return
  feedbackFor = who
  renderFeedback(box, feedbackHandlers)
}

// 登录、退出改了模型清单：用户页、模型页都重画。有任务在跑时主进程会带一句「要重起，先问一下」（已经存好了，只差重起）
async function afterPassChange(back) {
  const done = await withAsk(back, () => window.settings.userApply({}))
  const view = done?.user || await window.settings.user()
  renderUser(document.querySelector('#user-pass'), view, userHandlers)
  feedbackFor = ''
  showFeedback(view)
  renderModels(await window.settings.models())
}

// 先看须知：同意过（同一版）就不再问
async function passTerms() {
  const terms = await window.settings.userTerms()
  if (terms.agreed) return true
  const yes = await openTermsDialog({ text: terms.text })
  if (yes) await window.settings.userAgree()
  return yes
}

const userHandlers = {
  async onTerms() {
    const terms = await window.settings.userTerms()
    await openTermsDialog({ text: terms.text, needAgree: false })
  },
  async onWechat() {
    if (!(await passTerms())) return
    const ok = await openWechatDialog({ start: () => window.settings.userWechatStart(), poll: (poll) => window.settings.userWechatPoll(poll) })
    if (ok) await afterPassChange(await window.settings.userApply({}))
  },
  async onCode() {
    if (!(await passTerms())) return
    const ok = await openCodeDialog({ submit: (code) => window.settings.userCode(code) })
    if (ok) await afterPassChange(await window.settings.userApply({}))
  },
  async onLogout() {
    const yes = await openAskDialog({ text: t('userPage.logoutConfirm'), ok: t('userPage.logout'), cancel: t('common.cancel'), danger: true })
    if (!yes) return
    await afterPassChange(await window.settings.userLogout())
  },
  // 通行证用不了了（解绑、停用、兑换进账号、被限制）：直接退出，回到登录入口，不再问一遍
  async onRelogin() {
    await afterPassChange(await window.settings.userLogout())
  },
  async onManagePcs() {
    openManageDialog({ qr: await window.settings.userWxacode() })
  },
  // 体验码登录的那张小程序卡上「绑到微信」：走微信扫码登录，把这台电脑上的体验码一起带进微信账号，不用再输码
  async onCarry() {
    if (!(await passTerms())) return
    const ok = await openWechatDialog({ title: t('userPage.carryTitle'), hint: t('userPage.carryHint'), start: () => window.settings.userWechatStart({ carry: true }), poll: (poll) => window.settings.userWechatPoll(poll) })
    if (ok) await afterPassChange(await window.settings.userApply({}))
  },
}

for (const item of document.querySelectorAll('#menu .item')) {
  item.addEventListener('click', () => showPage(item.dataset.page))
}

// 用量页：数字都在主进程那边格式化好，这里只摆上去（照 byok 设置页那一份）
// 模型用量：画法在 ./usage-view.js；切到用户页时重新问一遍（刚干完的活立刻算进去）
async function initUsage() {
  renderUsage(document.querySelector('#page-usage'), await window.settings.usage())
}

// 关于页：名字和版本、一句话、两摞卡片（声明和许可、官网和源码）、内嵌的全文页
let aboutData = null

// 「声明和许可」那一摞：一行一份文件
function renderDocList() {
  const list = document.querySelector('#doc-list')
  list.replaceChildren()
  for (const doc of aboutData.docs || []) {
    const row = document.createElement('li')
    const open = document.createElement('button')
    open.className = 'doc'
    open.type = 'button'
    open.textContent = doc.title
    open.addEventListener('click', () => openDoc(doc.name))
    // 右边那个「›」放在按钮里：点它也算点这一行（点在按钮里面的任何地方都算）
    const chev = document.createElement('span')
    chev.className = 'chev'
    chev.textContent = '›'
    open.append(chev)
    row.append(open)
    list.append(row)
  }
}

async function openDoc(name) {
  const doc = await window.settings.doc(name)
  document.querySelector('#doc-title').textContent = doc.title
  // .md 的照 Markdown 排好（不露 # 和 **），许可证原样摆；文件缺了只写一句
  const box = document.querySelector('#doc-text')
  if (doc.ok) renderDoc(box, name, doc.text)
  else renderDoc(box, '', t('aboutPage.docMissing'))
  box.scrollTop = 0
  document.querySelector('#about-home').hidden = true
  document.querySelector('#doc-view').hidden = false
}

// 关于页里「开机时自动打开桌伴」那一行：开关拨了走 IPC 到主进程，回来重画这一行
const loginHandlers = {
  onToggle(on) {
    window.settings.loginItemToggle(on === true).then((back) => {
      renderLoginItem(back, loginHandlers)
    })
  },
}

// 检查更新：开关、马上问一次、去官网下载
const updateHandlers = {
  async onAuto(on) { renderUpdate(await window.settings.updateAuto(on), updateHandlers) },
  async onCheck() {
    renderUpdate(await window.settings.update(), updateHandlers, { checking: true })
    renderUpdate(await window.settings.updateCheck(), updateHandlers)
  },
  onGet() { window.settings.updateGet() },
  // 新版本下好了：退出桌伴装新版（伙伴在干活会先问一声）
  onInstall() { window.settings.updateInstall() },
  async onShare(on) { renderUpdate(await window.settings.userShare(on === true), updateHandlers) },
}
// 安装包在后台下：进度、下好了，主进程推过来重画
window.settings.onUpdateState?.((view) => renderUpdate(view, updateHandlers))

async function initAbout() {
  aboutData = await window.settings.about()
  document.querySelector('#about-version').textContent = t('common.version', { version: aboutData.version })
  renderDocList()
  renderLoginItem(await window.settings.loginItem(), loginHandlers)
  renderUpdate(await window.settings.update(), updateHandlers)
  document.querySelector('#doc-back').addEventListener('click', () => {
    document.querySelector('#doc-view').hidden = true
    document.querySelector('#about-home').hidden = false
  })
  document.querySelector('#source').addEventListener('click', () => window.settings.openSource())
  const siteRow = document.querySelector('#site-row')
  if (aboutData.site) {
    siteRow.hidden = false
    siteRow.querySelector('#site').addEventListener('click', () => window.settings.openSite())
  }
  // 联系邮箱：点一下复制，右边地址换成「已复制」两秒
  const addr = document.querySelector('#mail-addr')
  const mail = addr.textContent
  let mailTimer = 0
  document.querySelector('#mail').addEventListener('click', async () => {
    await window.settings.copyMail()
    addr.textContent = t('aboutPage.mailCopied')
    clearTimeout(mailTimer)
    mailTimer = setTimeout(() => { addr.textContent = mail }, 2000)
  })
  document.querySelector('#meet-again').addEventListener('click', () => window.settings.meetAgain())
  // 已删伙伴的文件：点一下把存档文件夹打开（删掉的伙伴做过的文件还在那儿）
  document.querySelector('#bots-files').addEventListener('click', () => window.settings.botsFiles())
  // 导出诊断信息：存到桌面，右边小字换成存好的文件名，五秒后变回去
  const diagStatus = document.querySelector('#diag-status')
  let diagTimer = 0
  let diagBusy = false
  document.querySelector('#diag-export').addEventListener('click', async () => {
    if (diagBusy) return
    diagBusy = true
    const back = await window.settings.diagExport().catch(() => null)
    diagBusy = false
    diagStatus.textContent = back?.ok ? t('aboutPage.diagSaved', { name: back.name }) : t('aboutPage.diagFailed')
    diagStatus.title = diagStatus.textContent
    clearTimeout(diagTimer)
    // 存好 / 存不了那句停 5 秒就收掉（平时右边不写字，左边的名字已经说清楚了）
    diagTimer = setTimeout(() => { diagStatus.textContent = ''; diagStatus.title = '' }, 5000)
  })
}

// 主进程说「先问一句」：弹窗问用户。点「继续保存/继续删除」才照旧做，点了「取消」就不了。
// 返回最后一份模型页数据；用户取消了就还是原来那一份。

// 模型页：一行一个条目（圆点、名字加小标、小字、右边按钮），DeepSeek 那行带钥匙框
function rowButton(row, one, keyform) {
  const button = document.createElement('button')
  button.type = 'button'
  const danger = one.id === 'remove-key' || one.id === 'remove'
  button.className = danger ? 'btn danger' : 'btn'
  button.textContent = one.label
  if (one.id === 'change-key') {
    button.addEventListener('click', () => keyform?.expand())
  } else if (one.id === 'go-user') {
    // 桌伴通行证那一行：登录、退出、看权益都在「通行证」页
    button.addEventListener('click', () => showPage('user'))
  } else if (one.id === 'add-model') {
    button.addEventListener('click', () => openCustom(row.id, { mode: 'add' }))
  } else if (one.id === 'remove-key') {
    // 跟删条目一样先问一句（危险钮红色、默认焦点在取消）：密钥在服务商后台只显示一次，误删了得重新建
    button.addEventListener('click', async () => {
      const yes = await openAskDialog({ text: t('modelPage.removeKeyConfirm', { name: row.name }), ok: t('common.delete'), cancel: t('common.cancel'), danger: true })
      if (!yes) return
      renderModels(await withAsk(await window.settings.removeKey(row.id), (confirmed) => window.settings.removeKey(row.id, { confirmed })))
    })
  } else if (one.id === 'remove') {
    button.addEventListener('click', async () => {
      const yes = await openAskDialog({ text: t('modelPage.removeConfirm', { name: row.name }), ok: t('common.delete'), cancel: t('common.cancel'), danger: true })
      if (!yes) return
      renderModels(await withAsk(await window.settings.removeCustom(row.id), (confirmed) => window.settings.removeCustom(row.id, { confirmed })))
    })
  }
  return button
}

// DeepSeek 的钥匙框：没钥匙直接展开，有钥匙点了「换钥匙」才展开。
// 「测试」只测不存；「保存」测没测通都存，最后一次测试没通（钥匙也没改过）就在上面写一句灰字
function keyForm(open) {
  const form = document.createElement('div')
  form.className = 'keyform'
  form.hidden = !open
  const input = document.createElement('input')
  input.type = 'password'
  input.autocomplete = 'off'
  input.spellcheck = false
  input.placeholder = t('modelPage.keyPlaceholder')
  const button = (text) => {
    const one = document.createElement('button')
    one.type = 'button'
    one.className = 'btn'
    one.textContent = text
    return one
  }
  const test = button(t('common.test'))
  const save = button(t('common.save'))
  const result = document.createElement('span')
  result.className = 'result'
  // 没测通时服务商回的原话（英文、request_id）收在能展开的「详情」里，第一眼只看 result 那句人话
  const detail = document.createElement('details')
  detail.className = 'detail'
  detail.hidden = true
  // 最后一次测试：测的是哪把钥匙、通没通
  let last = null
  let busy = false
  const run = async (work) => {
    if (busy) return
    busy = true
    try {
      await work()
    } finally {
      busy = false
    }
  }
  test.addEventListener('click', () => run(async () => {
    result.textContent = t('custom.testing')
    detail.hidden = true
    const key = input.value
    const back = await window.settings.deepseekProbe(key)
    last = { key, ok: back?.ok === true }
    result.textContent = back?.message || (last.ok ? t('common.probeOk') : '')
    showDetail(detail, last.ok ? '' : back?.detail)
  }))
  save.addEventListener('click', () => run(async () => {
    result.textContent = ''
    detail.hidden = true
    const tested = last && last.key === input.value ? (last.ok ? 'ok' : 'failed') : ''
    const back = await window.settings.deepseekSave(input.value, { tested })
    if (back.ask) {
      const again = await withAsk(back, (confirmed) => window.settings.deepseekSave(input.value, { confirmed, tested }))
      if (again !== back) input.value = ''
      renderModels(again)
      return
    }
    if (!back.ok) {
      result.textContent = back.message
      return
    }
    input.value = ''
    renderModels(back)
  }))
  const guide = document.createElement('button')
  guide.className = 'link'
  guide.type = 'button'
  guide.textContent = t('firstRun.guide')
  guide.insertAdjacentHTML('beforeend', ARROW_SVG)
  guide.addEventListener('click', () => window.settings.openGuide())
  form.append(input, test, save, result, guide, detail)
  return {
    el: form,
    expand() {
      form.hidden = false
      input.focus()
    },
  }
}

// 「加一个自定义模型」弹窗：表单、预设和档位由主进程一包给齐，存好了用返回的行重画这一页
// id 是条目，options 是 { mode: 'add' } 或者 { modelIndex: 第几个模型 }
async function openCustom(id, options) {
  const back = await window.settings.customForm(id, options)
  if (!back || !back.ok) return
  openCustomDialog(back, { onSaved: (view) => renderModels(view) })
}

function modelRow(row) {
  const item = document.createElement('li')
  const dot = document.createElement('input')
  dot.type = 'radio'
  dot.name = 'models-default'
  // 名字那行是个 label，点了它就等于点了这个单选框
  dot.id = 'models-default-' + String(row.id || '').replace(/[^\w-]/g, '_')
  dot.checked = row.isDefault === true
  dot.disabled = row.canBeDefault !== true
  if (dot.disabled) dot.title = row.whyNot || ''
  dot.addEventListener('change', async () => {
    renderModels(await window.settings.chooseDefault(row.id))
  })
  item.append(dot)
  return finishRow(item, row, dot)
}

// 一行里圆点后面的部分：名字和小标、小字、模型名、右边按钮、钥匙框、并发
function finishRow(item, row, dot = null) {
  const text = document.createElement('div')
  text.className = 'text'
  const name = document.createElement('label')
  name.className = row.canBeDefault === true ? 'name' : 'name off'
  if (dot) name.htmlFor = dot.id
  if (!dot || dot.disabled) name.setAttribute('aria-disabled', 'true')
  name.append(row.name)
  for (const tag of row.tags || []) {
    const badge = document.createElement('span')
    badge.className = tag === t('modelPage.tagDefault') ? 'tag dark' : 'tag'
    badge.textContent = tag
    name.append(badge)
  }
  const note = document.createElement('p')
  note.className = 'note'
  note.textContent = row.note
  // 通行证那一行没有小字：不摆空行
  text.append(name)
  if (row.note) text.append(note)
  // 这一把钥匙底下的模型：一个模型一行，名字是正文的字，后面跟灰色的「修改」「删掉这个模型」。
  // （名字不做成红色链接：紧挨着红色「删除」看着像报错，也看不出名字能点）
  // 只有一个模型时不摆「删掉这个模型」：删了这条就不成立，要删得点右边删整条的「删除」（P2-7）
  const models = document.createElement('div')
  models.className = 'models'
  const several = (row.models || []).length > 1
  ;(row.models || []).forEach((model, index) => {
    const name = document.createElement('span')
    name.className = 'mname'
    name.textContent = model.name || model.id
    name.title = name.textContent
    const quiet = (text, extra, onClick) => {
      const one = document.createElement('button')
      one.type = 'button'
      one.className = `link quiet${extra}`
      one.textContent = text
      one.addEventListener('click', onClick)
      return one
    }
    const edit = quiet(t('modelPage.modify'), '', () => openCustom(row.id, { modelIndex: index }))
    const drop = several ? quiet(t('modelPage.removeModel'), ' drop', async () => {
      renderModels(await withAsk(await window.settings.removeModel(row.id, model.id), (confirmed) => window.settings.removeModel(row.id, model.id, { confirmed })))
    }) : null
    const one = document.createElement('div')
    one.className = 'model'
    one.append(...[name, edit, drop].filter(Boolean))
    models.append(one)
  })
  if (models.childElementCount > 0) text.append(models)
  const side = document.createElement('div')
  side.className = 'side'
  // 密钥框展不展开主进程算好了（keyOpen：一条能用的都没有才直接展开），别的时候点「填写密钥」「修改密钥」才展开
  const keyform = row.kind === 'deepseek' ? keyForm(row.keyOpen === true) : null
  for (const one of row.buttons || []) side.append(rowButton(row, one, keyform))
  item.append(text, side)
  if (keyform) item.append(keyform.el)
  if (row.canSetConcurrency === true) item.append(concurrencyField(row))
  return item
}

// 并发上限：同一把密钥同时能发几个请求，0 表示不限。普通用户用不上，收在每行的「高级」里（P2-7）
const openFolds = new Set()
function concurrencyField(row) {
  const fold = document.createElement('details')
  fold.className = 'conc-fold'
  const head = document.createElement('summary')
  head.textContent = t('custom.advanced')
  const wrap = document.createElement('div')
  wrap.className = 'conc'
  fold.append(head, wrap)
  // 改了数整张列表会重画：展开着的那行重画后还展开
  fold.open = openFolds.has(row.id)
  fold.addEventListener('toggle', () => { if (fold.open) openFolds.add(row.id); else openFolds.delete(row.id) })
  const label = document.createElement('span')
  label.className = 'conc-label'
  label.textContent = t('modelPage.concurrency')
  const input = document.createElement('input')
  input.type = 'number'
  input.min = '0'
  input.step = '1'
  input.className = 'conc-input'
  input.value = String(row.concurrency || 0)
  input.title = t('modelPage.concurrencyHint')
  input.addEventListener('change', async () => {
    renderModels(await window.settings.setConcurrency(row.id, Number(input.value)))
  })
  // 框后面一句小字：0 是不限
  const hint = document.createElement('span')
  hint.className = 'conc-hint'
  hint.textContent = t('modelPage.concurrencyHint')
  wrap.append(label, input, hint)
  return fold
}

// 画整张列表
function renderModels(view) {
  const safe = view || { rows: [], warning: null, message: '' }
  const list = document.querySelector('#models-list')
  list.replaceChildren()
  const rows = safe.rows || []
  for (const row of rows) list.append(modelRow(row))
  const warn = document.querySelector('#models-warn')
  warn.hidden = !safe.warning
  warn.textContent = safe.warning || ''
  document.querySelector('#models-message').textContent = safe.message || ''
}

async function initModels() {
  renderModels(await window.settings.models())
  document.querySelector('#models-add').addEventListener('click', () => openCustom(null, null))
}

// 能力页：技能、联网搜索、MCP 三张卡，加、删、改和开关都走主进程，回来重画这一页；最下面权限那一块跟着重读
async function refreshAbilities() {
  const view = await window.settings.abilitiesList()
  abData = view || abData
  renderAbilities(abData, abHandlers)
  refreshPerms()
}

// 权限那一块：每次都现读伙伴目录里的放行清单（任务窗侧栏收回了、对话里点了允许一次，这里回来就对得上）
const permHandlers = {
  onAct: (kind, row) => window.settings.permsAct(kind, row.bot, row.id).then((view) => renderPerms(view, permHandlers)),
}
function refreshPerms() {
  window.settings.perms().then((view) => renderPerms(view, permHandlers)).catch(() => {})
}
// 权限页顶那三档「伙伴在我电脑上跑命令」：点了发 IPC 给主进程存进 ability.json
//（插件和任务窗每次现读，改了下一条命令就生效，不用重起）
function pickExecMode(_kind, value) {
  window.settings.execModeSet(value).then((view) => renderExecMode(view, pickExecMode))
}

async function initExecMode() {
  renderExecMode(await window.settings.execMode(), pickExecMode)
}
// 设置窗开着、在能力页，用户去任务窗点了权限卡或收回又切回来：重读一遍
window.addEventListener('focus', () => {
  if (!document.querySelector('#page-caps').hidden) refreshPerms()
})

async function openMcpDialogFor(id) {
  const payload = await window.settings.abilitiesMcpForm(id || null)
  if (!payload || payload.ok !== true) return
  openMcpDialog(payload, {
    onSaved: () => refreshAbilities(),
    onRemove: (form, close) => {
      window.settings.abilitiesMcpRemove(form.id).then(() => {
        close()
        refreshAbilities()
      })
    },
  })
}

const abHandlers = {
  async onSkillButton(id, row) {
    if (id !== 'remove') return
    const yes = await openAskDialog({ text: t('abilities.removeConfirm', { name: row.name }), ok: t('common.delete'), cancel: t('common.cancel'), danger: true })
    if (!yes) return
    window.settings.abilitiesSkillRemove(row.id).then(() => refreshAbilities())
  },
  // 第二行里的仓库地址：用系统浏览器打开（主进程那边只放行 GitHub 仓库地址）
  onSkillLink(url) {
    window.settings.abilitiesOpenRepo(url)
  },
  onSkillToggle(row, on) {
    window.settings.abilitiesSkillToggle(row.source, row.id, on === true).then(refreshAbilities)
  },
  onToolToggle(row, on) {
    window.settings.abilitiesToolToggle(row.id, on === true).then(refreshAbilities)
  },
  // 「找电脑里的文件」那一行的「改范围」：开小窗改，关了重画这一页（第二行跟着换）
  onToolButton(id) {
    if (id !== 'find-edit') return
    void openFindScopeDialog({
      list: () => window.settings.findScopes(),
      add: () => window.settings.findScopeAdd(),
      remove: (path) => window.settings.findScopeRemove(path),
      reset: () => window.settings.findScopeReset(),
    }).then(refreshAbilities)
  },
  onMcpButton(id, row) {
    if (id === 'edit') openMcpDialogFor(row.id)
  },
  onMcpToggle(row, on) {
    window.settings.abilitiesMcpToggle(row.id, on === true).then(refreshAbilities)
  },
}

let abData = { skills: [], tools: [], mcp: [], mcpEmpty: true }

async function initAbilities() {
  document.querySelector('#ab-import').addEventListener('click', async () => {
    const back = await window.settings.abilitiesImport()
    const safe = back && typeof back === 'object' ? back : {}
    if (safe.canceled === true) return
    renderImportProblems(safe.ok === true ? [] : safe.problems || [safe.message || t('abilities.importFailed')])
    refreshAbilities()
  })
  document.querySelector('#ab-open-folder').addEventListener('click', async () => {
    await window.settings.abilitiesOpenFolder()
  })
  document.querySelector('#ab-mcp-add').addEventListener('click', () => openMcpDialogFor(null))
  await refreshAbilities()
}

// 显示页：两组档位按钮；点了发 IPC 给主进程，回来重画（开着的窗那边自己变）
function pickDisplay(kind, value) {
  window.settings.zoomSet(kind, value).then((view) => renderDisplay(view, pickDisplay))
}

async function initDisplay() {
  renderDisplay(await window.settings.zoom(), pickDisplay)
  renderHotkey(await window.settings.hotkey(), { set: (input) => window.settings.hotkeySet(input) })
}

showPage(initial)
// 窗开着时主进程点名切页（系统通知点进「关于」、小岛菜单「管理新闻」）；
// 带着 doc 的（首次运行的《隐私与使用声明》）直接打开关于页里那一篇
window.settings.onGo((page, doc) => {
  if (!PAGES.includes(page)) return
  showPage(page)
  if (page === 'about' && doc) aboutReady.then(() => openDoc(doc))
})
// 微信扫码在主进程那头登录上了：扫码弹窗还开着就交给它收尾（关窗、刷新）；弹窗已经关了，这里刷新通行证页
window.settings.onWechatDone(() => {
  if (document.dispatchEvent(new CustomEvent('wechat-done', { cancelable: true }))) void window.settings.userApply({}).then(afterPassChange)
})
const aboutReady = initAbout()
const wantedDoc = new URLSearchParams(location.search).get('doc')
if (initial === 'about' && wantedDoc) aboutReady.then(() => openDoc(wantedDoc))
initModels()
initAbilities()
initDisplay()
initExecMode()
