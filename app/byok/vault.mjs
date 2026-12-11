// 设置文件（settings.json）记六件事：小岛开场放过没有、开机时自动打开桌伴（openAtLogin）、
// 字号和小岛大小两档显示偏好（fontScale / islandScale，档位表在 app/main/zoom.mjs）、分享统计数据（shareStats，
// 关了又打开时另记从哪天开始分享 shareSince）、自动检查更新（checkUpdates，默认开）。
// 钥匙不在这里，在 app/models/keys.mjs 的钥匙串（密文存在 model.json / mcp.json 里）。
// 文件放在程序数据目录 data\ 下，路径从 app/paths.mjs 拿。
//
// 0.5 起隐私那三项（shareStats、shareSince、checkUpdates）以旁边的 privacy.json 为准：
// 0.4.3 只认它自己那几个键、改字号就整份重写 settings.json，把这三项冲掉——装回 0.4.3 再回来，
// 「不分享」「不检查更新」会悄悄变回开。settings.json 里照旧也写一份，装回 0.4.x 的人看得到自己选过什么。
// 没有 privacy.json（刚从 0.4 升上来）就读 settings.json 里的。
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { appPaths } from '../paths.mjs'
import { dayOf } from '../usage/counts.mjs'

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

// 设置文件读成一份：没有、坏了都当空的
function readSettingsFile(path) {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

// 隐私那三项放哪：跟 settings.json 同一个文件夹
export const privacyPathOf = (settingsPath) => join(dirname(settingsPath), 'privacy.json')

// 隐私那三项：有 privacy.json 读它，没有读 settings.json
function readPrivacy(settingsPath) {
  const file = privacyPathOf(settingsPath)
  return existsSync(file) ? readSettingsFile(file) : readSettingsFile(settingsPath)
}

// 从哪天开始分享（北京时间 YYYY-MM-DD）：关了又打开过、现在开着才有；
// 没有（一直开着的老用户、关着的）回 ''，照旧发最近 7 天。每天同步（app/main/daily-sync.mjs）按设置文件的路径问这一句
export function shareSinceIn(path) {
  const s = readPrivacy(path)
  return s.shareStats !== false && typeof s.shareSince === 'string' && DAY_RE.test(s.shareSince) ? s.shareSince : ''
}

export function createVault({ root }) {
  const settingsPath = appPaths(root).settings

  function readSettings() {
    return readSettingsFile(settingsPath)
  }

  function writeSettings(patch) {
    mkdirSync(dirname(settingsPath), { recursive: true })
    // 一项一项认：写一项不冲掉别的，别的不写也不删文件
    const current = readSettings()
    const privacy = readPrivacy(settingsPath)
    const body = {}
    if (current.introPlayed === true || patch.introPlayed === true) body.introPlayed = true
    const open = patch.openAtLogin !== undefined ? patch.openAtLogin : current.openAtLogin
    if (typeof open === 'boolean') body.openAtLogin = open
    // 隐私那三项：现值以 privacy.json 为准（见文件开头）
    const kept = {}
    // 分享统计数据：默认开（写在《隐私与使用说明》第四条）；只有用户自己关掉才记 false
    const share = patch.shareStats !== undefined ? patch.shareStats : privacy.shareStats
    if (share === false) kept.shareStats = false
    // 从哪天开始分享（北京时间 YYYY-MM-DD）：开着才留，关掉就不留（再打开时重记）
    const since = patch.shareSince !== undefined ? patch.shareSince : privacy.shareSince
    if (share !== false && typeof since === 'string' && DAY_RE.test(since)) kept.shareSince = since
    // 自动检查更新：默认开；只有用户关掉才记 false
    const check = patch.checkUpdates !== undefined ? patch.checkUpdates : privacy.checkUpdates
    if (check === false) kept.checkUpdates = false
    Object.assign(body, kept)
    for (const key of ['fontScale', 'islandScale']) {
      const value = patch[key] !== undefined ? patch[key] : current[key]
      if (typeof value === 'number' && Number.isFinite(value)) body[key] = value
    }
    // 叫出任务窗的全局快捷键（0.5.1，app/main/hotkey.mjs）：没这一项 = 默认那个；空串 = 用户关掉了
    const hotkey = patch.hotkey !== undefined ? patch.hotkey : current.hotkey
    if (typeof hotkey === 'string') body.hotkey = hotkey
    // 先写 privacy.json（以它为准），再写 settings.json（给装回 0.4.x 的看）
    writeJson(privacyPathOf(settingsPath), kept)
    writeFileSync(settingsPath, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600 })
  }

  // 先写临时文件再改名：写一半断电不留半个文件
  function writeJson(path, value) {
    const tmp = `${path}.tmp`
    writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
    renameSync(tmp, path)
  }

  return {
    root,
    introPlayed() {
      return readSettings().introPlayed === true
    },
    markIntro() {
      writeSettings({ introPlayed: true })
    },
    // 开机时自动打开桌伴：没这一项 = 默认开（返回 undefined 表示还没记过）
    openAtLogin() {
      const value = readSettings().openAtLogin
      return typeof value === 'boolean' ? value : undefined
    },
    setOpenAtLogin(value) {
      writeSettings({ openAtLogin: value === true })
    },
    // 显示偏好：字号和小岛大小两档。这里只存取原值，档位认不认在 app/main/zoom.mjs 那边判
    fontScale() {
      return readSettings().fontScale
    },
    setFontScale(value) {
      writeSettings({ fontScale: value })
    },
    islandScale() {
      return readSettings().islandScale
    },
    setIslandScale(value) {
      writeSettings({ islandScale: value })
    },
    // 全局快捷键：没记过回 undefined（用默认），记过就是那个组合键（空串是关掉了）
    hotkey() {
      const value = readSettings().hotkey
      return typeof value === 'string' ? value : undefined
    },
    setHotkey(value) {
      writeSettings({ hotkey: typeof value === 'string' ? value : '' })
    },
    // 分享统计数据（「关于」页那个开关，跟自动检查更新在一张卡里）：默认开
    shareStats() {
      return readPrivacy(settingsPath).shareStats !== false
    },
    // 关着变开：记下这一天（北京时间），每天同步只发这天及以后的用量和次数，关着那些天的不补发。
    // 本来就开着的再点一次开：不动原来那天
    setShareStats(value, at = Date.now()) {
      const on = value !== false
      const since = on && readPrivacy(settingsPath).shareStats === false ? dayOf(at) : undefined
      writeSettings({ shareStats: on, shareSince: since })
    },
    // 从哪天开始分享：关了又打开过的才有；没有回 ''
    shareSince() {
      return shareSinceIn(settingsPath)
    },
    // 自动检查更新（「关于」页那个开关）：默认开
    checkUpdates() {
      return readPrivacy(settingsPath).checkUpdates !== false
    },
    setCheckUpdates(value) {
      writeSettings({ checkUpdates: value !== false })
    },
  }
}
