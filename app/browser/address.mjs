// 地址栏里打的东西怎么变成要打开的网址。纯函数：不引 electron、不引 node:，页面和主进程都能用。
//
// 规矩（产品定的）：
// - 只开 http / https：写了协议的只认这两种，别的（file:、javascript:、data:、chrome:、about:）一律拦；
// - 没写协议的（baidu.com、www.gov.cn/zhengce、localhost:8080）补 https://；
// - 看着不像网址的（有空格、主机名里没有点，比如「今天的新闻」）当搜索词，拼成必应搜索；
// - about:blank 只有页签「＋」内部用，人在地址栏里写出来也拦。

// 一律不开的协议：冒号后面正好全是数字的也得拦（javascript:1 这种钻空子的）
const NEVER = ['file', 'javascript', 'data', 'chrome', 'about']

// 地址栏的输入 → 要打开的网址。能开就回 { ok: true, url }（搜索词也拼好了），不能开回 { ok: false }
export function resolveAddress(input) {
  const text = String(input ?? '').trim()
  if (!text) return { ok: false }
  const withScheme = /^([a-z][a-z0-9+.-]*):(.*)$/i.exec(text)
  if (withScheme) {
    const name = withScheme[1].toLowerCase()
    if (name === 'http' || name === 'https') {
      // 协议后面还得跟着 // 和东西（https: 这种半截的不算网址）
      return /^https?:\/\/\S+$/i.test(text)
        ? { ok: true, url: text.replace(/^https?:/i, (one) => one.toLowerCase()) }
        : { ok: false }
    }
    // 没写协议、带端口的（localhost:8080、www.gov.cn:80）：冒号后面是端口就当网址补 https://
    if (!NEVER.includes(name) && /^(\d{1,5})([/?#].*)?$/.test(withScheme[2])) return { ok: true, url: `https://${text}` }
    return { ok: false }
  }
  // 没协议：有空格、或者主机名（到第一个 / ? # 为止）里没有点的，当搜索词
  const host = text.split(/[/?#]/)[0]
  if (/\s/.test(text) || !host.includes('.')) {
    return { ok: true, url: `https://www.bing.com/search?q=${encodeURIComponent(text)}` }
  }
  return { ok: true, url: `https://${text}` }
}

// 宿主那头 open / navigate 收到的网址只认这两种：http/https，加 about:blank（「＋」内部用）。
// 主进程那边已经判过一遍，这里再拦一道，别的东西（页面塞过来的 file: 之类）到不了 loadURL。
export function loadableUrl(url) {
  const text = String(url ?? '')
  return text === 'about:blank' || /^https?:\/\/\S+$/i.test(text) ? text : ''
}
