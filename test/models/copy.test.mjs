// 界面文案里不出现「免费」两个字：模型线路的界面文案都改口了。
// 以前放行的两处旧文件名跟着那条线路一起没了，现在一处都不放行。
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

const ROOT = new URL('../../', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')

// 扫的目录：界面文案和界面脚本
const DIRS = ['app/copy', 'app/byok', 'app/settings', 'app/models', 'app/task', 'app/main', 'app/usage']

function stripComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
}

function filesIn(dir) {
  const out = []
  for (const name of readdirSync(join(ROOT, dir))) {
    if (!/\.(mjs|cjs|js|html)$/.test(name)) continue
    out.push(join(dir, name))
  }
  return out
}

test('app/ 里的界面文案不出现「免费」', () => {
  const bad = []
  for (const dir of DIRS) {
    for (const rel of filesIn(dir)) {
      const text = stripComments(readFileSync(join(ROOT, rel), 'utf8'))
      if (text.includes('免费')) bad.push(rel)
    }
  }
  assert.deepEqual(bad, [], `这些文件里还有「免费」：${bad.join('、')}`)
})
