// 任务窗右边那块侧栏（0.5，12-08 照 Grok Bot 的侧栏定稿）的页面这头：
//   顶上左边齿轮（点开改名字和颜色，最下面「删除这个伙伴」）、右边 ×；中间大头像和名字；两个页签「动态」「资料」。
//   动态：定时任务（做什么、什么时候做，右边 × 删、开关停），放行过的（有才有，右边「收回」），
//   它用过浏览器就多一块「工具」（点了看它的浏览器）；
//   资料：搜文件名、筛（全部 / 它做的 / 你给它的 / 以前的新闻）、按「今天」「更早」分组，一组多了折起来。
//   预览时（view.preview）：侧栏那个位置主进程贴了一块预览视图上去，这里只空出地方。
// 删东西都先原地问一句（12-09 u3 P1-2 / u4 P1-4）：定时任务的 × 点了卡片变成「删掉这个定时任务？取消 / 删除」，
// 齿轮里「删除这个伙伴」点了也是原地问，不弹系统框。
// 资料页的搜索框一直是同一个节点：打字只换下面的结果，不重画整块（12-09 u1/u2：打一个字就丢焦点，输入法组字被打断）。
// 重画前焦点在哪个钮上（data-key），画完放回去：键盘用的人点了开关、换了页签，焦点不掉回页面。
// 只建节点、照视图画；动作都走外面给的 act。页面模块：不引 node: 和 electron。

import { avatarEl } from './rail-view.js'
import { t } from '../copy/copy.mjs'
import { NAME_MAX, nameIssue } from '../bots/name.mjs'

function el(tag, cls, text) {
  const one = document.createElement(tag)
  if (cls) one.className = cls
  if (text != null) one.textContent = text
  return one
}

function button(cls, text, key) {
  const btn = el('button', cls, text)
  btn.type = 'button'
  if (key) btn.dataset.key = key
  return btn
}

function iconButton(cls, src, key) {
  const btn = button(cls, null, key)
  const img = document.createElement('img')
  img.src = src
  img.width = 16
  img.height = 16
  img.alt = ''
  btn.append(img)
  return btn
}

// 只有图标的钮：停上去的提示和读屏念的是同一句
function nameIcon(btn, label) {
  btn.title = label
  btn.setAttribute('aria-label', label)
}

// 名字最多 12 个字（跟 app/bots/name.mjs 的 NAME_MAX 一样；这里只作兜底，规矩在那儿）
const NAME_MAX_UI = NAME_MAX
// 红字（跟 app/bots/colors.mjs 的朱红一样）
const NOTE_COLOR = '#B4432D'
// 资料一组先露几份，多了「展开」
const FOLD_AT = 5

