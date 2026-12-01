// 设置文件（settings.json）记六件事：小岛开场放过没有、开机时自动打开桌伴（openAtLogin）、
// 字号和小岛大小两档显示偏好（fontScale / islandScale，档位表在 app/main/zoom.mjs）、分享统计数据（shareStats，
// 关了又打开时另记从哪天开始分享 shareSince）、自动检查更新（checkUpdates，默认开）。
// 钥匙不在这里，在 app/models/keys.mjs 的钥匙串（密文存在 model.json / mcp.json 里）。
// 文件放在程序数据目录 data\ 下，路径从 app/paths.mjs 拿。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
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

// 从哪天开始分享（北京时间 YYYY-MM-DD）：关了又打开过、现在开着才有；
// 没有（一直开着的老用户、关着的）回 ''，照旧发最近 7 天。每天同步（app/main/daily-sync.mjs）按设置文件的路径问这一句
export function shareSinceIn(path) {
  const s = readSettingsFile(path)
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
    const body = {}
    if (current.introPlayed === true || patch.introPlayed === true) body.introPlayed = true
    const open = patch.openAtLogin !== undefined ? patch.openAtLogin : current.openAtLogin
    if (typeof open === 'boolean') body.openAtLogin = open
    // 分享统计数据：默认开（写在《隐私与使用说明》第四条）；只有用户自己关掉才记 false
    const share = patch.shareStats !== undefined ? patch.shareStats : current.shareStats
    if (share === false) body.shareStats = false
    // 从哪天开始分享（北京时间 YYYY-MM-DD）：开着才留，关掉就不留（再打开时重记）
    const since = patch.shareSince !== undefined ? patch.shareSince : current.shareSince
    if (share !== false && typeof since === 'string' && DAY_RE.test(since)) body.shareSince = since
    // 自动检查更新：默认开；只有用户关掉才记 false
    const check = patch.checkUpdates !== undefined ? patch.checkUpdates : current.checkUpdates
    if (check === false) body.checkUpdates = false
    for (const key of ['fontScale', 'islandScale']) {
      const value = patch[key] !== undefined ? patch[key] : current[key]
      if (typeof value === 'number' && Number.isFinite(value)) body[key] = value
    }
    writeFileSync(settingsPath, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600 })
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
    // 分享统计数据（「关于」页那个开关，跟自动检查更新在一张卡里）：默认开
    shareStats() {
      return readSettings().shareStats !== false
    },
    // 关着变开：记下这一天（北京时间），每天同步只发这天及以后的用量和次数，关着那些天的不补发。
    // 本来就开着的再点一次开：不动原来那天
    setShareStats(value, at = Date.now()) {
      const on = value !== false
      const since = on && readSettings().shareStats === false ? dayOf(at) : undefined
      writeSettings({ shareStats: on, shareSince: since })
    },
    // 从哪天开始分享：关了又打开过的才有；没有回 ''
    shareSince() {
      return shareSinceIn(settingsPath)
    },
    // 自动检查更新（「关于」页那个开关）：默认开
    checkUpdates() {
      return readSettings().checkUpdates !== false
    },
    setCheckUpdates(value) {
      writeSettings({ checkUpdates: value !== false })
    },
  }
}
