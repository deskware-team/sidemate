// 「找文件的范围」小窗（0.5.1）：能力页「找电脑里的文件」那一行点「改范围」打开。
// 一句说明（只在这几个文件夹里找、查 Windows 自己的索引、找到的文件名会发给模型），下面一行一个文件夹（名字 + 全路径 + 移除），
// 再下面「加一个文件夹」（弹系统的选文件夹框）和「完成」。存都在主进程（app/files/scopes.mjs），这里只摆、只调 IPC。
// 样子跟别的设置弹窗一样（overlay / dialog / actions），Esc 关。

import { makeEscStack } from './overlay.js'
import { el } from './abilities-view.js'
import { t } from '../copy/copy.mjs'

// api：{ list, add, remove, reset }，都回 { scopes: [{ path, name }], why? }。关掉时 resolve
export function openFindScopeDialog(api) {
  return new Promise((resolve) => {
    const list = el('ul', { class: 'card scope-list' })
    const note = el('p', { class: 'scope-why', hidden: true })
    const paint = (back) => {
      const scopes = Array.isArray(back?.scopes) ? back.scopes : []
      list.replaceChildren(...(scopes.length ? scopes.map((one) => el('li', {},
        el('div', { class: 'text' }, el('p', { class: 'name', text: one.name }), el('p', { class: 'note', text: one.path, title: one.path })),
        el('div', { class: 'side' }, el('button', { type: 'button', class: 'btn', text: t('findScope.remove'), 'aria-label': `${t('findScope.remove')} ${one.name}`, onclick: () => api.remove(one.path).then(paint) })),
      )) : [el('li', { class: 'empty', text: t('findScope.empty') })]))
      note.textContent = back?.why || ''
      note.hidden = !back?.why
    }
    const overlay = el('div', { class: 'overlay' })
    const stack = makeEscStack(document)
    let release = () => {}
    const done = () => { overlay.remove(); release(); resolve() }
    release = stack.push({ close: done })
    const add = el('button', { type: 'button', class: 'btn', text: t('findScope.add'), onclick: () => api.add().then(paint) })
    const reset = el('button', { type: 'button', class: 'btn', text: t('findScope.reset'), onclick: () => api.reset().then(paint) })
    const close = el('button', { type: 'button', class: 'btn', text: t('findScope.done'), onclick: done })
    const dialog = el('div', { class: 'dialog scope-dialog', role: 'dialog', 'aria-label': t('findScope.title') },
      el('h2', { class: 'dialog-title', text: t('findScope.title') }),
      el('p', { class: 'scope-hint', text: t('findScope.hint') }),
      list, note,
      el('div', { class: 'actions' }, add, reset, close),
    )
    overlay.append(dialog)
    document.body.append(overlay)
    api.list().then(paint)
    close.focus()
  })
}
