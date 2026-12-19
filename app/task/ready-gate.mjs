// 开任务窗时等页面说一声准备好了：最多等 READY_WAIT_MS。
// 页面迟迟不说（还在加载、加载卡住、页面脚本出错），到点也当它好了：
// 任务窗照旧露脸，别让用户点小岛这一下白等（页面好了以后自己会补一声）。
// 纯逻辑，不碰 electron，node --test 直接测。

export const READY_WAIT_MS = 1500

// 默认计时器包一层（不依赖 this：挪到页面里用也不会抛 Illegal invocation，见 ./panel-anim.mjs）
export function createReadyGate({ wait = READY_WAIT_MS, timers = { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (id) => clearTimeout(id) }, onTimeout = () => {} } = {}) {
  let timer = null
  const clear = () => {
    if (timer !== null) timers.clearTimeout(timer)
    timer = null
  }
  return {
    // 页面还没说 ready：记着，到点叫一声 onTimeout（当它好了）
    arm() {
      clear()
      timer = timers.setTimeout(() => { timer = null; onTimeout() }, wait)
    },
    // 页面说了 ready：不等了
    clear,
    // 还等着没有
    armed: () => timer !== null,
  }
}
