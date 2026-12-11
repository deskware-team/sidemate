// 权限卡：模型要越过任务文件夹做点什么，来问一声。
// 白底细线圆角：标题 + 一句人话（删除 / 改动 / 运行什么、写哪个文件）+ 模型给的理由（有才有）
// + 跑命令的整段命令（收在能展开的一块里，摘要写共几行）+ 按钮（允许一次 / 以后这类都允许 / 拒绝）。
// 「以后这类都允许」只有能长期放行的卡上才有（one.keep），最下面一行 12px 小字说清管多大、在哪收回，悬停看全路径。
// 单独一个文件：这张卡的画法跟 task.js 的对话流分开放。

const openCommands = new Set() // 展开着的命令块（卡的编号）：对话流整个重画时别给收回去

export function permissionEl(block, labels, act) {
  const one = block.permission || {}
  const el = document.createElement('article')
  el.className = 'perm'
  el.dataset.id = one.id || ''
  const title = document.createElement('div')
  title.className = 'ptitle'
  title.textContent = labels.permTitle
  el.append(title)
  const text = document.createElement('div')
  text.className = 'ptext'
  text.textContent = one.text || ''
  el.append(text)
  // 模型自己给的理由：有才显示，当纯文本（模型给的话不当 HTML）
  if (one.reason) {
    const reason = document.createElement('div')
    reason.className = 'ptext'
    reason.textContent = one.reason
    el.append(reason)
  }
  // 整段命令：默认收着，点摘要展开；展开后的那块限高、自己滚（样式在 task.css 的 .perm pre）
  if (one.command) {
    const details = document.createElement('details')
    details.className = 'pcmd'
    details.open = openCommands.has(one.id)
    details.addEventListener('toggle', () => {
      if (details.open) openCommands.add(one.id)
      else openCommands.delete(one.id)
    })
    const summary = document.createElement('summary')
    summary.textContent = one.more
    const pre = document.createElement('pre')
    pre.textContent = one.command
    details.append(summary, pre)
    el.append(details)
  }
  const btns = document.createElement('div')
  btns.className = 'pbtns'
  const add = (label, decision, kind) => {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = kind
    btn.textContent = label
    btn.addEventListener('click', () => act({ type: 'permission', id: one.id, decision }))
    btns.append(btn)
  }
  add(labels.permOnce, 'once', 'once')
  if (one.keep) add(labels.permKeep, 'always', 'always')
  add(labels.permReject, 'reject', 'no')
  el.append(btns)
  if (one.keep) {
    const note = document.createElement('div')
    note.className = 'pnote'
    note.textContent = one.keep.note
    note.title = one.keep.full
    el.append(note)
  }
  return el
}
