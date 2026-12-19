// 权限卡：模型要越过任务文件夹做点什么，来问一声。
// 白底细线圆角：标题 + 一句人话（删除 / 修改 / 执行什么、写哪个文件）+ 模型给的理由（有才有）
// + 执行命令的整段命令（收在能展开的一块里，摘要写共几行）+ 按钮（本次允许 / 始终允许 / 拒绝）。
// 「始终允许」只有能长期放行的卡上才有（one.keep，写文件的工具）：执行命令的升权照 dsh 每条问一次，没有这个钮；
// 钮上悬停看管的是哪个文件夹（12-15 起钮下面不再写一行小字）。
// 点过以后卡不收（12-15，照 Grok Bot 卡都留在聊天里）：钮灰着，点的那个加深；没点就收场的写「没有回答，已跳过」。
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
  // 路径写全了：鼠标停上去还是能看原文
  if (one.full) text.title = one.full
  el.append(text)
  // 一次动好几份：每一份路径各占一行（路径太长折行，不省略中间）
  for (const path of one.paths || []) {
    const line = document.createElement('div')
    line.className = 'ptext'
    line.textContent = path
    el.append(line)
  }
  // 超过十份：末尾写还剩几份
  if (one.rest) {
    const rest = document.createElement('div')
    rest.className = 'ptext'
    rest.textContent = one.rest
    el.append(rest)
  }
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
  // 点过了（one.answer）：钮都留着、灰着点不了，点的那个加深（跟提问卡答过的样子一样）；没点就收场的下面一行「没有回答，已跳过」
  const answered = Boolean(one.answer)
  if (answered) el.classList.add('done')
  const btns = document.createElement('div')
  btns.className = 'pbtns'
  const add = (label, decision, kind, title = '') => {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = kind
    btn.textContent = label
    if (title) btn.title = title
    if (answered) {
      btn.disabled = true
      if (one.answer === decision) {
        btn.classList.add('picked')
        if (one.picked) btn.setAttribute('aria-label', one.picked)
      }
    } else {
      btn.addEventListener('click', () => act({ type: 'permission', id: one.id, decision }))
    }
    btns.append(btn)
  }
  add(labels.permOnce, 'once', 'once')
  // 「始终允许」：钮下面不再写一行小字（12-15 审），悬停看管的是哪个文件夹
  if (one.keep) add(labels.permKeep, 'always', 'always', one.keep.hint || one.keep.full || '')
  add(labels.permReject, 'reject', 'no')
  el.append(btns)
  // 点过的写「已选：始终允许」，没点就收场的写「没有回答，已跳过」（12-16 用户：光靠钮的深浅看不出选了哪个）
  const note = one.chosen || one.skipped
  if (note) {
    const line = document.createElement('div')
    line.className = 'pnote'
    line.textContent = note
    el.append(line)
  }
  return el
}
