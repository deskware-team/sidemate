// 统计图的纯计算：刻度、数字格式、百分比、坐标换算。
// 不碰 DOM、不引 node:：页面那边直接用，测试也直接跑这个文件。

// 刻度：最大值往上取整到一个好看的数，再分成 4–5 格。
// 返回 { max, ticks }：max 是纵轴顶上的数，ticks 是每一格的数（含 0）。
export function niceScale(max, target = 4) {
  const top = Number(max)
  if (!Number.isFinite(top) || top <= 0) return { max: 1, ticks: [0, 1] }
  const steps = Math.max(1, Math.round(target))
  const raw = top / steps
  const mag = 10 ** Math.floor(Math.log10(raw))
  const norm = raw / mag
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag
  const limit = Math.ceil(top / step) * step
  const ticks = []
  for (let i = 0; i * step <= limit + step * 1e-9; i += 1) {
    ticks.push(Math.round(i * step * 1e6) / 1e6)
  }
  return { max: limit, ticks }
}

// 刻度（可以有负数）：纵轴一定包含 0，往下、往上各取整到好看的数。气温、涨跌这类会有负数。
// 返回 { min, max, ticks }；都不小于 0 时跟 niceScale 一样从 0 起。
export function niceRange(low, high, target = 4) {
  const lo = Math.min(0, Number.isFinite(Number(low)) ? Number(low) : 0)
  const hi = Math.max(0, Number.isFinite(Number(high)) ? Number(high) : 0)
  if (lo === 0) {
    const s = niceScale(hi, target)
    return { min: 0, max: s.max, ticks: s.ticks }
  }
  const raw = (hi - lo) / Math.max(1, Math.round(target))
  const mag = 10 ** Math.floor(Math.log10(raw))
  const norm = raw / mag
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag
  const bottom = Math.floor(lo / step + 1e-9) * step
  const top = Math.ceil(hi / step - 1e-9) * step
  const ticks = []
  for (let v = bottom; v <= top + step * 1e-9; v += step) ticks.push(Math.round(v * 1e6) / 1e6 || 0)
  // `|| 0` 把 -0 归成 0
  return { min: Math.round(bottom * 1e6) / 1e6 || 0, max: Math.round(top * 1e6) / 1e6 || 0, ticks }
}

// 一个数落在图上哪（可以有负数）：min 在底上，max 在顶上
export function yIn(value, min, max, bottom, height) {
  const span = Number(max) - Number(min)
  const n = Number(value)
  if (!Number.isFinite(span) || span <= 0 || !Number.isFinite(n)) return bottom
  return bottom - ((n - Number(min)) / span) * height
}

// 数字：千分位；小数最多留两位（2.5 写成 2.5，2.50 写成 2.5）
export function formatNumber(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return ''
  const rounded = Math.round(n * 100) / 100
  const sign = rounded < 0 ? '-' : ''
  const abs = Math.abs(rounded)
  const int = Math.floor(abs)
  const frac = Math.round((abs - int) * 100)
  const intText = String(int).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const fracText = frac > 0 ? '.' + String(frac).padStart(2, '0').replace(/0$/, '') : ''
  return sign + intText + fracText
}

// 百分比：占多少，保留一位小数（33.3）
export function percent(value, total) {
  const sum = Number(total)
  if (!Number.isFinite(sum) || sum <= 0) return 0
  const share = (Number(value) / sum) * 100
  if (!Number.isFinite(share)) return 0
  return Math.round(share * 10) / 10
}

// ───────── 图上的数写在哪：不叠、不压线、不出图
// 原来每个点、每根柱子都写，2 家店 × 12 个月的 6 位数叠成一团、压在线上（深测办公组 P1-6）

// 一段字大概多宽（图上的单位）：量不了真字体（测试里没有页面），往宽里估，宁可少写几个也不叠
export function textWidth(text, size) {
  let em = 0
  for (const ch of String(text ?? '')) {
    if (ch >= '0' && ch <= '9') em += 0.6
    else if (ch === ',' || ch === '.') em += 0.32
    else if (ch.codePointAt(0) > 0x2e80) em += 1
    else em += 0.62
  }
  return em * size
}

// 一段字的框：x 是中线，y 是基线（往上 0.8 个字高、往下 0.25 个）
function boxAt(x, y, text, size) {
  const w = textWidth(text, size)
  return { left: x - w / 2, right: x + w / 2, top: y - size * 0.8, bottom: y + size * 0.25 }
}

const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
const within = (box, bounds) => box.left >= bounds.left && box.right <= bounds.right && box.top >= bounds.top && box.bottom <= bounds.bottom

// 一段线穿不穿过框（Liang–Barsky 裁剪）
function crosses(box, a, b) {
  const dx = b.x - a.x
  const dy = b.y - a.y
  let t0 = 0
  let t1 = 1
  for (const [p, q] of [[-dx, a.x - box.left], [dx, box.right - a.x], [-dy, a.y - box.top], [dy, box.bottom - a.y]]) {
    if (p === 0) {
      if (q < 0) return false
      continue
    }
    const r = q / p
    if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r } else { if (r < t0) return false; if (r < t1) t1 = r }
  }
  return t0 <= t1
}

