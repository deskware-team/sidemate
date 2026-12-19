// 桌伴自己画的问话框的页面：照主进程给的样子（./spec.mjs）摆一句话和几个按钮，量好高度再让主进程显示。
// 点按钮回它在原来 buttons 里是第几个；右上角关闭、按 Esc 都算点了「不」的那个。
import { paint } from '../copy/copy.mjs'

paint(document)

const spec = await window.confirmBox.spec()
const cancel = () => window.confirmBox.answer(spec?.cancel ?? 0)

if (spec) {
  document.title = spec.title || spec.message
  document.getElementById('message').textContent = spec.message
  const detail = document.getElementById('detail')
  if (spec.detail) { detail.textContent = spec.detail; detail.hidden = false }
  const actions = document.getElementById('actions')
  let focus = null
  for (const one of spec.buttons) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = one.kind
    btn.textContent = one.label
    btn.addEventListener('click', () => window.confirmBox.answer(one.index))
    actions.append(btn)
    if (one.focus) focus = btn
  }
  // 默认落在「不」的那个上（退出这种）：回车不会一下就退掉
  ;(focus || actions.firstElementChild)?.focus()
}

document.getElementById('win-close').addEventListener('click', cancel)
addEventListener('keydown', (event) => { if (event.key === 'Escape') cancel() })

// 量好多高再显示：字号、折行都算进去
requestAnimationFrame(() => window.confirmBox.size(document.querySelector('main').scrollHeight))
