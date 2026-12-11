// 小岛的颜色（0.5 起）：你最后跟哪个 bot 说话就是哪个的颜色；桌伴照旧墨色（0.5 定稿）。
// 形状、眼睛、动作都照 0.4，只换颜色。任务窗换了 bot、改了它的颜色、刚起来时，主进程送一条 { type: 'bot', color }。
// send(payload)：告诉小岛页面换颜色（pet:color）。空串 = 回到默认墨色（pet.html 里的 --ink）

export function createInk(send = () => {}) {
  let ink = ''
  return {
    // 是换颜色那条就收下、返回 true；别的事件不管
    take(event) {
      if (event?.type !== 'bot') return false
      const next = /^#[0-9a-fA-F]{6}$/.test(String(event.color ?? '')) ? event.color : ''
      if (next !== ink) {
        ink = next
        send({ ink })
      }
      return true
    },
    // 小岛页面刚起来要现在的颜色
    current: () => ink,
  }
}
