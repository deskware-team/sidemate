// 桌伴自己画的问话框（./shell.mjs）要摆什么：纯函数，不引 electron，测得到。
// 收的是 electron dialog.showMessageBox 那几样（type、title、message、detail、buttons、defaultId、cancelId），
// 回的是页面照着画的样子：按钮按摆放顺序排（「不」的那个在左、描边；别的在右，警告的红底、平常的深色底），
// 每个按钮记着它在原来 buttons 里是第几个（点了回这个数，跟系统框一样）。

const text = (value) => (typeof value === 'string' ? value.trim() : '')
const indexIn = (value, count, fallback) => (Number.isInteger(value) && value >= 0 && value < count ? value : fallback)

export function specOf(options = {}) {
  const labels = (Array.isArray(options.buttons) ? options.buttons : []).map(text).filter(Boolean)
  const buttons = labels.length ? labels : ['OK']
  const count = buttons.length
  // 关窗、按 Esc 算点了哪个：给了 cancelId 照它，没给就最后一个（只有一个钮就是它）
  const cancel = indexIn(options.cancelId, count, count - 1)
  const focus = indexIn(options.defaultId, count, cancel)
  const warn = options.type === 'warning' || options.type === 'error'
  const kindOf = (index) => (count > 1 && index === cancel ? 'secondary' : warn ? 'danger' : 'primary')
  const order = [...buttons.keys()].sort((a, b) => (kindOf(a) === 'secondary' ? -1 : 0) - (kindOf(b) === 'secondary' ? -1 : 0) || a - b)
  return {
    title: text(options.title),
    message: text(options.message),
    detail: text(options.detail),
    buttons: order.map((index) => ({ index, label: buttons[index], kind: kindOf(index), focus: index === focus })),
    cancel,
  }
}
