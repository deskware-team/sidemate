// bot 的颜色（0.5）：小岛、左边一排的小脑袋、窗口顶栏都用这一个值。
// 页面（侧栏齿轮里的色块）和主进程（新建时挑色）都要，所以单放在这个什么都不引的文件里。
// 色名照 0.5 草稿的传统色，键是拼音；色块读屏念的名字在 app/copy/ui-desk.mjs 的 top.colors.<键>。
// 12-09 u4 P1-5 从 9 种扩到 16 种：两两在浅底上一眼分得开（CIEDE2000 ≥ 12.9，老的黛和靛是 10.4），
// 眼睛（#F5F1E8）在上面的对比度都 ≥ 3.7。已经写进老 bot IDENTITY.md 的那 9 个色值别改，改了齿轮里就对不上了。
export const COLORS = Object.freeze({
  mo: '#1F1D1A', // 墨：桌伴（跟 0.4 的小岛一样）
  dai: '#4A5A6A', // 黛
  dian: '#2F4F86', // 靛：汇报
  wei: '#3576BE', // 蔚蓝
  qing: '#2E7C86', // 青：会议纪要
  song: '#3F7F6A', // 松绿：新闻
  tai: '#58802A', // 苔绿
  huang: '#937A10', // 姜黄
  zhe: '#A0672E', // 赭
  he: '#5E4636', // 褐
  zhu: '#B4432D', // 朱
  yan: '#C4426C', // 胭脂
  jiang: '#8E2F3A', // 绛：公文
  qie: '#5A2E4A', // 茄紫
  zi: '#6B4C8C', // 紫：找资料
  mei: '#A63F96', // 梅红
})

// 新建时按这个顺序挑：前后挨着的色相隔得远，连着建的几个不像；墨留给桌伴，不自动挑
const PICK = ['zhu', 'song', 'dian', 'huang', 'zi', 'qing', 'zhe', 'mei', 'tai', 'wei', 'jiang', 'yan', 'he', 'qie', 'dai']

// 挑没人用的那个（一样没人用的照上面的顺序）；都用过了就挑用得最少的那个（一样少的照上面的顺序）。used：现在每个 bot 的颜色（大小写不论）
export function pickColor(used = []) {
  const counts = new Map()
  for (const one of used) {
    const key = String(one ?? '').toUpperCase()
    counts.set(key, (counts.get(key) || 0) + 1)
  }
  // 没人用的先挑（新建时别跟人撞色）
  for (const key of PICK) if (!(counts.get(COLORS[key]) || 0)) return COLORS[key]
  let best = PICK[0]
  for (const key of PICK) if ((counts.get(COLORS[key]) || 0) < (counts.get(COLORS[best]) || 0)) best = key
  return COLORS[best]
}
