// 新手引导（小岛带路）：四步说什么、怎么往下走、卡摆在哪。纯逻辑，窗口在 ./shell.mjs。
// 0.5 起不再自己弹（首次运行第三屏「快速使用」教过了），只在设置 · 关于点「再看一遍新手引导」时放。

export const STEPS = ['here', 'click', 'drop', 'tray']

// 卡窗口宽度：卡 256 + 两边各 8 留给阴影
export const CARD_WIDTH = 272
const GAP = 4 // 卡离小岛 / 托盘多远
const EDGE = 8 // 离屏幕边多远
const ARROW_MIN = 24 // 箭头别贴到卡的圆角上

// 用户直接做了那件事也算往下走：点了小岛跳到「拖文件」那步，拖了文件跳到「找不到时」那步（不往回退）。
// 回下一步的序号；-1 是走完了；没变就回原来的
const DID = { click: 'drop', drop: 'tray' }
export function advance(index, what) {
  if (what === 'next') return index + 1 < STEPS.length ? index + 1 : -1
  const to = STEPS.indexOf(DID[what])
  return to > index ? to : index
}

// 卡上的字。t 是 app/copy 的取字函数；trayFound：托盘图标的位置拿到没有（拿不到就说去右下角的 ^ 里找）
export function cardOf(index, t, { trayFound = true } = {}) {
  const step = STEPS[index]
  const last = index === STEPS.length - 1
  return {
    title: t(`tour.${step}.title`),
    body: step === 'tray' && !trayFound ? t('tour.tray.bodyHidden') : t(`tour.${step}.body`),
    next: t(last ? 'tour.done' : 'tour.next'),
    // 最后一步只有「知道了」：跳过跟知道了是一回事
    skip: last ? '' : t('tour.skip'),
  }
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))

// 卡窗口摆在哪、箭头朝哪指：
//   前三步：小岛正下方，箭头朝上指着小岛；任务窗开着的话挪到任务窗旁边（别盖住它的顶栏），箭头朝小岛那边
//   第四步：托盘图标上方（任务栏在上面就是下方），箭头指着图标；拿不到图标位置就放屏幕右下角，不画箭头
// island / tray / task / work 都是屏幕坐标 { x, y, width, height }；height 是卡窗口现在的高
export function placeCard({ index, island, tray, task, work, height }) {
  const w = CARD_WIDTH
  const fitX = (x) => clamp(x, work.x + EDGE, work.x + work.width - w - EDGE)
  if (STEPS[index] === 'tray') {
    const found = tray && tray.width > 0 && tray.height > 0
    if (!found) return { x: work.x + work.width - w - EDGE, y: work.y + work.height - height - EDGE, width: w, height, arrow: 'none', arrowAt: 0 }
    // 任务栏竖着放（在屏幕左边或右边）：图标在工作区外面的左右，卡放在它旁边，箭头横着指过去
    const cy = tray.y + tray.height / 2
    const side = tray.x >= work.x + work.width ? 'right' : tray.x + tray.width <= work.x ? 'left' : ''
    if (side) {
      const y = clamp(cy - height / 2, work.y + EDGE, work.y + work.height - height - EDGE)
      return { x: side === 'right' ? tray.x - w - GAP : tray.x + tray.width + GAP, y, width: w, height, arrow: side, arrowAt: clamp(cy - y, ARROW_MIN, height - ARROW_MIN) }
    }
    const cx = tray.x + tray.width / 2
    const x = fitX(cx - w / 2)
    const below = cy < work.y + work.height / 2
    const y = below ? tray.y + tray.height + GAP : tray.y - height - GAP
    return { x, y, width: w, height, arrow: below ? 'up' : 'down', arrowAt: clamp(cx - x, ARROW_MIN, w - ARROW_MIN) }
  }
  const cx = island.x + island.width / 2
  if (task && task.width > 0) {
    // 任务窗挂在小岛下面：卡放在任务窗右边（放不下就左边），上沿跟小岛齐，箭头横着指向小岛
    //（跟任务窗顶边齐的话，箭头指的是任务窗，不是小岛）
    const right = task.x + task.width + GAP
    const onRight = right + w <= work.x + work.width - EDGE
    const x = onRight ? right : task.x - w - GAP
    const iy = island.y + island.height / 2
    const y = Math.max(work.y, iy - ARROW_MIN)
    return { x: fitX(x), y, width: w, height, arrow: onRight ? 'left' : 'right', arrowAt: clamp(iy - y, ARROW_MIN, height - ARROW_MIN) }
  }
  const x = fitX(cx - w / 2)
  return { x, y: island.y + island.height + GAP, width: w, height, arrow: 'up', arrowAt: clamp(cx - x, ARROW_MIN, w - ARROW_MIN) }
}
