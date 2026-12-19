// 「通行证」页：桌伴通行证。没登录是一张卡、两个入口（微信扫码、体验码）；
// 登录了是权益（本周已用、有效期、在用哪份、排着哪些）、绑定的电脑（只看，解除在小程序里）。
// 「分享统计数据」不在这页，在「关于」页，跟自动检查更新放一起（不登录也有）。
// 还有三个弹窗：使用须知（滚到底才能勾）、输体验码、微信扫码（小程序码 + 8 位设备码，等小程序那边绑好）。
// 这一层只碰 DOM：页面在沙箱里，联网、存钥匙都走主进程（window.settings.user*）。

import { makeEscStack } from './overlay.js'
import { renderDoc } from './doc-view.js'
import { t } from '../copy/copy.mjs'
import { createCodeBoxes } from './code-boxes.js'
import { dayText } from './day.mjs'

const el = (tag, className, text) => {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text != null) node.textContent = text
  return node
}
const button = (label, className, onClick) => {
  const b = el('button', className || 'btn', label)
  b.type = 'button'
  if (onClick) b.addEventListener('click', onClick)
  return b
}
// 问不到本周已用时那一句：连不上 · 码停用或电脑被解绑 · 权益到期
const ERRORS = { net: 'userPage.error_net', bad: 'userPage.error_bad', device_removed: 'userPage.error_removed', no_entitlement: 'userPage.error_no_entitlement', code_bound: 'userPage.error_code_bound', account_banned: 'userPage.error_banned' }
// 这几种是这台电脑上的通行证用不了了：下面带「重新登录」，连不上（net）就不带

// 服务器给的到期日（秒）：按北京时间写成「12 月 3 日」（day.mjs，跟首次运行同一种写法）
const md = (sec) => ({ date: dayText(sec * 1000, { bj: true }) })
function seen(sec) {
  if (!sec) return ''
  const today = Math.floor((Date.now() / 1000 + 8 * 3600) / 86400)
  const n = today - Math.floor((sec + 8 * 3600) / 86400)
  if (n <= 0) return t('userPage.seenToday')
  if (n === 1) return t('userPage.seenYesterday')
  return t('userPage.seenDays', { n })
}

// 画上面这一块。view：主进程 settings:user 回的那份；h：几个动作
// 问服务器的那一会儿：一张跟权益卡一样大的卡，里面几条灰条慢慢闪
export function renderUserLoading(box) {
  const card = el('div', 'card pass-card pass-loading')
  card.setAttribute('aria-busy', 'true')
  card.setAttribute('aria-label', t('userPage.loading'))
  for (const w of ['40%', '72%', '56%']) {
    const bar = el('span', 'skeleton')
    bar.style.width = w
    card.append(bar)
  }
  box.replaceChildren(card)
}

