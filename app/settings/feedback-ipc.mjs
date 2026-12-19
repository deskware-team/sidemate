// 设置窗主进程这边的问题反馈和诊断信息：页面经 preload 调这几个 IPC。
//   settings:feedback-diag    收一份诊断信息（「诊断信息详情」里看的那份，提交时发的就是它）
//   settings:feedback-pick    选截图（只认 JPG / PNG / WebP、每张 ≤ 2 MB；之后提交只认这里选过的路径）
//   settings:feedback-submit  提交（登录了通行证才行，凭据跟问额度一样）
//   settings:feedback-list    我的反馈
//   settings:diag-export      导出到桌面（没登录也能用，全程不连服务器）
// 诊断信息带什么在 app/feedback/diagnostics.mjs，网络那一块在 app/feedback/client.mjs；隐私声明第三条写了这些。
import { app, BrowserWindow, dialog, ipcMain, session } from 'electron'
import { readFileSync, statSync, statfsSync } from 'node:fs'
import { release, totalmem } from 'node:os'
import { basename } from 'node:path'
import { t } from '../copy/copy.mjs'
import { collectDiagnostics, diagChoice, diagnosticsText, exportDiagnostics } from '../feedback/diagnostics.mjs'
import { listFeedback, submitFeedback } from '../feedback/client.mjs'
import { SIDEPASS_BASE_URL, SIDEPASS_ENTRY_ID } from '../models/sidepass.mjs'
import { passHeaders } from '../models/sidepass-account.mjs'
import { internalNow } from '../main/internal.mjs'
import { modelFiles } from '../models/files.mjs'
import { appRoot, dataPaths } from '../paths.mjs'
import { abilitiesPaths, abilitiesView as buildAbilitiesView, abilityCounts } from './abilities.mjs'

// 截图每张最多 2 MB
const SHOT_MAX_BYTES = 2 * 1024 * 1024

