// 「关于」页里「开机时自动打开桌伴」那一行、检查更新那张卡：摆开关、收点击、跟主进程说话。
// 界面代码跑在渲染进程里，这里不碰 electron；主进程那边的开关状态由 IPC 递过来。
import { t } from '../copy/copy.mjs'
import { dayText } from './day.mjs'

// 当前这一行的动作：重画的时候换掉，监听器还是那一个
let current = { onToggle: null }

export function renderLoginItem(state, handlers = {}) {
  const safe = state && typeof state === 'object' ? state : {}
  const input = document.querySelector('#login-item-input')
  if (!input) return null
  // 显示的状态是主进程那边给的（系统里实际的状态）
  input.checked = safe.open === true
  current.onToggle = typeof handlers.onToggle === 'function' ? handlers.onToggle : null
  // 整行是那个勾选框的标签：点标题、点提示都落到勾选框上，勾选框变了才往外说一声。
  // 监听器只挂一次，重画这一行不会变成点一下切两次。
  if (input.getAttribute('data-wired') !== '1') {
    input.setAttribute('data-wired', '1')
    input.addEventListener('change', () => {
      if (typeof current.onToggle === 'function') current.onToggle(input.checked)
    })
  }
  return input
}

// 「关于」页检查更新那张卡：view 是主进程 settings:update 回的那份
//（version、auto、latest、newer、must、lastAt、failed）；handlers：onAuto(on)、onCheck()、onGet()
// 同一张卡里还有「分享统计数据」：view.share，拨了走 onShare(on)
// view.dl：安装包下成什么样（app/main/updater.mjs：phase idle / downloading / ready / failed、version、percent）；
// 下好了按钮变「安装更新」，走 onInstall()
let updateNow = { onAuto: null, onCheck: null, onGet: null, onShare: null, onInstall: null }
export function renderUpdate(view, handlers = {}, { checking = false } = {}) {
  const v = view && typeof view === 'object' ? view : {}
  const input = document.querySelector('#update-input')
  const row = document.querySelector('#update-row')
  const share = document.querySelector('#share-input')
  if (!input || !row) return
  updateNow = { onAuto: handlers.onAuto || null, onCheck: handlers.onCheck || null, onGet: handlers.onGet || null, onShare: handlers.onShare || null, onInstall: handlers.onInstall || null }
  input.checked = v.auto !== false
  if (share && typeof v.share === 'boolean') share.checked = v.share
  const status = document.querySelector('#update-status')
  const notes = document.querySelector('#update-notes')
  const get = document.querySelector('#update-get')
  const check = document.querySelector('#update-check')
  // 日子跟设置窗别处一样写（day.mjs）：「12 月 3 日 09:30 检查过」
  const when = (ms) => { const d = new Date(ms); const two = (n) => String(n).padStart(2, '0'); return { date: dayText(ms), time: `${two(d.getHours())}:${two(d.getMinutes())}` } }
  row.classList.toggle('newer', v.newer === true && v.must !== true)
  row.classList.toggle('must', v.must === true)
  // 安装包（0.5.2 起自动下）：只认这一版的
  const dl = v.newer && v.dl && v.dl.version === v.latest?.version ? v.dl : null
  const phase = dl?.phase || ''
  if (checking) status.textContent = t('aboutPage.updateChecking')
  else if (phase === 'ready') status.textContent = t('aboutPage.updateReady', { version: dl.version })
  else if (phase === 'downloading') status.textContent = t('aboutPage.updateDownloading', { version: dl.version, percent: dl.percent || 0 })
  else if (phase === 'failed') status.textContent = t('aboutPage.updateDownloadFailed', { version: dl.version })
  else if (v.must) status.textContent = t('aboutPage.updateMust', { version: v.latest.version })
  else if (v.newer) status.textContent = t('aboutPage.updateNewer', { version: v.latest.version })
  else if (v.failed) status.textContent = t('aboutPage.updateFailed')
  else if (v.lastAt) status.textContent = `${t('aboutPage.updateLatest')} · ${t('aboutPage.updateChecked', when(v.lastAt))}`
  else status.textContent = t('aboutPage.updateNever')
  notes.textContent = !checking && v.newer && v.latest?.notes ? v.latest.notes : ''
  // 那个按钮：下好了是「安装更新」；在下的时候不出；自动下不了（没给安装包、没下成）还是「去官网下载」
  get.textContent = t(phase === 'ready' ? 'aboutPage.updateInstall' : 'aboutPage.updateGet')
  get.dataset.act = phase === 'ready' ? 'install' : 'get'
  get.hidden = checking || v.newer !== true || phase === 'downloading'
  check.disabled = checking || phase === 'downloading'
  if (input.getAttribute('data-wired') !== '1') {
    input.setAttribute('data-wired', '1')
    input.addEventListener('change', () => updateNow.onAuto?.(input.checked))
    share?.addEventListener('change', () => updateNow.onShare?.(share.checked))
    check.addEventListener('click', () => updateNow.onCheck?.())
    get.addEventListener('click', () => (get.dataset.act === 'install' ? updateNow.onInstall?.() : updateNow.onGet?.()))
  }
}