export function renderUser(box, view, h) {
  box.replaceChildren()
  if (!view || !view.loggedIn) {
    const card = el('div', 'card pass-card')
    card.append(el('h2', 'pass-title', t('userPage.passTitle')))
    // 标题下面只留须知，不说「不用自己配密钥」
    card.append(button(t('userPage.termsLink'), 'link', () => h.onTerms()))
    const row = el('div', 'pass-actions')
    // 微信扫码听服务器开关（view.wechat）；关着时只有体验码，体验码那个按钮当主按钮
    if (view?.wechat === true) row.append(button(t('userPage.wechat'), 'btn dark', () => h.onWechat()), button(t('userPage.code'), 'btn', () => h.onCode()))
    else row.append(button(t('userPage.code'), 'btn dark', () => h.onCode()))
    card.append(row)
    box.append(card)
    return
  }
  const q = view.quota
  const card = el('div', 'card pass-card')
  const head = el('div', 'pass-head')
  const title = el('h2', 'pass-title', t('userPage.rights'))
  title.append(el('span', 'tag', view.login === 'wechat' ? t('userPage.viaWechat') : t('userPage.viaCode')))
  head.append(title, button(t('userPage.logout'), 'btn danger', () => h.onLogout()))
  card.append(head)
  if (!q) {
    card.append(el('p', 'pass-error', t(ERRORS[view.error] || ERRORS.net)))
    if (view.error && view.error !== 'net') {
      const row = el('div', 'pass-actions')
      row.append(button(t('userPage.relogin'), 'btn dark', () => h.onRelogin()))
      card.append(row)
    }
    box.append(card)
    return
  }
  // 本周已用（按月的码是本月已用）：大数字 + 条 + 小字
  const month = q.period === 'month'
  const big = el('div', 'pass-big')
  big.append(el('span', 'pct', `${Math.round(q.usedPercent)}%`), el('span', 'lbl', t(month ? 'userPage.usedMonth' : 'userPage.used')))
  const bar = el('div', 'pass-bar')
  const fill = el('i')
  fill.style.width = `${Math.max(0, Math.min(100, q.usedPercent))}%`
  bar.append(fill)
  // 本周用完了、到期了（服务器给的 state）：小字换成那一句，红字
  const off = q.state === 'exhausted' || q.state === 'expired'
  const tail = q.state === 'exhausted' ? t(month ? 'userPage.exhaustedMonth' : 'userPage.exhausted') : t(month ? 'userPage.resetMonth' : 'userPage.reset')
  const meta = q.state === 'expired' ? [t('userPage.expired')] : [tail]
  // 到期日用主进程算好的 passUntil（sidepass.mjs）：码还没开始用时服务器给的 until 不是到期日，那时是 0、不写
  if (q.state !== 'expired' && Number(view.passUntil) > 0) meta.push(t('userPage.until', md(view.passUntil)))
  card.append(big, bar, el('p', off ? 'pass-meta warn' : 'pass-meta', meta.join(' · ')))
  // 权益：在用的一份 + 排在后面的。体验码的名字服务器按批次号起（体验码 K3F9…），跟用户手里的码对不上：
  // 这台电脑登着的码写它真的尾号，别的只写「体验码」
  const codeName = (one, mine) => (one.kind === 'account' ? t('userPage.account') : mine && view.codeTail ? t('userPage.codeTail', { tail: view.codeTail }) : t('userPage.codeName'))
  const rows = el('ul', 'pass-rows')
  const cur = q.current
  if (cur) {
    const li = el('li')
    const name = el('span', 'nm', codeName(cur, view.login === 'code'))
    name.append(el('span', 'tag dark', t('userPage.inUse')))
    const right = cur.activated === false ? t('userPage.notStarted') : Number(cur.until) > 0 ? t('userPage.rowUntil', md(cur.until)) : ''
    li.append(name, el('span', 'rt', right))
    rows.append(li)
  }
  for (const one of q.queued || []) {
    const li = el('li')
    li.append(el('span', 'nm', codeName(one, false)), el('span', 'rt', t('userPage.queued')))
    rows.append(li)
  }
  if (rows.childElementCount) card.append(rows)
  // 微信账号登录的：权益怎么排说一句
  if (view.login === 'wechat') card.append(el('p', 'pass-note', t('userPage.rightsNote')))
  box.append(card)

  // 体验码登录的：介绍小程序，让他把码兑换进微信账号。跟「微信扫码登录」听同一个服务器开关，小程序上线前不显示。
  // 卡上不摆小程序码：摆着像是扫了就能绑，其实要点「绑到微信」才生成带这台电脑的那张码
  if (view.login === 'code' && view.wechat === true) {
    const mini = el('div', 'card pass-mini')
    const side = el('div', 'pass-mini-side')
    // 「绑到微信」：扫码登录时这台电脑上的码一起带进微信账号，不用再输那一长串
    const acts = el('div', 'pass-actions')
    acts.append(button(t('userPage.carry'), 'btn dark', () => h.onCarry()))
    side.append(el('h3', 'pass-sub', t('userPage.miniTitle')), el('p', 'pass-intro', t('userPage.miniIntro')), acts)
    mini.append(side)
    box.append(mini)
  }

  // 绑定的电脑：只看；微信账号登录的旁边「管理我的电脑」，弹小程序码去解绑
  const pcs = el('div', 'card pass-pcs')
  const list = q.computers || []
  const pcsHead = el('div', 'pass-head')
  pcsHead.append(el('h3', 'pass-sub', t('userPage.computers', { count: list.length, max: q.maxDevices || 5 })))
  if (view.login === 'wechat') pcsHead.append(button(t('userPage.managePcs'), 'link', () => h.onManagePcs()))
  pcs.append(pcsHead)
  const ul = el('ul', 'pass-rows')
  for (const one of list) {
    const li = el('li')
    const name = el('span', 'nm', one.computer || '')
    if (one.self) name.append(el('span', 'self', t('userPage.thisOne')))
    li.append(name, el('span', 'rt', seen(one.lastSeen)))
    ul.append(li)
  }
  if (!list.length) ul.append(el('li', 'empty', t('userPage.noComputers')))
  pcs.append(ul, el('p', 'pass-note', t('userPage.computersNote')))
  box.append(pcs)
}

