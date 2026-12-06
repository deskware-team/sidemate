// 回话里的行内格式：只认 **粗体**（三个以上星号包住的也当粗体，不露星号）、`代码`、
// 行内公式（\(...\) 和 $...$）、# 标题、- 列表这几样。
// 别的（链接、图片、表格、引用、斜体）都当普通字，不解析。
// 纯函数：进一段字，出一批片段，页面那边只管建节点，不碰 HTML。

// 行首缩进留着、井号和后面的空格去掉，整行粗体
const HEADING = /^([ \t]*)(#{1,6})[ \t]+(.*)$/
// 行首缩进留着、- * + 换成 ·
const BULLET = /^([ \t]*)([-*+])[ \t]+(.*)$/

// 从 at 起第一个 ok(i) 成立的下标，没有就 -1。记着上一次问到的答案：
// 上次从 base 起找到 found，说明 [base, found) 里一个都没有；这次的起点落在这一段里，答案还是 found，不用再扫。
// 一段字里起点一个比一个靠后地问（inline() 就是这样），整段只扫一遍；乱序问也对，只是可能多扫
function nextWhere(length, ok) {
  let base = -1
  let found = -1
  return (at) => {
    if (base !== -1 && at >= base && (found === -1 || found >= at)) return found
    let i = Math.max(0, at)
    while (i < length && !ok(i)) i += 1
    base = Math.max(0, at)
    found = i < length ? i : -1
    return found
  }
}

// 行内公式：\(...\) 和 $...$。从 from 起找，找不到就返回 null（照普通字）。
// $ 有三条规矩（防误伤价格）：开头的 $ 后面不能是空格；结尾的 $ 前面不能是空格；
// 结尾的 $ 后面不能紧跟数字。所以「花了 $5 和 $10」不算公式。
// 代码里的不算：反引号那一段在 inline() 里先被吃掉了，根本到不了这里。
//
// 一段字建一个 mathFinder，从前往后问：三种收尾（\)、$$、能收尾的 $）各记着「下一个在哪」，
// 整段只扫一遍。原来每个 $ 都从自己往后扫到收尾（找不到就扫到行尾），一行里 $ 多、行又长就是平方级，
// 5.9 万字一行要 3.5 秒。单个 $ 那条规矩里「能不能收尾」只看那个 $ 自己前后的字，跟从哪儿起找无关，
// 所以答案就是 from + 2 起第一个能收尾的 $（from + 1 那个字不是 $、也不是空格，里面的字不会是空的）
export function mathFinder(text) {
  const src = String(text ?? '')
  const closeParen = nextWhere(src.length, (i) => src[i] === '\\' && src[i + 1] === ')')
  const closeDouble = nextWhere(src.length, (i) => src[i] === '$' && src[i + 1] === '$')
  const closeSingle = nextWhere(src.length, (i) => src[i] === '$'
    && !/\s/.test(src[i - 1]) // 结尾的 $ 前面不能是空格
    && !(src[i + 1] !== undefined && /[0-9]/.test(src[i + 1]))) // 结尾的 $ 后面不能紧跟数字
  return (from) => {
    const ch = src[from]
    if (ch === '\\' && src[from + 1] === '(') {
      const close = closeParen(from + 2)
      if (close === -1) return null
      const inner = src.slice(from + 2, close)
      if (!inner.trim()) return null
      return { text: inner, end: close + 2 }
    }
    if (ch !== '$') return null
    // $$...$$：成对的两个
    if (src[from + 1] === '$') {
      const close = closeDouble(from + 2)
      if (close === -1) return null
      const inner = src.slice(from + 2, close)
      if (!inner.trim()) return null
      return { text: inner, end: close + 2 }
    }
    // 开头的 $ 后面不能是空格
    const first = src[from + 1]
    if (first === undefined || /\s/.test(first)) return null
    const close = closeSingle(from + 2)
    if (close === -1) return null
    return { text: src.slice(from + 1, close), end: close + 1 }
  }
}

// 只问一处（测试、零星调用）：建一个 mathFinder 问一次
export function findMath(text, from) {
  return mathFinder(text)(from)
}

// 从 from 起这串连续星号有几个
const starRun = (text, from) => {
  let end = from
  while (end < text.length && text[end] === '*') end += 1
  return end - from
}

// 一段字拆成 [{ text, bold, code }]：bold 是整段粗、code 是整段代码
function inline(text, boldBase) {
  const out = []
  // 第一次碰到 $ 或 \( 才建，往后一直用这一个（从前往后问，整段只扫一遍）
  let findIn = null
  let buf = ''
  const flush = () => {
    if (!buf) return
    out.push({ text: buf, bold: boldBase === true, code: false })
    buf = ''
  }
  let i = 0
  while (i < text.length) {
    const ch = text[i]
    if (ch === '`') {
      const end = text.indexOf('`', i + 1)
      if (end !== -1) {
        flush()
        // 代码里的 ** 不算粗体；粗体里的代码也不加粗
        out.push({ text: text.slice(i + 1, end), bold: false, code: true })
        i = end + 1
        continue
      }
      buf += ch
      i += 1
      continue
    }
    if (ch === '$' || (ch === '\\' && text[i + 1] === '(')) {
      findIn ??= mathFinder(text)
      const hit = findIn(i)
      if (hit) {
        flush()
        out.push({ text: hit.text, bold: false, code: false, math: true })
        i = hit.end
        continue
      }
    }
    if (ch === '*') {
      const open = starRun(text, i)
      // 两个以上星号包住的当粗体（**字**、***字***、****字****），包不到的星号照原样当字
      if (open >= 2) {
        let close = -1
        for (let j = i + open; j < text.length; j += 1) {
          if (text[j] === '*' && starRun(text, j) >= 2) { close = j; break }
        }
        if (close !== -1) {
          flush()
          for (const one of inline(text.slice(i + open, close), true)) out.push(one)
          i = close + starRun(text, close)
          continue
        }
        buf += text.slice(i, i + open)
        i += open
        continue
      }
    }
    buf += ch
    i += 1
  }
  flush()
  return out
}

// 整段话按行分好；一行是 [{ text, bold, code }] 的数组
export function parseInline(text) {
  const src = typeof text === 'string' ? text : String(text ?? '')
  return src.split('\n').map((line) => {
    const head = HEADING.exec(line)
    if (head) return inline(head[1] + head[3], true)
    const bullet = BULLET.exec(line)
    if (bullet) return inline(bullet[1] + '· ' + bullet[3], false)
    return inline(line, false)
  })
}

// 一段话摊平成片段序列，行与行之间用 \n 隔开（行数、换行照原样）
export function inlineSegments(text) {
  const lines = parseInline(text)
  const out = []
  lines.forEach((line, index) => {
    if (index > 0) out.push({ text: '\n', bold: false, code: false })
    for (const one of line) out.push(one)
  })
  return out
}
