// 对话流里两样不是消息的东西：空对话里那几句例子、按天分隔的那条线。只画，不管数据（数据在 ./view.mjs）。

const node = (tag, cls, text) => {
  const one = document.createElement(tag)
  if (cls) one.className = cls
  if (text !== undefined) one.textContent = text
  return one
}

// 对话还空着：「试试这样说」几个例子，点了交给 pick（填进输入框，不替用户发）。
// 0.5 伙伴的空对话（12-08 定稿）：正中一个大的、会眨眼的小脑袋（avatar 是 ./rail-view.js 的 avatarEl），下面它的名字，
// 再下面几个例子；自己建的伙伴没有例子就只有头像和名字
export function starterEl(starter, pick, avatar) {
  const box = node('div', starter.name ? 'starter bot' : 'starter')
  if (starter.name) {
    const intro = node('div', 'sintro')
    intro.append(avatar(starter.color, 'rava big'), node('div', 'sname', starter.name))
    box.append(intro)
  }
  if (starter.title) box.append(node('div', 'stitle', starter.title))
  for (const text of starter.items) {
    const btn = node('button', 'sitem', text)
    btn.type = 'button'
    btn.addEventListener('click', () => pick(text))
    box.append(btn)
  }
  return box
}

// 每天第一句上面一条细线，中间写哪天（全是今天的不画，./view.mjs 的 markDays）
export function dayEl(label) {
  const day = node('div', 'daysep')
  day.append(node('span', '', label))
  return day
}