// root：侧栏那个 <aside>；act(action)：交给主进程
export function createSidePanel({ root, act }) {
  const head = el('div', 'shead')
  const gear = iconButton('sicon sgear', 'icons/gear.svg')
  const close = iconButton('sicon sclose', 'icons/close.svg')
  head.append(gear, el('div', 'sspace'), close)
  // 齿轮点开：改名字和颜色（名字一行、几个颜色圆点、取消 / 保存），最下面「删除这个伙伴」
  const form = el('form', 'sedit')
  form.hidden = true
  const nameInput = document.createElement('input')
  nameInput.type = 'text'
  // 不设 maxLength：那是按 UTF-16 码元算的，12 个表情只放得进 6 个；超长了下面写红字告诉用户
  // 名字有问题时冒出来的那句红字（超长、重名）
  const nameNote = el('div', 'snote')
  nameNote.hidden = true
  nameNote.style.color = NOTE_COLOR
  nameNote.setAttribute('role', 'alert')
  const swatches = el('div', 'sswatches')
  const actions = el('div', 'sactions')
  const cancel = button('scancel')
  const save = el('button', 'ssave')
  save.type = 'submit'
  actions.append(cancel, save)
  const drop = el('div', 'sdrop')
  form.append(nameInput, nameNote, swatches, actions, drop)
  // 大头像和名字、页签、下面那块：一直是这几个节点，只换里面
  const body = el('div', 'sbody')
  const hero = el('div', 'shero')
  const tabs = el('div', 'stabs')
  const pane = el('div', 'spane')
  root.append(head, form, body)

  let view = null
  let top = null
  let drawn = ''
  let query = ''
  let filter = 'all'
  const unfolded = new Set()
  let color = ''
  let asking = '' // 哪条定时任务在问「删掉吗」
  let revoking = '' // 哪条放行在问「收回吗」
  let dropping = false // 齿轮里「删除这个伙伴」在问「删掉吗」

  close.addEventListener('click', () => act({ type: 'side', open: false }))

  // 焦点在哪个带 data-key 的钮上；画完找同一个 key 放回去
  function focusedKey() {
    const one = document.activeElement
    return one && root.contains(one) ? one.dataset.key || '' : ''
  }
  function refocus(key) {
    if (!key) return
    const one = [...root.querySelectorAll('[data-key]')].find((each) => each.dataset.key === key)
    if (one && one !== document.activeElement) one.focus()
  }

  // ── 齿轮：改名字和颜色
  // 名字有没有问题：空名、超长、跟别的伙伴重名（自己原来的名字不算）
  function nameProblem(text) {
    const id = top?.bot?.id || ''
    const taken = (top?.bots || []).filter((one) => one && one.id !== id).map((one) => one.name).filter(Boolean)
    return nameIssue(text, { taken })
  }
  function sayProblem(issue) {
    nameNote.hidden = !issue
    nameNote.textContent = issue === 'empty' ? t('top.newBotNameEmpty') : issue === 'long' ? t('top.newBotNameLong', { count: NAME_MAX_UI }) : issue === 'taken' ? t('top.newBotNameTaken') : ''
  }
  nameInput.addEventListener('input', () => {
    const issue = nameProblem(nameInput.value)
    sayProblem(issue === 'empty' ? '' : issue)
  })

  function paintSwatches() {
    for (const one of swatches.children) {
      const on = one.dataset.color === color
      one.classList.toggle('on', on)
      one.setAttribute('aria-pressed', String(on))
    }
  }
  // 「删除这个伙伴」那一块：桌伴没有；在干活时灰着、下面说为什么；点了原地问一句
  function paintDrop() {
    const remove = view?.remove
    const labels = view?.labels
    drop.hidden = !remove || !labels
    if (drop.hidden) { dropping = false; drop.replaceChildren(); return }
    if (remove.busy) dropping = false
    if (dropping) {
      const no = button('scancel', labels.cancel, 'drop-no')
      const yes = button('sdanger', labels.delete, 'drop-yes')
      no.addEventListener('click', () => { dropping = false; paintDrop(); refocus('drop') })
      yes.addEventListener('click', () => {
        dropping = false
        const id = top?.bot?.id || ''
        closeForm()
        if (id) act({ type: 'bot-delete', id })
      })
      const row = el('div', 'sactions')
      row.append(no, yes)
      drop.replaceChildren(el('div', 'sask', labels.removeAsk), row)
      return
    }
    const btn = button('sdropbtn', labels.removeBot, 'drop')
    btn.disabled = remove.busy
    btn.addEventListener('click', () => { dropping = true; paintDrop(); refocus('drop-no') })
    drop.replaceChildren(btn, ...(remove.busy ? [el('div', 'snote', labels.removeBusy)] : []))
  }
  function openForm() {
    const bot = top?.bot
    if (!bot) return
    form.hidden = false
    gear.classList.add('on')
    gear.setAttribute('aria-expanded', 'true')
    nameInput.value = bot.name
    sayProblem('')
    color = bot.color
    const names = view?.labels?.colors || {}
    swatches.replaceChildren(...(top.palette || []).map((one) => {
      const dot = button('sswatch')
      dot.dataset.color = one
      dot.style.background = one
      const label = names[String(one).toUpperCase()] || one
      dot.title = label
      dot.setAttribute('aria-label', label)
      dot.addEventListener('click', () => { color = one; paintSwatches() })
      return dot
    }))
    paintSwatches()
    dropping = false
    paintDrop()
    nameInput.focus()
    nameInput.select()
  }
  function closeForm() {
    form.hidden = true
    dropping = false
    gear.classList.remove('on')
    gear.setAttribute('aria-expanded', 'false')
  }
  gear.addEventListener('click', () => (form.hidden ? openForm() : closeForm()))
  cancel.addEventListener('click', () => { closeForm(); gear.focus() })
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    const next = nameInput.value.trim()
    // 空名、超长、重名：红字说清，不改
    const issue = nameProblem(next)
    if (issue) { sayProblem(issue); nameInput.focus(); return }
    closeForm()
    gear.focus()
    act({ type: 'bot-edit', name: next, color })
  })

  // ── 动态：定时任务一行（钟 · 做什么 / 什么时候做 · × · 开关），没有就两句「还没有定时任务」「跟它说…就会出现在这里」
  function clockEl() {
    const icon = document.createElement('img')
    icon.className = 'sclock'
    icon.src = 'icons/routine.svg'
    icon.width = 16
    icon.height = 16
    icon.alt = ''
    return icon
  }
  // 点了 ×：卡片原地变成「删掉这个定时任务？」，右边取消 / 删除；Esc 也是取消
  function askEl(one, labels) {
    const card = el('div', 'scard sroutine asking')
    const texts = el('div', 'stexts')
    const what = el('div', 'swhen', one.title)
    what.title = one.full
    texts.append(el('div', 'stitle', labels.routineAsk), what)
    const no = button('sbtn', labels.cancel, `no:${one.id}`)
    const yes = button('sbtn sdanger', labels.delete, `yes:${one.id}`)
    const back = () => { asking = ''; draw(true); refocus(`del:${one.id}`) }
    no.addEventListener('click', back)
    yes.addEventListener('click', () => { asking = ''; act({ type: 'routine-delete', id: one.id }) })
    card.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      back()
    })
    // 两个按钮另起一行、靠左：不落在原来 × 和开关的位置上（12-10 李老师：手一抖点开关点中了「删除」；双击 × 也不会第二下点中）
    const row = el('div', 'saskrow')
    row.append(no, yes)
    card.append(clockEl(), texts, row)
    return card
  }
  function routineEl(one, labels) {
    if (asking === one.id) return askEl(one, labels)
    const card = el('div', one.on ? 'scard sroutine' : 'scard sroutine off')
    const texts = el('div', 'stexts')
    const title = el('div', 'stitle', one.title)
    title.title = one.full
    texts.append(title, ...(one.when ? [el('div', 'swhen', one.when)] : []))
    // 右边那个小钮：不在跑是「试一次」（点了马上按这条跑一期，照定时任务进运行记录）；正在跑换成「停下」（点它停掉这一期）
    const btn = button('sbtn', one.running ? labels.routineStop : labels.routineRun, `${one.running ? 'stop' : 'go'}:${one.id}`)
    btn.setAttribute('aria-label', `${one.running ? labels.routineStop : labels.routineRun} ${one.title}`)
    btn.addEventListener('click', () => act(one.running ? { type: 'routine-stop', id: one.id } : { type: 'routine-run', id: one.id }))
    const del = iconButton('sicon sdel', 'icons/close.svg', `del:${one.id}`)
    del.title = labels.delete
    del.setAttribute('aria-label', `${labels.delete} ${one.title}`)
    del.addEventListener('click', () => { asking = one.id; draw(true); refocus(`no:${one.id}`) })
    const sw = el('label', 'switch')
    const input = document.createElement('input')
    input.type = 'checkbox'
    input.checked = one.on
    input.dataset.key = `sw:${one.id}`
    input.setAttribute('aria-label', one.title)
    input.addEventListener('change', () => act({ type: 'routine-on', id: one.id, on: input.checked }))
    sw.append(input, el('span', 'track'))
    // 盯的文件夹不在了、不给它看了（暂停那种）：不给「试一次」，点了也跑不成（12-15 x8a）
    card.append(clockEl(), texts, ...(one.stuck && !one.running ? [] : [btn]), del, sw)
    return card
  }
  // 放行过的一行：做什么（悬停看全路径）/ 用过几次 · 右边「收回」。点了原地问一句，取消 / 收回另起一行靠左（跟定时任务的删除一样）
  function grantEl(one, labels) {
    const card = el('div', revoking === one.id ? 'scard sgrant asking' : 'scard sgrant')
    const texts = el('div', 'stexts')
    const what = el('div', revoking === one.id ? 'swhen' : 'stitle', one.what)
    what.title = one.full
    if (revoking !== one.id) {
      texts.append(what, el('div', 'swhen', one.uses))
      const btn = button('sbtn', labels.revoke, `revoke:${one.id}`)
      btn.setAttribute('aria-label', `${labels.revoke} ${one.what}`)
      btn.addEventListener('click', () => { revoking = one.id; draw(true); refocus(`keep:${one.id}`) })
      card.append(texts, btn)
      return card
    }
    texts.append(el('div', 'stitle', labels.revokeAsk), what)
    const no = button('sbtn', labels.cancel, `keep:${one.id}`)
    const yes = button('sbtn sdanger', labels.revoke, `drop:${one.id}`)
    const back = () => { revoking = ''; draw(true); refocus(`revoke:${one.id}`) }
    no.addEventListener('click', back)
    yes.addEventListener('click', () => { revoking = ''; act({ type: 'grant-revoke', id: one.id }) })
    card.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      back()
    })
    const row = el('div', 'saskrow')
    row.append(no, yes)
    card.append(texts, row)
    return card
  }
  function activityEl(side) {
    const out = [el('div', 'slabel', side.labels.routines)]
    if (!side.routines.some((one) => one.id === asking)) asking = ''
    if (side.routines.length) out.push(...side.routines.map((one) => routineEl(one, side.labels)))
    else out.push(el('div', 'sempty', side.labels.noRoutines), el('div', 'sempty shint', side.labels.routinesHint))
    // 放行过的：一条没有就不显示这一节
    const grants = side.grants || []
    if (!grants.some((one) => one.id === revoking)) revoking = ''
    if (grants.length) out.push(el('div', 'slabel', side.labels.granted), ...grants.map((one) => grantEl(one, side.labels)))
    // 工具：它的浏览器起着才有（跟顶栏那个小图标同一个条件）；它在用时点亮
    const browser = top?.browser
    if (browser) {
      out.push(el('div', 'slabel', side.labels.tools))
      const card = button(browser.busy ? 'scard stool busy' : 'scard stool', null, 'browser')
      card.title = browser.tip || ''
      const thumb = el('span', 'sthumb')
      thumb.append(avatarEl(top.bot?.color, browser.busy ? 'rava run' : 'rava'))
      card.append(el('span', 'stitle', side.labels.browser), thumb)
      card.addEventListener('click', () => act({ type: 'browser-open' }))
      out.push(card)
    }
    return out
  }

  // ── 资料：搜索框、筛选、按今天 / 更早分组。三块都是常驻节点，打字、筛选只换结果（results）
  const findBox = el('div', 'sfindbox')
  const findIcon = document.createElement('img')
  findIcon.src = 'icons/search.svg'
  findIcon.width = 16
  findIcon.height = 16
  findIcon.alt = ''
  const findInput = document.createElement('input')
  findInput.type = 'text'
  findBox.append(findIcon, findInput)
  const filters = el('div', 'sfilters')
  const results = el('div', 'sresults')
  // 资料页顶上：用户给它选的文件夹（只读，0.5.1）。一行一个（名字，悬停看全路径，右边「收回」），下面「加一个文件夹」
  const folderBox = el('div', 'sfolderbox')
  function paintFolders(side) {
    const labels = side.labels
    const rows = side.folders.map((one) => {
      const row = el('div', 'sfile sfolder')
      const name = el('span', 'sname', one.name)
      name.title = one.path
      const drop = button('sbtn', labels.removeFolder, `unpick:${one.path}`)
      drop.setAttribute('aria-label', `${labels.removeFolder} ${one.name}`)
      drop.addEventListener('click', () => act({ type: 'folder-remove', path: one.path }))
      row.append(name, drop)
      return row
    })
    const add = button('smore sadd', labels.addFolder, 'folder-add')
    add.addEventListener('click', () => act({ type: 'folder-add' }))
    const card = el('div', 'scard sfolders')
    card.append(...rows, add)
    folderBox.replaceChildren(el('div', 'slabel', labels.folders), card)
  }
  let drawnFilters = ''
  // 输入法组字的时候不筛（拼音字母不算搜的词），组完再筛；筛的时候只动下面的结果，框本身不动
  const search = () => { query = findInput.value.trim().toLowerCase(); paintFiles() }
  findInput.addEventListener('input', (event) => { if (!event.isComposing) search() })
  findInput.addEventListener('compositionend', search)
  findInput.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return
    // 组字时的 Esc 是输入法自己的（撤掉候选），别让它往上把侧栏关了
    if (event.isComposing || event.keyCode === 229) { event.stopPropagation(); return }
    if (!findInput.value) return
    event.stopPropagation()
    findInput.value = ''
    search()
  })
  function fileEl(one) {
    const btn = button('sfile', null, `file:${one.path}`)
    btn.title = one.full || one.name
    const badge = el('span', 'cbadge', one.letter)
    badge.dataset.kind = one.letter
    btn.append(badge, el('span', 'sname', one.name))
    btn.addEventListener('click', () => act({ type: 'side-file', path: one.path }))
    return btn
  }
  function groupEl(id, label, rows, labels) {
    const open = unfolded.has(id) || rows.length <= FOLD_AT
    const card = el('div', 'scard sfiles')
    card.append(...(open ? rows : rows.slice(0, FOLD_AT)).map(fileEl))
    if (!open) {
      const more = button('smore', labels.unfold)
      more.addEventListener('click', () => {
        unfolded.add(id)
        paintFiles()
        // 焦点放到刚露出来的第一份上
        refocus(`file:${rows[FOLD_AT].path}`)
      })
      card.append(more)
    }
    return [el('div', 'slabel', label), card]
  }
  function paintFiles() {
    const side = view
    if (!side || side.tab !== 'files') return
    findInput.placeholder = side.labels.searchHint
    findInput.setAttribute('aria-label', side.labels.searchHint)
    if (!side.filters.some((one) => one.id === filter)) filter = 'all'
    const sig = JSON.stringify(side.filters)
    if (sig !== drawnFilters) {
      drawnFilters = sig
      filters.replaceChildren(...side.filters.map((one) => {
        const chip = button('schip', one.label, `filter:${one.id}`)
        chip.dataset.id = one.id
        chip.addEventListener('click', () => { filter = one.id; paintFiles() })
        return chip
      }))
    }
    for (const chip of filters.children) {
      const on = chip.dataset.id === filter
      chip.classList.toggle('on', on)
      chip.setAttribute('aria-pressed', String(on))
    }
    // 一份资料都没有：搜索框和筛选不露，什么都不写（12-16 用户：去掉「还没有资料」）；有资料、只是这一类没有或没搜到：说没找到（12-11 r10）
    const none = side.files.length === 0
    findBox.hidden = none
    filters.hidden = none
    const rows = side.files.filter((one) => (filter === 'all' || one.kind === filter) && (!query || one.name.toLowerCase().includes(query)))
    if (!rows.length) {
      results.replaceChildren(...(none ? [] : [el('div', 'sempty', side.labels.noMatch)]))
      return
    }
    const today = rows.filter((one) => one.today)
    const earlier = rows.filter((one) => !one.today)
    const out = []
    if (today.length) out.push(...groupEl('today', side.labels.today, today, side.labels))
    if (earlier.length) out.push(...groupEl('earlier', side.labels.earlier, earlier, side.labels))
    results.replaceChildren(...out)
  }

  // 视图没变就不重画（点下去的那一下按钮别被换掉）；点 ×、取消问句时强制重画
  function draw(force = false) {
    const side = view
    if (!side) return
    const sig = JSON.stringify([side, top?.bot, top?.browser])
    if (!force && sig === drawn) return
    drawn = sig
    root.classList.toggle('previewing', Boolean(side.preview))
    if (side.preview) { closeForm(); body.replaceChildren(); return }
    const focus = focusedKey()
    nameIcon(gear, side.labels.settings)
    nameIcon(close, side.labels.close)
    gear.setAttribute('aria-expanded', String(!form.hidden))
    cancel.textContent = top?.menu?.cancel || ''
    save.textContent = top?.menu?.save || ''
    nameInput.placeholder = top?.menu?.namePlaceholder || ''
    hero.replaceChildren(avatarEl(top?.bot?.color, 'rava big'), el('div', 'sname', top?.bot?.name || ''))
    tabs.replaceChildren(...side.tabs.map((tab) => {
      const btn = button(tab.on ? 'stab on' : 'stab', tab.label, `tab:${tab.id}`)
      btn.setAttribute('aria-pressed', String(tab.on))
      btn.addEventListener('click', () => { if (!tab.on) act({ type: 'side', tab: tab.id }) })
      return btn
    }))
    // 资料页：搜索框、筛选、结果三块常驻，已经摆着就不再挪（挪一下输入框就丢焦点、组字被打断）
    if (side.tab === 'files') {
      paintFolders(side)
      paintFiles()
      if (pane.firstChild !== folderBox) pane.replaceChildren(folderBox, findBox, filters, results)
    } else {
      pane.replaceChildren(...activityEl(side))
    }
    if (body.firstChild !== hero) body.replaceChildren(hero, tabs, pane)
    if (!form.hidden) paintDrop()
    refocus(focus)
  }

  return {
    // side：视图里的 side（没开是 null）；nextTop：视图里的 top（伙伴、能挑的颜色、浏览器起没起）
    setView(side, nextTop) {
      const bot = top?.bot?.id || ''
      view = side || null
      top = nextTop || null
      root.hidden = !view
      document.body.classList.toggle('with-side', Boolean(view))
      document.body.classList.toggle('with-preview', Boolean(view?.preview))
      // 换了伙伴：上一个的问句、改名字的框都收掉
      if (bot !== (top?.bot?.id || '')) { asking = ''; revoking = ''; closeForm() }
      if (!view) { drawn = ''; closeForm(); return }
      draw()
    },
    isOpen: () => Boolean(view),
    // Esc（12-09 u4 P2-4）：问句开着先收问句，改名字的框开着先收框；都没开就关侧栏（在预览先回到侧栏），不收整个窗。
    // 返回 true 表示这一下 Esc 已经用掉了
    onEscape() {
      if (!form.hidden) {
        if (dropping) { dropping = false; paintDrop(); refocus('drop'); return true }
        closeForm()
        gear.focus()
        return true
      }
      if (asking) { const id = asking; asking = ''; draw(true); refocus(`del:${id}`); return true }
      if (revoking) { const id = revoking; revoking = ''; draw(true); refocus(`revoke:${id}`); return true }
      if (!view) return false
      act(view.preview ? { type: 'side', preview: '' } : { type: 'side', open: false })
      return true
    },
    outside(target) {
      if (!form.hidden && !form.contains(target) && !gear.contains(target)) closeForm()
    },
  }
}
