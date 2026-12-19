// 伙伴名字的规矩：最多几个字、算不算重名（页面和主进程都要用，所以单放在这个什么都不引的文件里，跟 ./colors.mjs 一个道理）。
// 长度按「字」算：一个表情算 1 个字（Intl.Segmenter 按字形簇切），不是按 UTF-16 码元（那样 12 个表情只放得进 6 个）。

// 名字最长几个字（界面和 IDENTITY.md 都照这个）
export const NAME_MAX = 12

const segmenter = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('zh', { granularity: 'grapheme' }) : null

// 按字切开的字形簇
export function nameChars(text) {
  const flat = String(text ?? '')
  if (!segmenter) return Array.from(flat)
  return [...segmenter.segment(flat)].map((one) => one.segment)
}

// 名字有几个字
export function nameLength(text) {
  return nameChars(text).length
}

// 名字压成一行：中间的空白并成一个空格、去首尾
export function flatName(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim()
}

// 算重名怎么看：去首尾空格、全角半角一样、大小写一样（「 新闻 」「ＮＥＷＳ」「news」算同一个）
export function nameKey(text) {
  return flatName(text).normalize('NFKC').toLowerCase()
}

// 两个名字算不算同一个
export function sameName(a, b) {
  return nameKey(a) === nameKey(b)
}

// 名字有没有问题：''（没问题）、'empty'（空）、'long'（太长）、'taken'（跟已有的重名）
// taken：已有的名字（自己改自己的名字不算，那个自己排除掉）
export function nameIssue(text, { taken = [], max = NAME_MAX } = {}) {
  const flat = flatName(text)
  if (!flat) return 'empty'
  if (nameLength(flat) > max) return 'long'
  const key = nameKey(flat)
  if (taken.some((one) => nameKey(one) === key)) return 'taken'
  return ''
}
