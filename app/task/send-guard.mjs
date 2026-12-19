// 双击「发送」会点到刚露出来的「停止」上，把刚发出去的活停掉。
// 停止钮刚露出来那半秒里点了不算数：露出来不到 delay 毫秒就不让停（用户没打算停，是手快）。
//
// 纯逻辑，不碰 DOM：页面把「停止钮露出来 / 藏起来」报进来，这儿算出这一下能不能停。

// 停止钮刚露出来多久之内点了不算数
export const STOP_DELAY_MS = 500

// 停止钮的计时：露出来才计时，藏起来就清掉
export function createStopGuard({ now = () => performance.now(), delay = STOP_DELAY_MS } = {}) {
  let at = null

  return {
    // 停止钮露出来了：第一次露出来记下时刻（一直露着反复调不重置）
    shown() {
      if (at === null) at = now()
    },
    // 停止钮藏起来了：清掉，下次露出来重新计时
    hidden() {
      at = null
    },
    // 这一下能不能停：藏着不能停；刚露出来不到 delay 毫秒也不能停
    canStop() {
      if (at === null) return false
      return now() - at >= delay
    },
  }
}

// 零宽字符：看着像没有字，trim 也不掉，但发出去是空的
const ZERO_WIDTH = /[\u200b\u200c\u200d\u2060\ufeff]/g

// 输入框里算不算有字：去掉空白和零宽字符后还剩东西才算有字
export function isBlank(text) {
  if (typeof text !== 'string') return true
  return text.replace(ZERO_WIDTH, '').trim() === ''
}
