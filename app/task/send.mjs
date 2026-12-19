// 页面发出去的一句话：主进程收下了才把输入框清掉。
// 收下没有：对话里多了一句「我说的」（新开一轮的是 user，插话的是 steer），那就是收下了。
// 没收下就留着输入框里的字：发不出去就别清，用户看得见、还能再发（清了就等于把用户的话丢了）。
// 页面代码：不引 node:、不引 electron。

// 同一句刚交出去、还没被收下：别再交一遍（回车按两下、发送钮点两下）
const AGAIN_MS = 800

export function createSender({ input, drafts, act, view }) {
  let sending = null // { text, count, at } 刚交出去、还没被收下的那句

  // 对话里「我说的」那些句（新开一轮的是 user，插话的是 steer）
  const said = () => ((view()?.blocks) || []).filter((one) => one.kind === 'user' || one.kind === 'steer')

  return {
    // 交出去：动作按页面看到的来（干活中插话，闲着开新一轮）。没交出去返回 false
    send(text, action) {
      const body = typeof text === 'string' ? text.trim() : ''
      if (!body) return false
      if (sending && sending.text === body && Date.now() - sending.at < AGAIN_MS) return false
      sending = { text: body, count: said().length, at: Date.now() }
      act({ type: action, text })
      return true
    },
    // 收到新视图：这句话被收下了就清输入框；没收下就留着（等下一句，或者用户自己改）
    confirm() {
      if (!sending) return false
      const now = said()
      if (now.length <= sending.count || now[now.length - 1].text !== sending.text) return false
      const body = sending.text
      sending = null
      // 输入框里还是刚交出去的那句：清掉；后面又添了字：只去掉交出去的那句，用户新写的留下
      const typed = input.value.trimStart()
      if (typed.trim() === body) { input.value = ''; drafts.save() }
      else if (typed.startsWith(body)) { input.value = typed.slice(body.length); drafts.save() }
      return true
    },
    // 还欠着一句没收下的（页面上别把它当成用户新打的字）
    pending: () => (sending ? sending.text : ''),
  }
}
