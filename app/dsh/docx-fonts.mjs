// Word 成品的中文字体兜底（11-28）：每轮结束，任务文件夹里新出来、改过的 .docx 交给随包 Python 跑一遍
// docx_fonts.py。模型没给中文定字体（python-docx 空白模板：主题中文字体是空的）时补上正文、标题字体，
// 标题去掉模板的蓝色；模型自己写了字体的地方不动。正文里原样留着的 Markdown 链接顺手换成能点的超链接。
// 后台跑，不挡收场；出错只记日志。
import { spawn } from 'node:child_process'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { t } from '../copy/copy.mjs'

const SCRIPT = fileURLToPath(new URL('./docx_fonts.py', import.meta.url))

// 要跑的文件：.docx，不要 Word 开着时留的「~$」临时文件
export function docxTargets(paths) {
  return (Array.isArray(paths) ? paths : []).filter((p) => /\.docx$/i.test(String(p)) && !basename(String(p)).startsWith('~$'))
}

export function pythonExe(pythonRoot) {
  return process.platform === 'win32' ? join(pythonRoot, 'python.exe') : join(pythonRoot, 'bin', 'python3')
}

// 回改了哪几份（脚本把改了的路径一行一个打出来）
export function fixDocxFonts(paths, { pythonRoot, spawnImpl = spawn, timeoutMs = 30_000, log = () => {} } = {}) {
  const files = docxTargets(paths)
  if (!files.length || !pythonRoot) return Promise.resolve([])
  return new Promise((resolve) => {
    let out = ''
    let err = ''
    let child
    try {
      child = spawnImpl(pythonExe(pythonRoot), [SCRIPT, '--body', t('docxFonts.body'), '--head', t('docxFonts.head'), ...files], {
        windowsHide: true,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1' },
      })
    } catch (error) {
      log('docx fonts', String(error?.message || error))
      return resolve([])
    }
    const timer = setTimeout(() => { try { child.kill() } catch {} }, timeoutMs)
    child.stdout?.on('data', (d) => { out += d })
    child.stderr?.on('data', (d) => { err += d })
    child.on('error', (error) => { clearTimeout(timer); log('docx fonts', String(error?.message || error)); resolve([]) })
    child.on('close', () => {
      clearTimeout(timer)
      if (err.trim()) log('docx fonts', err.trim().slice(0, 500))
      resolve(out.split(/\r?\n/).filter(Boolean))
    })
  })
}
