// 右键菜单里的小红点（11-28：新闻订阅里有新的主题前面一个红点，不写「● 新」）。
// 模板（app/news/entry.mjs）里标 dot: true，这里换成图标；不引别的，壳里拿来用。
import { nativeImage } from 'electron'

// 模板里 dot: true 的换成红点图标（一层层往下换）
export function withDots(items) {
  return items.map(({ dot, submenu, ...one }) => ({ ...one, ...(dot ? { icon: dotIcon() } : {}), ...(submenu ? { submenu: withDots(submenu) } : {}) }))
}

// 菜单里的小红点：16×16（按 2 倍画 32×32），中间一个直径 8 多一点的圆，颜色跟小岛上那个红点一样
let dot = null
export function dotIcon() {
  if (dot) return dot
  const size = 32
  const buf = Buffer.alloc(size * size * 4)
  const c = (size - 1) / 2
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // 边上半个像素做一点淡出，免得锯齿
      const a = Math.max(0, Math.min(1, 8.5 - Math.hypot(x - c, y - c)))
      const i = (y * size + x) * 4
      // BGRA、颜色先乘透明度（位图是预乘的，不乘的话边上一圈发白）：#e5484d
      buf[i] = Math.round(0x4d * a); buf[i + 1] = Math.round(0x48 * a); buf[i + 2] = Math.round(0xe5 * a); buf[i + 3] = Math.round(a * 255)
    }
  }
  dot = nativeImage.createFromBitmap(buf, { width: size, height: size, scaleFactor: 2 })
  return dot
}
