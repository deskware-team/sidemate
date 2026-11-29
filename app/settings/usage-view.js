// 设置 · 用户 · 模型用量（11-28：维度太单一）：最近 6 个月一排小柱子，点哪个月下面就看哪个月——
// 合计、几轮、联网几次，组成（缓存命中 / 没命中的输入 / 输出）一条分段条，按模型分几行；最下面最近 10 个任务。
// 数都是主进程按 usage.json 算好的（app/usage/index.mjs usageView），这里只画。页面脚本：不引 node:、不引 electron。

import { t } from '../copy/copy.mjs'

function el(tag, cls, text) {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text != null) node.textContent = text
  return node
}

function renderMonths(box, months, picked, onPick) {
  const row = el('div', 'um-bars')
  months.forEach((m, i) => {
    const col = el('button', `um-col${i === picked ? ' on' : ''}${m.current ? ' now' : ''}`)
    col.type = 'button'
    col.title = `${m.label} · ${m.total}`
    const track = el('span', 'um-track')
    const bar = el('i')
    // 有用量的月至少露一点，免得看着像没用
    bar.style.height = `${m.raw > 0 ? Math.max(4, m.height) : 0}%`
    track.append(bar)
    col.append(track, el('span', 'um-mon', m.label))
    col.addEventListener('click', () => onPick(i))
    row.append(col)
  })
  box.append(row)
}

function renderDetail(box, m) {
  const head = el('div', 'um-head')
  const left = el('div', 'um-sum')
  // 这个月没用过：只写一句，不摆「合计 0」（11-28 排查：0 和「没有用过」重复）
  left.append(el('p', 'um-title', t('usage.monthTitle', { month: m.label })))
  if (m.rounds) left.append(el('p', 'um-total', m.total))
  head.append(left, el('p', 'um-meta', m.rounds ? t('usage.monthMeta', { rounds: m.rounds, searches: m.searches }) : t('usage.monthEmpty')))
  box.append(head)
  if (!m.rounds) return
  // 组成：一条分段条 + 三行图例
  box.append(el('h3', 'um-h', t('usage.parts')))
  const stack = el('div', 'um-stack')
  for (const p of m.parts) {
    if (p.share <= 0) continue
    const seg = el('i', `um-seg ${p.id}`)
    seg.style.width = `${p.share}%`
    stack.append(seg)
  }
  const legend = el('ul', 'um-legend')
  for (const p of m.parts) {
    const li = el('li')
    const name = el('span', 'nm')
    name.append(el('i', `dot ${p.id}`), el('span', null, p.label))
    li.append(name, el('span', 'v', p.value), el('span', 'pc', t('usage.modelShare', { share: p.share })))
    legend.append(li)
  }
  box.append(stack, legend, el('p', 'um-note', t('usage.partsNote')))
  // 按模型分
  box.append(el('h3', 'um-h', t('usage.models')))
  const list = el('ul', 'um-models')
  for (const one of m.models) {
    const li = el('li')
    const name = el('span', 'nm', one.name)
    if (one.route) name.append(el('span', 'tag', one.route))
    const bar = el('span', 'um-mbar')
    const fill = el('i')
    fill.style.width = `${one.share}%`
    bar.append(fill)
    li.append(name, el('span', 'v', one.total), el('span', 'pc', t('usage.modelShare', { share: one.share })), bar)
    list.append(li)
  }
  box.append(list)
}

function renderRecent(list, recent) {
  list.replaceChildren()
  // 一个任务都没有：「最近 10 个任务」那个小标题也收起来
  const head = list.previousElementSibling
  if (head) head.hidden = !(recent || []).length
  for (const one of recent || []) {
    const row = el('li')
    row.append(el('span', 'name', one.name), el('span', 'date', one.date), el('span', 'count', one.usage))
    list.append(row)
  }
}

// view：主进程那份；没有 months（老数据）就只画最近的任务
export function renderUsage(root, view) {
  const safe = view || { months: [], recent: [] }
  const months = Array.isArray(safe.months) ? safe.months : []
  const top = root.querySelector('#usage-months')
  const detail = root.querySelector('#usage-detail')
  let picked = months.length - 1
  const draw = () => {
    top.replaceChildren()
    detail.replaceChildren()
    if (!months.length) return
    renderMonths(top, months, picked, (i) => { picked = i; draw() })
    renderDetail(detail, months[picked])
  }
  draw()
  renderRecent(root.querySelector('#usage-recent'), safe.recent)
}
