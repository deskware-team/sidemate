// 能力页最下面「权限」那一块（照 Grok Bot 的权限页，12-10）：页顶那三档「伙伴在我电脑上跑命令」（0.5.2）
// 加始终允许（「收回」原地问一句再收，跟侧栏一样）、允许过一次的（改成始终允许、删除记录）。
// 「始终停下并询问」那几条 12-11 起不列了。
// 跑在沙箱渲染进程里：只摆界面、收点击，读写走主进程（app/settings/permissions.mjs）。样子跟能力页别的卡一样。

import { el } from './abilities-view.js'
import { renderGroup } from './display-view.js'
import { t } from '../copy/copy.mjs'

let last = { keep: [], once: [] }
let handlers = {}
// 正在原地问「收回这条放行？」的那一行（伙伴编号:条目编号）
let asking = ''

const keyOf = (row) => `${row.bot}:${row.id}`

function button(label, onclick, { danger = false, focus = '' } = {}) {
  return el('button', { type: 'button', class: danger ? 'btn danger' : 'btn', text: label, onclick, ...(focus ? { 'data-focus': focus } : {}) })
}

// 一行：第一行做什么事（悬停看全路径）加哪个伙伴的小标，第二行一句，右边按钮
function line(row, name, note, buttons) {
  const head = el('p', { class: 'name', text: name })
  if (row.title) head.setAttribute('title', row.title)
  for (const badge of row.badges || []) head.append(el('span', { class: 'tag', text: badge.text }))
  const text = el('div', { class: 'text' }, head)
  if (note) text.append(el('p', { class: 'note', text: note, title: note }))
  const item = el('li', {}, text)
  if (buttons.length) item.append(el('div', { class: 'side' }, ...buttons))
  return item
}

// 画完把焦点放回刚才那一行的某个钮上（键盘用户点了「收回」「取消」不丢位置）
function focusOn(row, which) {
  for (const node of document.querySelectorAll?.('#perm-keep [data-focus]') || []) {
    if (node.getAttribute('data-focus') === `${which}:${keyOf(row)}`) node.focus()
  }
}

// 始终允许的一行：右边「收回」；点了原地变成「收回这条放行？」，第二行是哪一条，右边「取消」「收回」
function keepRow(row) {
  if (asking !== keyOf(row)) {
    const revoke = button(t('perm.revoke'), () => { asking = keyOf(row); draw(); focusOn(row, 'cancel') }, { focus: `revoke:${keyOf(row)}` })
    revoke.setAttribute('aria-label', `${t('perm.revoke')} ${row.name}`)
    return line(row, row.name, row.note, [revoke])
  }
  const back = () => { asking = ''; draw(); focusOn(row, 'revoke') }
  const item = line(row, t('perm.revokeAsk'), row.name, [
    button(t('common.cancel'), back, { focus: `cancel:${keyOf(row)}` }),
    button(t('perm.revoke'), () => { asking = ''; handlers.onAct?.('revoke', row) }, { danger: true }),
  ])
  item.className = 'asking'
  item.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return
    event.stopPropagation()
    back()
  })
  return item
}

// 允许过一次的一行：右边「改成始终允许」「删除记录」
function onceRow(row) {
  return line(row, row.name, row.note, [
    button(t('permPage.keep'), () => handlers.onAct?.('keep', row)),
    button(t('permPage.forget'), () => handlers.onAct?.('forget', row)),
  ])
}

// 一张列表卡：没条目时摆一句空状态
function fill(selector, rows, empty, make) {
  const list = document.querySelector(selector)
  if (!list) return
  list.replaceChildren()
  if (!rows.length) {
    if (empty) list.append(el('li', { class: 'empty', text: empty }))
    return
  }
  for (const row of rows) list.append(make(row))
}

function draw() {
  fill('#perm-keep', last.keep, t('permPage.keepEmpty'), keepRow)
  fill('#perm-once', last.once, t('permPage.onceEmpty'), onceRow)
}

// ───── 页顶那三档「伙伴在我电脑上跑命令」（0.5.2）─────
// 照显示页那两组档位的做法（display-view.js 的 renderGroup，不另造样式）：照常 / 每次都问 / 从不，
// 选中那档的说明写在按钮组左边那行小字里。view 是主进程 settings:exec-mode 回的那份 { execMode }；
// 点了哪一档 onPick(kind, value)，存进去由主进程办（插件和任务窗每次现读，下一条命令就生效）
export const EXEC_CHOICES = [
  { value: 'normal', label: t('permPage.execNormal'), note: t('permPage.execNormalNote') },
  { value: 'always', label: t('permPage.execAlways'), note: t('permPage.execAlwaysNote') },
  { value: 'never', label: t('permPage.execNever'), note: t('permPage.execNeverNote') },
]

export function renderExecMode(view, onPick) {
  const safe = view && typeof view === 'object' ? view : {}
  const current = EXEC_CHOICES.some((one) => one.value === safe.execMode) ? safe.execMode : 'normal'
  renderGroup(document.querySelector('#exec-seg'), 'exec', EXEC_CHOICES, current, onPick)
  const note = document.querySelector('#exec-note')
  if (note) note.textContent = EXEC_CHOICES.find((one) => one.value === current)?.note || ''
}

// 画这一块：view 是主进程 settings:perms 回的那份；handlers.onAct(kind, row)：revoke / keep / forget
export function renderPerms(view, next = {}) {
  const safe = view && typeof view === 'object' ? view : {}
  const list = (rows) => (Array.isArray(rows) ? rows.filter(Boolean) : [])
  last = { keep: list(safe.keep), once: list(safe.once) }
  handlers = next || {}
  if (!last.keep.some((row) => keyOf(row) === asking)) asking = ''
  draw()
}
