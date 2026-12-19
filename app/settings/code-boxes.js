// 输体验码的四个格子：码是 16 位、四个一组，用户一格一格输，不用管横线、空格。
// 首次运行和设置窗「用户」页共用这一份（页面脚本，不引 node:）。
// - 输进来的一律大写，空格、横线和别的符号丢掉；一格满 4 位自己跳到下一格
// - 粘贴一整串（带不带空格、横线都行）从第一格起铺满四格
// - 在空格子里按退格回到上一格，左右键在格子之间挪
// - value() 只有四格都满了才回那 16 位，不满回空串（「用这个码」按钮跟着它亮不亮）
import { t } from '../copy/copy.mjs'
import { codeRemaining } from '../byok/code-hint.mjs'

const GROUPS = 4
const SIZE = 4
const clean = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '')

// 一串字像不像体验码：去掉空格横线正好 16 位字母数字（DeepSeek 密钥是 sk- 开头的一长串，不会撞上）。
// 首次运行里把纸上抄的体验码贴进了密钥框时用它认出来（12-10 李老师 P0）
export function looksLikeCode(text) {
  const raw = String(text || '').trim()
  return !/^sk-/i.test(raw) && clean(raw).length === GROUPS * SIZE && /^[A-Za-z0-9\s-]+$/.test(raw)
}

export function createCodeBoxes({ onEnter } = {}) {
  const el = document.createElement('div')
  el.className = 'code-boxes'
  el.setAttribute('role', 'group')
  el.setAttribute('aria-label', t('firstRun.codeTitle'))
  const boxes = Array.from({ length: GROUPS }, (_, i) => {
    const box = document.createElement('input')
    box.type = 'text'
    box.className = 'code-box'
    box.autocomplete = 'off'
    box.spellcheck = false
    box.setAttribute('autocapitalize', 'characters')
    box.setAttribute('aria-label', t('firstRun.codeGroup', { n: i + 1 }))
    el.append(box)
    return box
  })
  // 「还差几位」：四格里输了字、还没输满时写在下面（输满了就没了）。
  // 用户一眼看见自己少输了几位，不用按了按钮才发现按钮是灰的。
  const hint = document.createElement('p')
  hint.className = 'code-remain'
  const refreshHint = () => { hint.textContent = codeRemaining(boxes.map((b) => b.value).join('')) }
  const changed = () => { refreshHint(); el.dispatchEvent(new Event('input', { bubbles: true })) }

  // 从第 i 格起把一串字铺下去（多出来的往后格子挪，最后一格满了就不要了）
  function fill(i, text) {
    let rest = clean(text)
    for (let k = i; k < GROUPS && (k === i || rest); k++) {
      boxes[k].value = rest.slice(0, SIZE)
      rest = rest.slice(SIZE)
    }
  }

  boxes.forEach((box, i) => {
    box.addEventListener('input', () => {
      const text = clean(box.value)
      if (text.length > SIZE) fill(i, text)
      else box.value = text
      // 这一格满了：跳到下一个还没满的格子
      if (box.value.length === SIZE) {
        const next = boxes.slice(i + 1).find((b) => b.value.length < SIZE)
        if (next) next.focus()
      }
      changed()
    })
    box.addEventListener('paste', (e) => {
      const text = e.clipboardData?.getData('text') || ''
      if (clean(text).length <= SIZE - box.value.length) return
      e.preventDefault()
      // 一整串（16 位）从第一格起铺；不够一整串的从这一格起
      fill(clean(text).length >= GROUPS * SIZE ? 0 : i, text)
      const empty = boxes.find((b) => b.value.length < SIZE)
      ;(empty || boxes[GROUPS - 1]).focus()
      changed()
    })
    box.addEventListener('keydown', (e) => {
      if (e.key === 'Backspace' && box.value === '' && i > 0) {
        e.preventDefault()
        const prev = boxes[i - 1]
        prev.value = prev.value.slice(0, -1)
        prev.focus()
        changed()
      } else if (e.key === 'ArrowLeft' && box.selectionStart === 0 && i > 0) {
        e.preventDefault()
        boxes[i - 1].focus()
        boxes[i - 1].setSelectionRange(SIZE, SIZE)
      } else if (e.key === 'ArrowRight' && box.selectionStart === box.value.length && i < GROUPS - 1) {
        e.preventDefault()
        boxes[i + 1].focus()
        boxes[i + 1].setSelectionRange(0, 0)
      } else if (e.key === 'Enter') {
        onEnter?.()
      }
    })
  })

  const api = {
    el,
    hint,
    value: () => { const all = boxes.map((b) => b.value).join(''); return all.length === GROUPS * SIZE ? all : '' },
    clear: () => { for (const b of boxes) b.value = ''; changed() },
    // 把一整串码铺进四格（别处认出来的码替用户填上）
    set: (text) => { fill(0, text); changed() },
    focus: () => (boxes.find((b) => b.value.length < SIZE) || boxes[0]).focus(),
  }
  // 给 bindSubmit 这种只认「有 value、能听 input」的用
  api.asInput = () => ({ get value() { return api.value() }, addEventListener: (type, fn) => el.addEventListener(type, fn) })
  return api
}
