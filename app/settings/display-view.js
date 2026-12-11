// 「显示」页里那两组档位按钮（字号、小岛大小）：做法照 about-view.js——
// 页面那段在 page.html，这里把按钮摆上去、点了报给壳。选中的深底白字，其余白底灰边；
// 按钮点击区至少 44×28，键盘 Tab 能到，左右方向键在组里切。

import { t } from '../copy/copy.mjs'

export const FONT_CHOICES = [
  { value: 0.9, label: t('display.small') },
  { value: 1, label: t('display.standard') },
  { value: 1.15, label: t('display.large') },
  { value: 1.3, label: t('display.xlarge') },
]

export const ISLAND_CHOICES = [
  { value: 0.85, label: t('display.small') },
  { value: 1, label: t('display.standard') },
  { value: 1.25, label: t('display.large') },
]

// 一组按钮：摆上去、标好选中的那颗；左右（上下）方向键往前后档切
function renderGroup(host, kind, choices, current, onPick) {
  const buttons = choices.map((one) => {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'seg-btn'
    button.textContent = one.label
    button.setAttribute('role', 'radio')
    const on = one.value === current
    button.setAttribute('aria-checked', String(on))
    button.classList.toggle('on', on)
    button.addEventListener('click', () => onPick(kind, one.value))
    return button
  })
  host.replaceChildren(...buttons)
  // 键盘刚切过：重画完把焦点挪到选中的那颗上，方向键才接得上
  if (host.__segKeyboard) {
    const on = buttons.find((one) => one.classList.contains('on'))
    if (on && typeof on.focus === 'function') on.focus()
  }
  // 重画时把上一回挂的键盘监听换掉，别描一次多一个
  if (host.__segKeys) host.removeEventListener('keydown', host.__segKeys)
  const onKey = (event) => {
    const dir = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1
      : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1
        : 0
    if (!dir) return
    host.__segKeyboard = true
    const at = buttons.findIndex((one) => one.classList.contains('on'))
    const next = buttons[Math.min(buttons.length - 1, Math.max(0, at + dir))]
    if (!next) return
    next.click()
    if (typeof next.focus === 'function') next.focus()
    event.preventDefault()
  }
  host.__segKeys = onKey
  host.addEventListener('keydown', onKey)
}

// view 是壳给的那份 { fontScale, islandScale }；onPick(kind, value) 点了哪组哪档
export function renderDisplay(view, onPick) {
  const safe = view || {}
  renderGroup(document.querySelector('#font-seg'), 'font', FONT_CHOICES, safe.fontScale, onPick)
  renderGroup(document.querySelector('#island-seg'), 'island', ISLAND_CHOICES, safe.islandScale, onPick)
}

// 快捷键那一行（0.5.1 app/main/hotkey.mjs）：钮上写现在的组合键，点了进录制（钮上写「按下新的组合键…」），
// 按下去的那一下原样交给主进程换算、注册；Esc 取消。被占了、按得不像样，标题下那句换成红字。
// state：主进程给的 { on, text, taken, bad, defaultText }；api：{ set(input) }，input 是按下去那一下 / '' 关掉 / null 用回默认
export function renderHotkey(state, api) {
  const btn = document.querySelector('#hotkey-btn')
  const off = document.querySelector('#hotkey-off')
  const note = document.querySelector('#hotkey-note')
  if (!btn || !off || !note) return
  const paint = (s) => {
    if (!s) { document.querySelector('#hotkey-row').hidden = true; return }
    btn.classList.remove('recording')
    btn.textContent = s.on ? s.text : t('display.hotkeyNone')
    off.textContent = s.on ? t('display.hotkeyOff') : t('display.hotkeyDefault', { text: s.defaultText })
    const warn = s.bad ? t('display.hotkeyBad') : s.taken ? t('display.hotkeyTaken') : ''
    note.textContent = warn || t('display.hotkeyHint')
    note.classList.toggle('warn', Boolean(warn))
    btn.onclick = () => {
      btn.classList.add('recording')
      btn.textContent = t('display.hotkeyRecord')
      const onKey = (event) => {
        event.preventDefault()
        event.stopPropagation()
        if (['Control', 'Alt', 'Shift', 'Meta'].includes(event.key)) return
        window.removeEventListener('keydown', onKey, true)
        if (event.key === 'Escape' && !event.ctrlKey && !event.altKey) { paint(s); return }
        const { key, code, ctrlKey, altKey, shiftKey, metaKey } = event
        void api.set({ key, code, ctrlKey, altKey, shiftKey, metaKey }).then(paint)
      }
      window.addEventListener('keydown', onKey, true)
    }
    off.onclick = () => { void api.set(s.on ? '' : null).then(paint) }
  }
  paint(state)
}
