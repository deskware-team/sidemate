// 任务窗的帘子动画（'in' 垂下来、'out' 往上收）往页面发：纯逻辑，不引 electron，node --test 直接测。
// contents() 给现在那个 webContents（窗没了给 null），测试给假的。
//
// 页面在调 task:ready 之前就挂好了收 task:anim 的口子（app/task/task.js 末尾），所以页面说过 ready 以后
// 不管还在不在 loading 都直接发；没说过 ready 时只记最后一个，等 ready 或 did-finish-load 再补发。
// 以前只靠 ready-to-show 补发一次：可那时窗多半已经被 task:ready 叫出来了，Electron 对露着的窗不发 ready-to-show，
// 早发过的也不会再发，in 就丢了——系统窗露着，页面 #panel 停在收起（透明），要再点两下小岛（鬼窗）。
// 页面重载（崩溃重开、窗重建，也包括 Ctrl+R / 调试器 Page.reload 这种普通重载，壳里挂在 did-navigate 上）时 reset：
// 新页面又是收起的，要等它再说 ready（：以前普通重载不 reset，shown() 还是旧页面的 true，task:ready 不补 in，
// 窗露着、#panel 一直收起透明）。
export function createAnimSender(contents) {
  let pending = ''
  let ready = false
  let last = '' // 这一份页面收到的最后一个；新页面是空的

  function flush() {
    const wc = contents()
    if (!pending || !wc) return false
    if (!ready && wc.isLoading()) return false
    // 新页面本来就是收起的：没垂下来过，「收」不用发（发了它会先撑开再收，闪一下）
    if (pending === 'out' && !last) { pending = ''; return false }
    wc.send('task:anim', pending)
    last = pending
    pending = ''
    return true
  }

  return {
    // 要发一个：发得出去就发，发不出去记着（只记最后一个）
    send(kind) { pending = kind; return flush() },
    // 页面说了 ready：从这起直接发，攒着的这会儿补发
    ready() { ready = true; return flush() },
    // 页面加载完了（did-finish-load）：ready 之前攒着的补发
    loaded: () => flush(),
    // 页面要重载：新页面从收起开始，攒着的不要了
    reset() { ready = false; pending = ''; last = '' },
    isReady: () => ready,
    // 这一份页面现在是不是垂下来的（收到的最后一个是 in）
    shown: () => last === 'in',
  }
}
