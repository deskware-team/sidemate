// 小岛右键菜单的页面：主进程给几项（app/pet/menu.mjs 的 petMenuItems），这里画出来、接鼠标和键盘。
// 鼠标悬停、上下键都是同一个「亮着的那行」；回车、空格、点一下都是选它；Esc、点四周透明的那圈都是收。
// 「置顶」那行是 menuitemcheckbox：读屏念 say（置顶，开 / 置顶，关），开关的样子跟着 aria-checked 走。
import { paint } from '../../copy/copy.mjs'
import { moveTo } from './nav.mjs'

paint(document)

const box = document.getElementById('menu')
box.setAttribute('aria-label', document.title)
// 能点的那几行：{ id, el }
let rows = []
let active = -1

function fill(el, item) {
  el.setAttribute('role', item.toggle ? 'menuitemcheckbox' : 'menuitem')
  el.querySelector('.label').textContent = item.label
  el.classList.toggle('dot', item.dot === true)
  if (item.toggle) el.setAttribute('aria-checked', item.on ? 'true' : 'false')
  if (item.say) el.setAttribute('aria-label', item.say)
  else el.removeAttribute('aria-label')
}

function rowOf(item) {
  const el = document.createElement('div')
  el.className = item.toggle ? 'row toggle' : 'row'
  el.dataset.id = item.id
  el.tabIndex = -1
  const label = document.createElement('span')
  label.className = 'label'
  el.append(label)
  if (item.toggle) {
    const knob = document.createElement('span')
    knob.className = 'switch'
    knob.setAttribute('aria-hidden', 'true')
    el.append(knob)
  }
  fill(el, item)
  return el
}

// 同样几项就地改（开关能滑过去），不一样就整个重画
function render(items) {
  const list = Array.isArray(items) ? items : []
  const ids = list.filter((one) => one.id !== 'sep').map((one) => one.id).join(',')
  if (rows.length && ids === rows.map((row) => row.id).join(',')) {
    for (const item of list) {
      const row = rows.find((one) => one.id === item.id)
      if (row) fill(row.el, item)
    }
    return
  }
  box.replaceChildren()
  rows = []
  for (const item of list) {
    if (item.id === 'sep') {
      const sep = document.createElement('div')
      sep.className = 'sep'
      sep.setAttribute('role', 'separator')
      box.append(sep)
      continue
    }
    const el = rowOf(item)
    rows.push({ id: item.id, el })
    box.append(el)
  }
}

// 亮哪一行（-1：都不亮，焦点回到整个菜单上）；焦点跟着走，读屏才念得到
function setActive(index) {
  active = index >= 0 && index < rows.length ? index : -1
  rows.forEach((row, i) => row.el.classList.toggle('on', i === active))
  const target = active >= 0 ? rows[active].el : box
  if (document.activeElement !== target) target.focus({ preventScroll: true })
}

const indexOf = (target) => rows.findIndex((row) => row.el === target?.closest?.('.row'))
const pick = (index) => { if (rows[index]) window.menu.pick(rows[index].id) }

box.addEventListener('mousemove', (event) => {
  const index = indexOf(event.target)
  if (index >= 0 && index !== active) setActive(index)
})
box.addEventListener('mouseleave', () => setActive(-1))
box.addEventListener('click', (event) => pick(indexOf(event.target)))
// 窗比面板大一圈（给阴影留的，透明）：按在那上面跟按在菜单外面一样，收
document.addEventListener('mousedown', (event) => { if (!box.contains(event.target)) window.menu.dismiss('outside') })
addEventListener('contextmenu', (event) => event.preventDefault())
addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    event.preventDefault()
    window.menu.dismiss('esc')
    return
  }
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    if (!event.repeat) pick(active)
    return
  }
  const next = moveTo(rows.length, active, event.key, event.shiftKey)
  if (next === null) return
  event.preventDefault()
  setActive(next)
})

window.menu.onOpen(({ seq, items }) => {
  render(items)
  setActive(-1)
  document.body.classList.remove('shut')
  // 每次露脸都从头淡进来一遍
  box.classList.remove('in')
  void box.offsetWidth
  box.classList.add('in')
  window.menu.painted(seq)
})
window.menu.onItems((items) => render(items))
window.menu.onClose((seq) => {
  document.body.classList.add('shut')
  setActive(-1)
  // 藏掉的这一帧画出来了再让主进程藏窗
  requestAnimationFrame(() => requestAnimationFrame(() => window.menu.cleared(seq)))
})
window.menu.ready()