const finite = (p) => p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(Number(p.value))
const label = (x, y, text, size) => ({ x, y, text, box: boxAt(x, y, text, size) })
const bare = (one) => ({ x: one.x, y: one.y, text: one.text })

// 折线图上写哪几个数、写在哪。series 是每条线的点 { x, y, value }（已经是图上的坐标），bounds 是字能放的那块。
// 只有一条线、点不多（few 个以内）而且写得开：照旧每个点上头都写；
// 别的时候每条线只写最后一个点和最高、最低的点（先写各条线的最后一个点），放点的上头、下头、左边、右边，
// 不跟已经写的数、别的点、任何一段线压着，也不出 bounds；哪都放不下就不写（点上有悬停提示）
export function lineLabels(series, { bounds, size = 10, gap = 8, few = 8 } = {}) {
  const lines = (Array.isArray(series) ? series : []).map((points) => (Array.isArray(points) ? points.filter(finite) : []))
  const textOf = (p) => formatNumber(p.value)
  const above = (p) => label(p.x, p.y - gap, textOf(p), size)
  if (lines.length === 1 && lines[0].length && lines[0].length <= few) {
    const all = lines[0].map(above)
    if (!all.some((a, i) => all.some((b, j) => i < j && overlaps(a.box, b.box)))) return all.map(bare)
  }
  const segments = lines.flatMap((points) => points.slice(1).map((p, i) => [points[i], p]))
  const dots = lines.flat().map((p) => ({ left: p.x - 4, right: p.x + 4, top: p.y - 4, bottom: p.y + 4 }))
  const below = (p) => label(p.x, p.y + gap + size * 0.8, textOf(p), size)
  const side = (p, dir) => {
    const w = textWidth(textOf(p), size)
    return label(p.x + dir * (6 + w / 2), p.y + size * 0.3, textOf(p), size)
  }
  const wanted = []
  for (const points of lines) if (points.length) wanted.push([points[points.length - 1], 'up'])
  for (const points of lines) if (points.length) wanted.push([points.reduce((a, b) => (b.value > a.value ? b : a)), 'up'])
  for (const points of lines) if (points.length) wanted.push([points.reduce((a, b) => (b.value < a.value ? b : a)), 'down'])
  const placed = []
  const done = new Set()
  for (const [p, prefer] of wanted) {
    if (done.has(p)) continue
    done.add(p)
    const tries = prefer === 'down' ? [below(p), above(p), side(p, -1), side(p, 1)] : [above(p), below(p), side(p, -1), side(p, 1)]
    const ok = tries.find((one) => within(one.box, bounds)
      && !placed.some((other) => overlaps(one.box, other.box))
      && !dots.some((dot) => overlaps(one.box, dot))
      && !segments.some(([a, b]) => crosses(one.box, a, b)))
    if (ok) placed.push(ok)
  }
  return placed.map(bare)
}

// 柱顶的数。bars 是每根柱子 { x（中线）, top, bottom, left, right, value, s（第几组）}。
// 每根都写得开（不互相压、不压别的柱子、不出图）就都写（照旧）；写不开时每组只写最高、最低那根，压着的不写
export function barLabels(bars, { bounds, size = 10, gap = 5 } = {}) {
  const list = (Array.isArray(bars) ? bars : []).filter((one) => one && Number.isFinite(Number(one.value)))
  const at = (one) => label(one.x, one.value < 0 ? one.bottom + 13 : one.top - gap, formatNumber(one.value), size)
  const clear = (one, bar, placed) => within(one.box, bounds)
    && !placed.some((other) => overlaps(one.box, other.box))
    && !list.some((other) => other !== bar && overlaps(one.box, other))
  const all = []
  if (list.every((bar) => { const one = at(bar); const ok = clear(one, bar, all); all.push(one); return ok })) return all.map(bare)
  const groups = [...new Set(list.map((one) => one.s))]
  const wanted = []
  for (const s of groups) {
    const mine = list.filter((one) => one.s === s)
    wanted.push(mine.reduce((a, b) => (b.value > a.value ? b : a)), mine.reduce((a, b) => (b.value < a.value ? b : a)))
  }
  const placed = []
  for (const bar of new Set(wanted)) {
    const one = at(bar)
    if (clear(one, bar, placed)) placed.push(one)
  }
  return placed.map(bare)
}

// 横轴上的名字：写得开就都写；写不开隔几个写一个（返回隔几个，1 是都写）
export function categoryStep(names, slot, size) {
  const widest = Math.max(0, ...(Array.isArray(names) ? names : []).map((one) => textWidth(one, size)))
  return slot > 0 ? Math.max(1, Math.ceil((widest + 4) / slot)) : 1
}

// 一个数落在图上哪：0 在底上，max 在顶上
export function yAt(value, max, bottom, height) {
  const top = Number(max)
  if (!Number.isFinite(top) || top <= 0) return bottom
  const n = Number(value)
  if (!Number.isFinite(n)) return bottom
  return bottom - (n / top) * height
}
