// 小岛张开 / 收起时窗口每一步的大小。纯算，壳里每 8ms 调一次。
// 宽度按偶数步长变、x 跟着中心线算：中心一步一步走在同一条线上。
// 原来 x 和宽各自四舍五入，中心会左右差 1 像素来回跳，看着像整条错位一帧。
export function mix(from, to, amount) {
  const lerp = (a, b) => a + (b - a) * amount
  const width = amount >= 1 ? to.width : from.width + 2 * Math.round((to.width - from.width) * amount / 2)
  const center = lerp(from.x + from.width / 2, to.x + to.width / 2)
  return { x: Math.round(center - width / 2), y: Math.round(lerp(from.y, to.y)), width, height: Math.round(lerp(from.height, to.height)) }
}