// 弹窗外壳：标题、内容、底下一排按钮；Esc 关
// 等小程序码图加载好（data: 图一般马上就好）；最多等 5 秒，加载不出来也往下走
function imageReady(img, src) {
  return new Promise((resolve) => {
    const done = () => { clearTimeout(cap); img.onload = null; img.onerror = null; resolve() }
    const cap = setTimeout(done, 5000)
    img.onload = done
    img.onerror = done
    if (src) img.src = src
    else done()
  })
}

function dialogShell(titleText) {
  const overlay = el('div', 'overlay')
  const dialog = el('div', 'dialog pass-dialog')
  if (titleText) dialog.append(el('h2', 'dialog-title', titleText))
  const body = el('div', 'dialog-body')
  const actions = el('div', 'actions')
  dialog.append(body, actions)
  overlay.append(dialog)
  const stack = makeEscStack(document)
  let release = () => {}
  let onClose = () => {}
  const close = () => { overlay.remove(); release(); onClose() }
  release = stack.push({ close })
  document.body.append(overlay)
  return { dialog, body, actions, close, onClose: (fn) => { onClose = fn } }
}

// 「管理我的电脑」：小程序码 + 一句怎么解绑
export function openManageDialog({ qr }) {
  const d = dialogShell(t('userPage.managePcs'))
  const wrap = el('div', 'wx-wrap')
  const img = el('img', 'wx-qr')
  img.alt = ''
  img.src = qr || ''
  const side = el('div', 'wx-side')
  side.append(el('p', 'pass-intro', t('userPage.manageNote')))
  wrap.append(img, side)
  d.body.append(wrap)
  d.actions.append(button(t('userPage.close'), 'btn', () => d.close()))
}

// 使用须知：全文滚到底才能勾，勾了才能点「同意，继续」。回 true = 同意了
export function openTermsDialog({ text, needAgree = true }) {
  return new Promise((resolve) => {
    const d = dialogShell('')
    let agreed = false
    d.onClose(() => resolve(agreed))
    const doc = el('div', 'pass-terms md')
    renderDoc(doc, 'sidepass-terms.md', text || '')
    d.body.append(doc)
    if (!needAgree) {
      d.actions.append(button(t('userPage.close'), 'btn', () => d.close()))
      return
    }
    const hint = el('p', 'pass-hint', t('firstRun.passScrollHint'))
    const check = el('label', 'pass-check')
    const box = el('input')
    box.type = 'checkbox'
    box.disabled = true
    check.append(box, el('span', null, t('firstRun.passAgree')))
    const ok = button(t('firstRun.passContinue'), 'btn dark', () => { agreed = true; d.close() })
    ok.disabled = true
    box.addEventListener('change', () => { ok.disabled = !box.checked })
    // 滚到底（或者全文本来就不用滚）才放开勾选
    const atEnd = () => {
      // 提示只是藏起来（还占位），不然弹窗矮一截，底下的勾和按钮跳上去
      if (doc.scrollTop + doc.clientHeight >= doc.scrollHeight - 4) { box.disabled = false; hint.classList.add('gone') }
    }
    doc.addEventListener('scroll', atEnd)
    d.body.append(hint, check)
    d.actions.append(ok, button(t('userPage.close'), 'btn', () => d.close()))
    requestAnimationFrame(atEnd)
  })
}

