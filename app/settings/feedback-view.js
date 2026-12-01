// 「通行证」页下面的问题反馈：登录了通行证才有。
// 上面一张卡：写一段话（最多 300 字）、最多 3 张截图，「附带诊断信息」默认勾上，旁边「诊断信息详情」点开看要发出去的原文；
// 下面一张卡「我的反馈」：提过的、状态和我们的回复（小程序里提的也在，同一个账号）。
// 这一层只碰 DOM：选图、收诊断、联网都走主进程（window.settings.feedback*）。

import { makeEscStack } from './overlay.js'
import { t } from '../copy/copy.mjs'

// 跟服务器、小程序一样的上限（server/feedback.mjs 的 FEEDBACK）
export const MAX_CHARS = 300
export const MAX_SHOTS = 3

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

// 按字数（表情也算一个字），跟服务器一样
const count = (text) => Array.from(String(text || '')).length

// 主进程回的失败分类 → 那一句
const FAIL = { empty: 'feedback.empty', net: 'feedback.net', limit: 'feedback.limit', too_big: 'feedback.tooBig', bad_image: 'feedback.badImage', auth: 'feedback.auth' }
export const failText = (kind) => t(FAIL[kind] || 'feedback.other')

// 一条反馈的日子：服务器给秒或毫秒都认，北京时间的月、日
function dayOf(at) {
  const n = Number(at) || 0
  const ms = n > 1e12 ? n : n * 1000
  const d = new Date(ms + 8 * 3600 * 1000)
  return t('feedback.day', { month: d.getUTCMonth() + 1, day: d.getUTCDate() })
}

// 一张能折起来的卡：标题那一行点了展开、再点收起，默认收着（通行证页不用一进来就是一大张表）。
// 收着的时候里面写到一半的字、选的图都还在。note：标题旁边的小字；body：卡里的东西放这里
function fold(title, bodyClass) {
  const root = el('details', 'card fb-fold')
  const sum = el('summary', 'fb-sum')
  const note = el('span', 'fb-sum-note')
  sum.append(el('h3', 'pass-sub', title), note)
  const body = el('div', bodyClass)
  root.append(sum, body)
  return { root, body, note }
}

// 画两张卡。h：pick() 选图、diag() 收诊断、submit(form) 提交、list() 取我的反馈
export function renderFeedback(box, h) {
  box.replaceChildren()
  let shots = [] // [{ path, name, thumb }]
  let diagText = null // 点开过「诊断信息详情」：发的就是看到的这一份

  const form = fold(t('feedback.title'), 'fb-card')
  const area = el('textarea', 'fb-text')
  area.placeholder = t('feedback.placeholder')
  area.setAttribute('aria-label', t('feedback.title'))
  area.rows = 4
  const counter = el('span', 'fb-count')
  const syncCount = () => {
    const n = count(area.value)
    counter.textContent = t('feedback.count', { n, max: MAX_CHARS })
    counter.classList.toggle('over', n > MAX_CHARS)
  }
  area.addEventListener('input', syncCount)
  syncCount()
  const areaWrap = el('div', 'fb-area')
  areaWrap.append(area, counter)

  // 截图：缩略图一排，右上角 ×；没满时后面一个「添加截图」
  const shotRow = el('div', 'fb-shots')
  const msg = el('p', 'fb-msg')
  // 提交中、交好了、没交上：读屏也念
  msg.setAttribute('role', 'status')
  msg.setAttribute('aria-live', 'polite')
  const drawShots = () => {
    shotRow.replaceChildren()
    shots.forEach((one, index) => {
      const item = el('div', 'fb-shot')
      const img = el('img')
      img.alt = one.name || ''
      img.src = one.thumb || ''
      const x = button('×', 'fb-x', () => { shots.splice(index, 1); drawShots() })
      x.title = t('feedback.removeShot')
      x.setAttribute('aria-label', t('feedback.removeShot'))
      item.append(img, x)
      shotRow.append(item)
    })
    if (shots.length < MAX_SHOTS) {
      shotRow.append(button(t('feedback.addShot'), 'btn', async () => {
        const back = await Promise.resolve(h.pick(MAX_SHOTS - shots.length)).catch(() => null)
        // 上一回的提示先清掉；同一张图不加两次；选多了（主进程只收剩下的格数）说一句
        msg.textContent = back?.kind ? failText(back.kind) : ''
        const have = new Set(shots.map((one) => one.path))
        const picked = (Array.isArray(back?.files) ? back.files : []).filter((one) => !have.has(one.path) && have.add(one.path))
        shots = [...shots, ...picked].slice(0, MAX_SHOTS)
        if (back?.more) msg.textContent = t('feedback.shotFull', { max: MAX_SHOTS })
        drawShots()
      }))
    } else {
      shotRow.append(el('span', 'fb-full', t('feedback.shotFull', { max: MAX_SHOTS })))
    }
  }
  drawShots()

  // 附带诊断信息：默认勾上；旁边「诊断信息详情」弹出原文
  const diagRow = el('div', 'fb-diag')
  const check = el('label', 'pass-check')
  const withDiag = el('input')
  withDiag.type = 'checkbox'
  withDiag.checked = true
  check.append(withDiag, el('span', null, t('feedback.withDiag')))
  diagRow.append(check, button(t('feedback.diagDetail'), 'link', async () => {
    const text = await openDiagDialog({ load: () => h.diag() })
    if (typeof text === 'string' && text) diagText = text
  }))

  const send = button(t('feedback.submit'), 'btn dark', async () => {
    const text = area.value.trim()
    if (!text) { msg.textContent = failText('empty'); return }
    if (count(text) > MAX_CHARS) { msg.textContent = t('feedback.tooLong', { max: MAX_CHARS }); return }
    send.disabled = true
    msg.textContent = t('feedback.sending')
    // 主进程那头抛了也要把按钮放开（不然一直灰着、停在「正在提交」），按「没提交上」说
    // diag：false 不带；true 现收一份；'shown' 点开看过详情——主进程那份还新鲜（几分钟内收的）就发看到的那一份
    const back = await Promise.resolve(h.submit({ text, shots: shots.map((one) => one.path), diag: withDiag.checked ? (diagText ? 'shown' : true) : false })).catch(() => null)
    send.disabled = false
    if (!back?.ok) { msg.textContent = failText(back?.kind); return }
    area.value = ''
    shots = []
    diagText = null
    syncCount()
    drawShots()
    msg.textContent = t('feedback.sent')
    drawMine(mine, back.list)
  })
  const acts = el('div', 'fb-acts')
  acts.append(send, msg)
  form.body.append(areaWrap, shotRow, diagRow, acts)

  // 我的反馈：先摆标题，取到了再画；收着的时候标题旁边写一共几条、几条待处理
  const mine = fold(t('feedback.mine'), 'fb-mine')
  box.append(form.root, mine.root)
  Promise.resolve(h.list()).then((back) => {
    if (back?.ok) drawMine(mine, back.list)
    else mine.body.append(el('p', 'pass-note', t('feedback.mineFailed')))
  }).catch(() => mine.body.append(el('p', 'pass-note', t('feedback.mineFailed'))))
}

