// bot 这一轮做完给的（0.5 起，视图里的 asks，主进程那头是 ./bot-asks.mjs）：
//   对话最后一张「要登录」卡：「我来登录」（右边浏览器你来操作）、「不用了」。
// （输入框上面那排「下一步」小胶囊 12-08 去掉了）
// 页面模块：不引 node: 和 electron。

function el(tag, cls, text) {
  const one = document.createElement(tag)
  if (cls) one.className = cls
  if (text != null) one.textContent = text
  return one
}

// act：发动作给主进程
export function createAsks({ act }) {
  return {
    // 「要登录」卡：放进对话流最后（对话流每次重画都来要一张新的）
    loginCard(asks) {
      const login = asks?.login
      if (!login) return null
      const card = el('div', 'logincard')
      const line = el('div', 'lline')
      const icon = el('img')
      icon.src = 'icons/login.svg'
      icon.width = 14
      icon.height = 14
      icon.alt = ''
      line.append(icon, el('span', '', login.text))
      card.append(line)
      // 点过「我来登录」也留着两个按钮：中途收了面板，再点一次接着登
      const btns = el('div', 'lbtns')
      const go = el('button', 'lgo', login.go)
      go.type = 'button'
      go.addEventListener('click', () => act({ type: 'login-go' }))
      const skip = el('button', 'lskip', login.skip)
      skip.type = 'button'
      skip.addEventListener('click', () => act({ type: 'login-skip' }))
      btns.append(go, skip)
      card.append(btns)
      return card
    },
  }
}
