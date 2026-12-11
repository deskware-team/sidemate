// 资料页「它能看的文件夹」（0.5.1）整窗测试：真起一个桌伴（隔离目录），跑 ./folders-main.mjs。
// 看那一块画出来了（小标、文件夹名、悬停全路径、「收回」、「加一个文件夹」、只读那句），点「收回」那一行没了、FOLDERS.md 删了。
// 没设 SIDEMATE_PET 就跳过（平时 npm test 不拉起 Electron），做法照 ./gap.test.mjs。

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { t } from '../../app/copy/copy.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '../..')

test('资料页：给的文件夹一行一个、能收回；收回以后 FOLDERS.md 删了', { skip: process.env.SIDEMATE_PET ? false : 'set SIDEMATE_PET=1', timeout: 180_000 }, async () => {
  const lab = mkdtempSync(path.join(tmpdir(), 'sidemate-folders-'))
  const resultFile = path.join(lab, 'folders.json')
  const electron = createRequire(path.join(root, 'package.json'))('electron')
  const env = {
    ...process.env,
    USERPROFILE: path.join(lab, 'home'),
    LOCALAPPDATA: path.join(lab, 'local'),
    SIDEMATE_PET_AT: 'center',
    SIDEMATE_USER_DATA: path.join(lab, 'user'),
    SIDEMATE_FOLDERS_RESULT: resultFile,
    SIDEMATE_SHOTS: process.env.SIDEMATE_SHOTS || path.join(lab, 'shots'),
  }
  delete env.SIDEMATE_PET
  delete env.SIDEMATE_PET_STILL
  const child = spawn(electron, [path.join(here, 'folders-main.mjs')], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let stderr = ''
  child.stderr.on('data', (chunk) => { stderr += chunk })
  try {
    let text = ''
    for (let i = 0; i < 300 && !text; i++) {
      await sleep(200)
      try { text = readFileSync(resultFile, 'utf8') } catch { /* 还没写出来 */ }
    }
    assert.ok(text, stderr.slice(-2000) || '主进程没写出结果')
    const state = JSON.parse(text)
    assert.deepEqual(state.uncaught, [], state.uncaught.join('；'))
    assert.equal(state.added, true)
    assert.ok(state.before, `资料页顶上没有那一块：${JSON.stringify(state)}`)
    assert.equal(state.before.label, t('side.folders'))
    assert.equal(state.before.rows.length, 1)
    assert.equal(state.before.rows[0].name, '2026 范文')
    assert.match(state.before.rows[0].title, /材料[\\/]2026 范文$/)
    assert.equal(state.before.rows[0].btn, t('side.removeFolder'))
    assert.equal(state.before.add, t('side.addFolder'))
    assert.equal(state.before.hint, t('side.foldersHint'))
    assert.equal(state.after.rows.length, 0, '点了收回那一行还在')
    assert.equal(state.after.hint, '', '一个都没有时不写只读那句')
    assert.equal(state.noteGone, true, '收回以后 FOLDERS.md 还在')
  } finally {
    child.kill()
    await sleep(300)
    rmSync(lab, { recursive: true, force: true })
  }
})
