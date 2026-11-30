// 发版说明照标准模板写（11-30 定：GitHub Release 和管理台发版只用一份说明，模板见 docs/release-template.md）。
// 0.4.1 起每份 docs/release-<版本号>.md（和 .en.md）：第一行标题，下面只有「新增功能」「优化」「修复」（英文 New / Improved / Fixed）、
// 按这个顺序，每段至少一条「- 」开头的行，别的都不放。0.4.0 以前的是长文，不查
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import test from 'node:test'

const docs = new URL('../../docs/', import.meta.url)
const SECTIONS = { zh: ['新增功能', '优化', '修复'], en: ['New', 'Improved', 'Fixed'] }
const TITLE = { zh: '桌伴', en: 'sidemate' }
const cmp = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0 }

export function checkNotes(text, lang, version) {
  const bad = []
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  if (lines[0] !== `# ${TITLE[lang]} ${version}`) bad.push(`第一行要是「# ${TITLE[lang]} ${version}」`)
  let at = -1
  let items = 0
  const seen = []
  for (const line of lines.slice(1)) {
    if (!line.trim()) continue
    const h = /^## (.+)$/.exec(line)
    if (h) {
      if (seen.length && !items) bad.push(`「${seen.at(-1)}」下面没有内容，用不上就整段删掉`)
      const i = SECTIONS[lang].indexOf(h[1].trim())
      if (i < 0) bad.push(`只能有 ${SECTIONS[lang].join(' / ')} 这几段，不能有「${h[1]}」`)
      else if (i <= at) bad.push(`段落顺序要是 ${SECTIONS[lang].join(' → ')}`)
      at = Math.max(at, i)
      seen.push(h[1].trim())
      items = 0
      continue
    }
    if (/^- \S/.test(line) && seen.length) { items++; continue }
    bad.push(`这一行不合模板（只能是「## 段名」或「- 一条」）：${line.slice(0, 40)}`)
  }
  if (!seen.length) bad.push('一段都没有')
  else if (!items) bad.push(`「${seen.at(-1)}」下面没有内容，用不上就整段删掉`)
  return bad
}

test('0.4.1 起的发版说明都照模板写（标题、只有新增功能 / 优化 / 修复三段、一行一条）', () => {
  const files = readdirSync(docs).map((f) => /^release-(\d+\.\d+\.\d+)(\.en)?\.md$/.exec(f)).filter(Boolean).filter((m) => cmp(m[1], '0.4.1') >= 0)
  assert.ok(files.some((m) => m[1] === '0.4.1' && !m[2]), '0.4.1 的中文说明要在')
  for (const m of files) {
    const bad = checkNotes(readFileSync(new URL(m[0], docs), 'utf8'), m[2] ? 'en' : 'zh', m[1])
    assert.deepEqual(bad, [], `${m[0]}：${bad.join('；')}`)
  }
})

test('模板检查：多一段、顺序反了、空段、多余的话都能查出来', () => {
  assert.deepEqual(checkNotes('# 桌伴 0.4.2\n\n## 新增功能\n\n- 一\n\n## 修复\n\n- 二\n', 'zh', '0.4.2'), [])
  assert.match(checkNotes('# 桌伴 0.4.2\n\n## 已知问题\n\n- 一\n', 'zh', '0.4.2').join(), /不能有「已知问题」/)
  assert.match(checkNotes('# 桌伴 0.4.2\n\n## 优化\n\n- 一\n\n## 新增功能\n\n- 二\n', 'zh', '0.4.2').join(), /顺序/)
  assert.match(checkNotes('# 桌伴 0.4.2\n\n## 新增功能\n\n## 优化\n\n- 二\n', 'zh', '0.4.2').join(), /「新增功能」下面没有内容/)
  assert.match(checkNotes('# 桌伴 0.4.2\n\n这版改了很多。\n\n## 优化\n\n- 二\n', 'zh', '0.4.2').join(), /不合模板/)
  assert.match(checkNotes('# 桌伴 0.4.3\n\n## 优化\n\n- 二\n', 'zh', '0.4.2').join(), /第一行/)
  assert.deepEqual(checkNotes('# sidemate 0.4.2\n\n## Fixed\n\n- one\n', 'en', '0.4.2'), [])
})
