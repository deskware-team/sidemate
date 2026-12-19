// read_document 工具（0.5.1）：伙伴要看 Word、PPT、Excel、PDF 里写了什么时用它，读过的同一份内容直接给存的（./doc-cache.mjs）。
// 要改文件、看排版、要图片时照旧走 office 技能。挂在信箱那个本地服务上（app/mailbox 的 addTools）。纯 node。
// 0.5.2 起带读范围闸（app/dsh/read-scope.mjs）：跟 dsh 那边的文件工具同一个口径——不在给了的地方的一律拒，
// 给了的地方（工作区、记忆、用户在「资料」里给的文件夹、检索范围、技能目录、临时目录）才读。
// 它不走 dsh 的 tools/pre-execute（是桌伴自己的本地服务），所以闸在这里判。

import { basename, dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'
import { t } from '../copy/copy.mjs'
import { readDocument } from './doc-cache.mjs'
import { botDir, botWorkDir } from '../bots/index.mjs'
import { readFolderOuts, readFolders } from '../bots/folders.mjs'
import { loadFindScopes } from './scopes.mjs'
import { appPaths, appRoot } from '../paths.mjs'
import { READ_DENY, canRead, defaultScopeDirs, peerHomes, readRoots, realPath } from '../dsh/read-scope.mjs'

// 安装目录里伙伴要读的：随包的技能目录（app/skills，从这份文件往上一层）
const BUNDLED_SKILLS = fileURLToPath(new URL('../skills', import.meta.url))

export function readTools() {
  return [{
    name: 'read_document',
    description: t('readDoc.toolDesc'),
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: t('readDoc.pathDesc') },
        offset: { type: 'integer', minimum: 0, description: t('readDoc.offsetDesc') },
      },
      required: ['path'],
    },
  }]
}

// 这个伙伴干活的地方（用户拖进来的文件在它底下的 received\ 里）
function workDirOf(root, botId) {
  try {
    return botWorkDir(root, botId)
  } catch {
    return ''
  }
}

// 这个伙伴允许读的根（每次现算：用户加了文件夹、改了检索范围，下一次调用就生效）
function rootsFor(root, botId) {
  let home = ''
  let work = ''
  try {
    home = botDir(root, botId)
    work = botWorkDir(root, botId)
  } catch {
    return [] // botId 不像样：什么也不给读
  }
  let folders = []
  try { folders = readFolders(home).map((one) => one.path) } catch { folders = [] }
  const paths = appPaths(root)
  let scopes = []
  try { scopes = loadFindScopes(paths.ability, defaultScopeDirs(homedir())) } catch { scopes = [] }
  return readRoots({
    workspace: work,
    botHome: home,
    // 共用给读的：USER.md、大家共用的规矩、桌伴说明（规矩里让伙伴直接读它）
    sharedFiles: [join(root, 'USER.md'), join(root, 'bots', 'AGENTS.md'), join(root, 'bots', 'sidemate-guide.md')],
    folders,
    findScopes: scopes,
    appRoots: [BUNDLED_SKILLS, join(root, 'skills'), join(root, 'agents')],
    tempRoot: paths.temp,
    // 别的伙伴的资料、记忆、规矩、对话记录（跟 bot-scope 插件的读闸同一套，12-16）
    peers: peerHomes(join(root, 'bots'), home),
  })
}

// 这个伙伴撤销过的（收回名单，app/bots/folders.mjs）：检索范围盖着的也扣掉——
// 撤销了桌面下的文件夹，桌面还在默认范围里，不扣的话 read_document 照样读得到
function outsFor(root, botId) {
  try { return readFolderOuts(botDir(root, botId)).map((one) => one.path) } catch { return [] }
}

// cacheDir：data\parsed；python：随包 python.exe；read 可换成假的（测试）；
// root：桌伴数据根（不给用真机的）；roots：测试直接给每个伙伴允许读的根（给了就不自己算）
export function createReadTool({ cacheDir, python, read, log = () => {}, root = '', roots = null } = {}) {
  const base = typeof root === 'string' && root !== '' ? root : appRoot()
  return {
    tools: readTools,
    async call(botId, name, args) {
      if (name !== 'read_document') return { text: t('login.noTool', { name: String(name ?? '') }), isError: true }
      const given = typeof args?.path === 'string' ? args.path.trim() : ''
      // 相对路径：按这个伙伴干活的地方算（拖进来的文件在 received\ 里，模型照相对路径找得到）
      const work = workDirOf(base, botId)
      const path = given && !isAbsolute(given) && work ? join(work, given) : given
      // 读范围闸：绝对路径才判（不是完整路径的照旧让 readDocument 报它自己的错）
      if (isAbsolute(path)) {
        const list = typeof roots === 'function' ? roots(botId) : rootsFor(base, botId)
        const bans = typeof roots === 'function' ? [] : outsFor(base, botId)
        // 给的根也换成真实路径再比：短名（8.3 那种）、目录联接这些，跟目标对不上会误拒
        const real = list.map((one) => (typeof one === 'string' && one !== '' ? realPath(one) : one))
        const target = realPath(path)
        if (!canRead(target, real, { deny: READ_DENY, exclude: bans })) {
          const folder = basename(dirname(target)) || target
          log('read-scope', { bot: botId, ok: false, folder })
          return { text: t('readDoc.denyScope', { name: folder }), isError: true }
        }
      }
      const started = Date.now()
      const got = await readDocument({ path, offset: args?.offset, cacheDir, python, ...(read ? { read } : {}) })
      log('read-document', { bot: botId, ok: got.ok, cached: got.cached === true, ms: Date.now() - started, error: got.error || '' })
      if (!got.ok) {
        const key = { badPath: 'readDoc.badPath', missing: 'readDoc.missing', unsupported: 'readDoc.unsupported', tooBig: 'readDoc.tooBig', empty: 'readDoc.emptyFile', encrypted: 'readDoc.encrypted', oldFormat: 'readDoc.oldFormat' }[got.error] || 'readDoc.failed'
        return { text: t(key, { name: basename(path) }), isError: true }
      }
      const head = t(got.cached ? 'readDoc.headCached' : 'readDoc.head', { name: basename(path), total: got.total, from: got.offset + 1, to: got.offset + got.text.length })
      const tail = got.next === null ? '' : `\n\n${t('readDoc.more', { next: got.next })}`
      return { text: `${head}\n\n${got.text || t('readDoc.empty')}${tail}` }
    },
  }
}
