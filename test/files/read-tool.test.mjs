// read_document（app/files/read-tool.mjs）：给相对路径也读得到（拖进来的文件在 received\ 里，
// 模型照相对路径找得到）；不在给了的地方的一律拒。

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { createReadTool } from '../../app/files/read-tool.mjs'

const roots = []
after(() => { for (const dir of roots) rmSync(dir, { recursive: true, force: true }) })

// 一个伙伴的文件夹：干活的地方 files\，用户拖进来的文件在 files\received\
function lab() {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-readtool-'))
  roots.push(root)
  const work = join(root, 'bots', 'desk', 'files')
  mkdirSync(join(work, 'received'), { recursive: true })
  const file = join(work, 'received', '范本.md')
  writeFileSync(file, '# 范本\n', 'utf8')
  const seen = []
  const tool = createReadTool({
    cacheDir: join(root, 'parsed'),
    python: 'python.exe',
    read: async (_python, path) => { seen.push(path); return { ok: true, kind: 'md', text: '范本内容' } },
    root,
  })
  return { root, work, file, seen, tool }
}

test('给相对路径（拖进来的文件在 received\\ 里）：按干活的地方算，读得到', async () => {
  const { file, seen, tool } = lab()
  const got = await tool.call('desk', 'read_document', { path: 'received\\范本.md' })
  assert.notEqual(got.isError, true, got.text)
  assert.ok(got.text.includes('范本内容'), got.text)
  assert.deepEqual(seen, [file], '读的是那个文件的完整路径')
})

test('给完整路径：照旧读得到', async () => {
  const { file, seen, tool } = lab()
  const got = await tool.call('desk', 'read_document', { path: file })
  assert.notEqual(got.isError, true, got.text)
  assert.deepEqual(seen, [file])
})

test('相对路径指着外面：不许读', async () => {
  const { tool } = lab()
  const got = await tool.call('desk', 'read_document', { path: '..\\..\\..\\Windows\\win.ini' })
  assert.equal(got.isError, true)
})

// Windows 的 8.3 短名（'…\\Temp\\LAB-QN~1'）：目标算出来是长名，根是短名，对不上会误拒
function shortName(dir) {
  if (process.platform !== 'win32') return ''
  // 路径里有空格时 cmd 要带引号，带了引号它就不给短名了（拿不到就跳过这个用例）
  const item = /\s/.test(dir) ? `"${dir}"` : dir
  try {
    const out = execFileSync('cmd.exe', ['/c', `for %I in (${item}) do @echo %~sI`], { encoding: 'utf8' }).trim().replace(/"/g, '')
    return out && out !== dir ? out : ''
  } catch {
    return ''
  }
}

test('给的根是短名：照样读得到（真实路径两边都得比）', async (t2) => {
  const { root, file, seen, tool } = lab()
  const short = shortName(root)
  if (!short) { t2.skip('这台机器没有 8.3 短名'); return }
  const tool2 = createReadTool({
    cacheDir: join(root, 'parsed'),
    python: 'python.exe',
    read: async (_python, path) => { seen.push(path); return { ok: true, kind: 'md', text: '范本内容' } },
    roots: () => [short],
  })
  const got = await tool2.call('desk', 'read_document', { path: file })
  assert.notEqual(got.isError, true, got.text)
  assert.ok(got.text.includes('范本内容'), got.text)
  assert.deepEqual(seen, [file], '读的是那个文件的完整路径')
})
