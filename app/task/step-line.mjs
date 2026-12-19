// 干活时那一句：把壳自己的步骤、模型调工具的过程（dsh 那头报的 search / web / prepare / read 名字 / write 名字 / tool 名字 / work，见 app/dsh/index.mjs 的 progressText）翻成状态行上的状态码 St2xx。
// 规矩：不露工具名、路径、命令；只有读用户给的文件念文件名；翻不出来的就空串。
// 纯函数，主进程和页面都能用（不引 node:）。

import { fitName } from './paths.mjs'
import { t } from '../copy/copy.mjs'

// 工具名、命令行：看见就当翻不出来（宁可只显示计时，也不把命令露出去）
const TOOL_WORD = /(^|[\s"'`(])(python3?|node|npm|npx|bash|sh|powershell|cmd|curl|wget|git|pip|dsh|libreoffice|soffice)\b/i

// 图片的后缀：看图说「查看图片中」，不念文件名
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'tif', 'tiff'])

// 脚本、代码、配置：不念名字（那是干活的东西，不是给人看的）
const CODE_EXT = new Set(['py', 'js', 'mjs', 'cjs', 'ts', 'sh', 'ps1', 'bat', 'cmd', 'json', 'yml', 'yaml', 'xml', 'html', 'css', 'sql', 'ini', 'toml'])

// 文件只写文件名：目录、盘符都去掉
function fileName(text) {
  const one = String(text || '').trim().replace(/^["'「『]|["'」』]$/g, '')
  const cut = one.split(/[\\/]/).pop() || one
  return cut.replace(/[。.…、，]+$/, '').trim()
}

// 文件后缀
function extOf(name) {
  const hit = String(name || '').match(/\.([A-Za-z0-9]+)$/)
  return hit ? hit[1].toLowerCase() : ''
}

// 该不该念这个文件名：没有后缀的（多半是工具名、技能名）和脚本、代码都不念
function sayableName(name) {
  const ext = extOf(name)
  if (!ext) return ''
  if (CODE_EXT.has(ext)) return ''
  return name
}

// 过程里提到的文件念给用户听的名字：去掉两头的引号，只留文件名
export function materialName(raw) {
  const one = String(raw || '').trim().replace(/^["'「『]|["'」』]$/g, '')
  if (!one) return ''
  return fileName(one)
}

// 读《文件名》中：名字太长中间用…（按宽度算，一个汉字算 2）
const NAME_FIT = 24

// dsh 那头报的过程 → 状态码：不带名字的几种
const PLAIN_STEP = { search: 'St204', web: 'St205', prepare: 'St206', write: 'St208', tool: 'St211', work: 'St103', convert: 'St213', render: 'St214', recalc: 'St215', present: 'St216' }

// 这一句在干什么：把过程翻成状态码那句。翻不出来返回空串（状态行照旧是上一句）。
export function stepLine(text) {
  const raw = typeof text === 'string' ? text.trim() : ''
  if (!raw) return ''
  if (TOOL_WORD.test(raw)) return ''
  const at = raw.indexOf(' ')
  const verb = at < 0 ? raw : raw.slice(0, at)
  const arg = at < 0 ? '' : raw.slice(at + 1).trim()
  // 读：只有读念文件名，写、处理都不念
  if (verb === 'read') {
    if (!arg) return t('St209')
    const mapped = materialName(arg)
    if (!mapped) return t('St210')
    const name = sayableName(mapped)
    if (!name) return t('St209')
    return IMAGE_EXT.has(extOf(name)) ? t('St212') : t('St207', { name: fitName(name, NAME_FIT) })
  }
  return PLAIN_STEP[verb] ? t(PLAIN_STEP[verb]) : ''
}