// log：设置窗那份日志；device()：本机编号；modelKeyring()：钥匙串；searchOn()：联网搜索现在用不用得了
export function registerFeedbackIpc({ log = () => {}, device, modelKeyring, searchOn = () => false }) {
  // ───── 问题反馈和诊断信息─────
  // 诊断信息只有版本、类别和次数（字段见 app/feedback/diagnostics.mjs，隐私声明第三条）。
  // 「诊断信息详情」里看到的那一份留在这里（连同收的时间）：页面说看过、又是 10 分钟内收的，
  // 提交时发的就是这一份，一字不差（页面不传原文过来）；别的情况现收一份（diagChoice）
  let shownDiag = null
  async function diagText({ skipNet = false } = {}) {
    const paths = dataPaths()
    let free = Infinity
    try { const s = statfsSync(appRoot()); free = Number(s.bavail) * Number(s.bsize) } catch { /* 量不到就当够 */ }
    const obj = await collectDiagnostics({
      version: app.getVersion(),
      os: { release: release().slice(0, 32), arch: process.arch },
      totalMemBytes: totalmem(),
      freeDiskBytes: free,
      paths: { usage: paths.usage, counts: paths.counts, taskLog: paths.taskLog, newsLog: paths.newsLog, petLog: paths.petLog, settingsLog: paths.settingsLog, model: modelFiles().catalog, mcp: abilitiesPaths().mcpFile },
      abilities: (() => { try { return abilityCounts(buildAbilitiesView(abilitiesPaths())) } catch { return {} } })(),
      searchOn: searchOn() === true,
      skipNet,
      // 系统设没设代理：Chromium 解析出来不是直连就算设了
      proxy: async () => !/^DIRECT/i.test(String(await session.defaultSession.resolveProxy(SIDEPASS_BASE_URL)).trim()),
    })
    return diagnosticsText(obj)
  }
  const passKey = () => {
    try {
      const ring = modelKeyring()
      return ring.has(SIDEPASS_ENTRY_ID) ? String(ring.read(SIDEPASS_ENTRY_ID) || '') : ''
    } catch {
      return ''
    }
  }
  const passCall = () => ({ base: SIDEPASS_BASE_URL, key: passKey(), headers: passHeaders({ device: device(), version: app.getVersion(), internal: internalNow() }) })
  // 截图只认这次从选图框里选的那几张（页面传别的路径不读）
  const pickedShots = new Set()
  const shotType = (bytes) => {
    if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
    if (bytes.length > 7 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
    if (bytes.length > 11 && bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp'
    return ''
  }
  ipcMain.handle('settings:feedback-diag', async () => {
    shownDiag = { text: await diagText(), at: Date.now() }
    return { text: shownDiag.text }
  })
  ipcMain.handle('settings:feedback-pick', async (event, room) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const back = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], filters: [{ name: t('feedback.addShot'), extensions: ['png', 'jpg', 'jpeg', 'webp'] }] })
    if (back.canceled) return { files: [] }
    const files = []
    let kind = ''
    const take = Math.max(0, Math.min(3, Number(room) || 0))
    // 选多了只收得下剩的那几张：告诉页面一声（页面说「最多 3 张」）
    const more = back.filePaths.length > take
    for (const path of back.filePaths.slice(0, take)) {
      // 先看大小再读：选到几百 MB 的图，整个读进内存会卡住主进程
      let size
      try { size = statSync(path).size } catch { kind = 'bad_image'; continue }
      if (size > SHOT_MAX_BYTES) { kind = 'too_big'; continue }
      let bytes
      try { bytes = readFileSync(path) } catch { kind = 'bad_image'; continue }
      const type = shotType(bytes)
      if (!type) { kind = 'bad_image'; continue }
      if (bytes.length > SHOT_MAX_BYTES) { kind = 'too_big'; continue }
      pickedShots.add(path)
      files.push({ path, name: basename(path), thumb: `data:${type};base64,${bytes.toString('base64')}` })
    }
    return { files, ...(kind ? { kind } : {}), ...(more ? { more: true } : {}) }
  })
  ipcMain.handle('settings:feedback-submit', async (_event, form) => {
    const call = passCall()
    if (!call.key) return { ok: false, kind: 'auth' }
    const text = String(form?.text || '').trim()
    if (!text) return { ok: false, kind: 'empty' }
    const images = []
    for (const path of (Array.isArray(form?.shots) ? form.shots : []).slice(0, 3)) {
      if (!pickedShots.has(path)) return { ok: false, kind: 'bad_image' }
      let bytes
      try { bytes = readFileSync(path) } catch { return { ok: false, kind: 'bad_image' } }
      const type = shotType(bytes)
      if (!type) return { ok: false, kind: 'bad_image' }
      images.push({ bytes, type })
    }
    // 附带诊断信息：点开看过「诊断信息详情」、那份是 10 分钟内收的就发那一份；别的勾了的情况现收一份
    let diagnostics = null
    const pick = diagChoice(form?.diag, shownDiag, Date.now())
    if (pick !== 'none') {
      try { diagnostics = JSON.parse(pick === 'shown' ? shownDiag.text : await diagText()) } catch { diagnostics = null }
    }
    const back = await submitFeedback({ ...call, text, images, diagnostics, client: app.getVersion() })
    if (!back.ok) { log('feedback-failed', { kind: back.kind, status: back.status || 0 }); return { ok: false, kind: back.kind } }
    shownDiag = null
    return { ok: true, list: back.list }
  })
  ipcMain.handle('settings:feedback-list', async () => {
    const call = passCall()
    if (!call.key) return { ok: false, kind: 'auth' }
    const back = await listFeedback(call)
    return back.ok ? { ok: true, list: back.list } : { ok: false, kind: back.kind }
  })
  // 「关于」页导出诊断信息：存到桌面，全程不连服务器（没登录也能用）
  ipcMain.handle('settings:diag-export', async () => {
    try {
      const file = exportDiagnostics({ dir: app.getPath('desktop'), text: await diagText({ skipNet: true }) })
      log('diag-exported', {})
      return { ok: true, name: basename(file) }
    } catch {
      log('diag-export-failed', {})
      return { ok: false }
    }
  })
}
