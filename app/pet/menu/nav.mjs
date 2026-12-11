// 小岛右键菜单里键盘怎么走（纯函数，页面和测试都用）。
// count：能点的有几行（分隔线不算）；from：现在亮着第几行（-1 是一行都没亮，鼠标刚弹出来时就是这样）。
// 下、Tab 往下，上、Shift+Tab 往上，到头接着从另一头来；Home、End 到第一行、最后一行。别的键不管，回 null
export function moveTo(count, from, key, shift = false) {
  if (!(count > 0)) return null
  const dir = key === 'Tab' ? (shift ? 'ArrowUp' : 'ArrowDown') : key
  if (dir === 'ArrowDown') return from < 0 ? 0 : (from + 1) % count
  if (dir === 'ArrowUp') return from < 0 ? count - 1 : (from - 1 + count) % count
  if (dir === 'Home') return 0
  if (dir === 'End') return count - 1
  return null
}