// 输体验码：submit(code) 回 { ok, message }；成了就关
export function openCodeDialog({ submit }) {
  return new Promise((resolve) => {
    const d = dialogShell(t('firstRun.codeTitle'))
    let done = false
    d.onClose(() => resolve(done))
    // 四个格子：四格都满了「用这个码」才亮
    const boxes = createCodeBoxes({ onEnter: () => go.click() })
    const msg = el('p', 'pass-msg')
    d.body.append(el('p', 'pass-intro', t('firstRun.codeIntro')), boxes.el, boxes.hint, msg, el('p', 'pass-note', t('firstRun.codeNote')))
    const go = button(t('firstRun.codeUse'), 'btn dark', async () => {
      if (go.disabled || !boxes.value()) return
      go.disabled = true
      msg.textContent = ''
      const back = await submit(boxes.value())
      go.disabled = !boxes.value()
      if (back && back.ok) { done = true; d.close(); return }
      msg.textContent = back?.message || ''
    })
    go.disabled = true
    boxes.el.addEventListener('input', () => { go.disabled = !boxes.value() })
    d.actions.append(go, button(t('userPage.close'), 'btn', () => d.close()))
    boxes.focus()
  })
}

// 微信扫码：start() 要一个设备码，poll(poll) 问绑好没有。绑好了回 true。
// hint：顶上一句说明（「把体验码绑到微信」那种），一打开就显示。
// 码要几秒才拿得到：拿到之前码那块和右边几行是扫光的灰条，小程序码图和设备码都好了再一起出来
export function openWechatDialog({ start, poll, title = '', hint = '' }) {
  return new Promise((resolve) => {
    const d = dialogShell(title || t('userPage.wxTitle'))
    let timer = null
    let bound = false
    let closed = false
    // 主进程那头等到绑好、已经登录上了（settings:wechat-done，页面转成这个事件）：不管这边还在不在问，直接收尾
    const onDone = (event) => { event.preventDefault(); bound = true; d.close() }
    document.addEventListener('wechat-done', onDone)
    d.onClose(() => { closed = true; clearTimeout(timer); document.removeEventListener('wechat-done', onDone); resolve(bound) })
    const wrap = el('div', 'wx-wrap')
    const img = el('img', 'wx-qr')
    img.alt = ''
    const side = el('div', 'wx-side')
    const steps = el('ol', 'wx-steps')
    const code = el('div', 'wx-code')
    const meta = el('p', 'wx-meta')
    const status = el('p', 'wx-status')
    const bones = el('div', 'wx-bones')
    bones.setAttribute('aria-hidden', 'true')
    bones.append(el('span', 'skeleton'), el('span', 'skeleton wide'), el('span', 'skeleton short'))
    side.append(bones, steps, el('span', 'wx-label', t('userPage.wxCode')), code, meta, status)
    wrap.append(img, side)
    if (hint) d.body.append(el('p', 'pass-note wx-hint', hint))
    d.body.append(wrap)
    const loading = (on) => { wrap.classList.toggle('loading', on); wrap.setAttribute('aria-busy', on ? 'true' : 'false') }
    const again = button(t('userPage.wxRefresh'), 'btn', () => begin())
    again.hidden = true
    d.actions.append(again, button(t('userPage.close'), 'btn', () => d.close()))

    async function begin() {
      clearTimeout(timer)
      again.hidden = true
      status.textContent = ''
      code.textContent = ''
      img.removeAttribute('src')
      loading(true)
      const s = await start()
      if (closed) return
      if (!s || !s.ok) {
        loading(false)
        status.textContent = s?.kind === 'busy' ? t('userPage.wxBusy') : t('userPage.wxError')
        again.hidden = false
        return
      }
      await imageReady(img, s.qr || s.fallbackQr || '')
      if (closed) return
      loading(false)
      steps.replaceChildren(...(s.qr ? [el('li', null, t('userPage.wxStepScan'))] : [el('li', null, t('userPage.wxStep1')), el('li', null, t('userPage.wxStep2'))]))
      code.textContent = s.code
      meta.textContent = t('userPage.wxExpires', { min: Math.max(1, Math.round(((s.expiresAt || 0) - Date.now() / 1000) / 60)) })
      status.textContent = t('userPage.wxWaiting')
      const tick = async () => {
        if (closed) return
        if (Date.now() / 1000 > (s.expiresAt || 0)) { status.textContent = t('userPage.wxExpired'); again.hidden = false; return }
        const r = await poll(s.poll)
        if (closed) return
        if (r?.status === 'bound') { bound = true; d.close(); return }
        if (r?.status === 'expired') { status.textContent = t('userPage.wxExpired'); again.hidden = false; return }
        timer = setTimeout(tick, Math.min(10, Math.max(2, s.interval || 3)) * 1000)
      }
      timer = setTimeout(tick, Math.min(10, Math.max(2, s.interval || 3)) * 1000)
    }
    begin()
  })
}
