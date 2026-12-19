// 资料里被别的程序占着的文件（12-16 x12：Word 开着时伙伴存不进去，dsh 把 Permission denied 当成被沙箱挡了，
// 它就去查权限、列进程）：开工时查出来，给模型的话前面说一句事实
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { lockedFiles, lockedNote } from '../../app/task/versions.mjs'
import { t } from '../../app/copy/copy.mjs'

const delay = (ms) => new Promise((done) => setTimeout(done, ms))

test('被独占打开的 docx 查得出来；没占着的、不是 Office 的不算；没有被占着的就不说', { skip: process.platform !== 'win32' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-locked-'))
  let holder = null
  try {
    writeFileSync(join(dir, 'notice.docx'), 'x')
    writeFileSync(join(dir, 'free.xlsx'), 'y')
    writeFileSync(join(dir, 'note.txt'), 'z')
    assert.deepEqual(lockedFiles(dir), [])
    assert.equal(lockedNote(dir), '', '都没占着：不说')
    const target = join(dir, 'notice.docx').replace(/'/g, "''")
    holder = spawn('powershell', ['-NoProfile', '-Command', `$f = [System.IO.File]::Open('${target}', 'Open', 'ReadWrite', 'None'); Start-Sleep 20; $f.Close()`], { stdio: 'ignore' })
    for (let i = 0; i < 100 && lockedFiles(dir).length === 0; i += 1) await delay(100)
    assert.deepEqual(lockedFiles(dir), ['notice.docx'])
    assert.equal(lockedNote(dir), `${t('deskHint')}${t('lockedHint', { list: 'notice.docx' })}`)
  } finally {
    try { holder?.kill() } catch { /* 杀不掉就算了 */ }
    await delay(300)
    rmSync(dir, { recursive: true, force: true })
  }
})
