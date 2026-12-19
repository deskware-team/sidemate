// 输入框里打了还没发的字（草稿）：一个伙伴一份。切走时记在它名下、切回来放回去；
// 打字时随手存进页面的 localStorage，桌伴重启以后还在（原来几个伙伴共用一个输入框，
// 在 A 打的字切到 B 还在、回车就发给了 B；重启以后草稿也没了，12-09 测试）。
// 0.4 那种任务（没有伙伴）不存。页面代码：不引 node:、不引 electron。

const PREFIX = 'sidemate.draft.'

export function createDrafts({ input, store = globalThis.localStorage } = {}) {
  let who = '' // 输入框里现在这些字是哪个伙伴的

  const read = (id) => {
    try { return store?.getItem(PREFIX + id) || '' } catch { return '' }
  }
  const write = (id, text) => {
    try {
      if (text) store?.setItem(PREFIX + id, text)
      else store?.removeItem(PREFIX + id)
    } catch { /* 存不上就算了，不挡打字 */ }
  }

  return {
    // 视图里看着的是哪个伙伴：换了人就把输入框里的字记到上一个名下，换上这一个的。换了返回 true
    show(id) {
      const next = typeof id === 'string' ? id : ''
      if (next === who) return false
      const mine = input.value
      const mineKept = who === '' // 这些字还没记在谁名下（刚打进去的）
      if (who) write(who, mine)
      who = next
      const theirs = next ? read(next) : ''
      // 刚打进去、还没记在谁名下的字：别用草稿盖掉（盖了用户的话就丢了），记到新伙伴名下
      input.value = mineKept && mine ? mine : theirs
      if (mineKept && mine && next) write(next, mine)
      return true
    },
    // 打了字、发出去了、改回文字以后：记下现在这一份
    save() {
      if (who) write(who, input.value)
    },
  }
}
