// 小岛红点该不该亮的判断（纯逻辑，不碰盘也不碰 electron）。
// 0.5 起「有没看的新闻」由主进程算（新闻 bot 的例行有东西送进对话、还没切过去看），
// 传进来的是 pending；这边只管「正在干活的先等，活干完再亮」。
export function newsDotOf({ pending, busy }) {
  return { dot: pending === true && busy !== true, hold: pending === true && busy === true }
}

// 新闻伙伴有没看的，要不要交给小岛（pending）：任务窗开着时不交（左边头像栏上它自己冒「有新消息」）；
// 开着的时候来的，收起来以后也不在小岛上补；收着时来的、还没切过去看的，收起来照旧交（切过去才算看过）（12-10）。
// 返回 (unread, open) => pending：unread 新闻伙伴后台做完了还没看，open 任务窗开着、看得见
export function createNewsGate() {
  let was = false
  let inWindow = false // 这一批没看的是不是开着窗时来的
  return (unread, open) => {
    if (unread && !was) inWindow = open === true
    was = unread === true
    return was && open !== true && !inWindow
  }
}
