// 对话流里那张提问卡（0.5，模型叫 ask_user 摆的；视图在 ./ask-card.mjs 的 askBlock）：
// 上面一行问题，下面一排选项按钮（能换行），最下面一行小字「也可以直接在下面打字回答」。
// 点一个选项就等于用户发了这句话：走 send 那条路（跟在输入框里打字发出去一样），pick 带上是第几个。
// 答过了：点的那个加深，别的灰着、不能再点。键盘：Tab 到选项，回车 / 空格选（原生按钮）；读屏先念问题（这一组以它为名）。
// 页面模块：不引 node: 和 electron。

function node(tag, cls, text) {
  const one = document.createElement(tag)
  if (cls) one.className = cls
  if (text != null) one.textContent = text
  return one
}

// 问题那一行的编号：这一组卡以它为名（对话流每次整个重画，编号只要页面上不重）
let seq = 0

export function askCardEl(block, act) {
  const ask = block.ask || {}
  const el = node('div', ask.answered ? 'askcard done' : 'askcard')
  el.setAttribute('role', 'group')
  const question = node('div', 'aq', ask.question || '')
  question.id = `askq-${(seq += 1)}`
  el.setAttribute('aria-labelledby', question.id)
  const btns = node('div', 'btns')
  for (const [index, one] of (ask.options || []).entries()) {
    const btn = node('button', one.picked ? 'picked' : '', one.text)
    btn.type = 'button'
    btn.disabled = ask.live !== true
    if (one.picked) btn.setAttribute('aria-pressed', 'true')
    if (one.label && one.label !== one.text) btn.setAttribute('aria-label', one.label)
    btn.addEventListener('click', () => { if (ask.live === true) act({ type: 'send', text: one.text, pick: index }) })
    btns.append(btn)
  }
  el.append(question, btns)
  if (ask.hint) el.append(node('div', 'ahint', ask.hint))
  return el
}