// 「我的反馈」一条一行：日子、状态，正文，图几张，我们的回复
function drawMine(mine, list) {
  mine.body.replaceChildren()
  const rows = Array.isArray(list) ? list : []
  const pending = rows.filter((one) => one.status !== 'handled').length
  mine.note.textContent = !rows.length ? '' : pending ? t('feedback.mineCountPending', { n: rows.length, pending }) : t('feedback.mineCount', { n: rows.length })
  if (!rows.length) { mine.body.append(el('p', 'pass-note', t('feedback.mineEmpty'))); return }
  const ul = el('ul', 'fb-list')
  for (const one of rows) {
    const li = el('li')
    const head = el('div', 'fb-head')
    head.append(el('span', 'fb-day', dayOf(one.at)))
    if (one.source === 'mp') head.append(el('span', 'tag', t('feedback.fromMp')))
    const done = one.status === 'handled'
    head.append(el('span', done ? 'fb-state done' : 'fb-state', t(done ? 'feedback.handled' : 'feedback.pending')))
    li.append(head, el('p', 'fb-body', String(one.text || '')))
    const n = Array.isArray(one.images) ? one.images.length : 0
    const purged = Number(one.imagesPurged) || 0
    if (n || purged) li.append(el('p', 'pass-note', n ? t('feedback.pics', { n }) : t('feedback.picsPurged', { n: purged })))
    if (one.reply) li.append(el('p', 'fb-reply', t('feedback.reply', { text: one.reply })))
    ul.append(li)
  }
  mine.body.append(ul)
}

// 「诊断信息详情」：一句说明 + 要发出去的原文（等宽、能滚）。回看到的那段原文（关了才回）
export function openDiagDialog({ load }) {
  return new Promise((resolve) => {
    const overlay = el('div', 'overlay')
    const dialog = el('div', 'dialog pass-dialog fb-diag-dialog')
    dialog.append(el('h2', 'dialog-title', t('feedback.diagDetail')))
    const body = el('div', 'dialog-body')
    const pre = el('pre', 'fb-diag-text', t('feedback.diagLoading'))
    body.append(el('p', 'pass-note', t('feedback.diagNote')), pre)
    const actions = el('div', 'actions')
    let text = ''
    const stack = makeEscStack(document)
    let release = () => {}
    const close = () => { overlay.remove(); release(); resolve(text) }
    release = stack.push({ close })
    actions.append(button(t('userPage.close'), 'btn', close))
    dialog.append(body, actions)
    overlay.append(dialog)
    document.body.append(overlay)
    Promise.resolve(load()).then((back) => {
      text = typeof back?.text === 'string' ? back.text : ''
      pre.textContent = text
    }).catch(() => { pre.textContent = '' })
  })
}
