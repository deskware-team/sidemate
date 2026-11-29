// 「关于」页的纯函数：几份文档落在哪、外链只放行哪个地址。
// 不碰 electron，node --test 直接测。

import { dirname, join } from 'node:path'
import { t } from '../copy/copy.mjs'

// 四份文档：界面上一行一个，title 是那一行的字，name 用来找文件（0.4.1 加了桌伴通行证使用须知）
export const DOCS = [
  { name: 'PRIVACY.md', title: t('aboutPage.docPrivacy') },
  { name: 'sidepass-terms.md', title: t('aboutPage.docPass') },
  { name: 'THIRD-PARTY-NOTICES.txt', title: t('aboutPage.docThirdParty') },
  { name: 'LICENSE', title: t('aboutPage.docLicense') },
]

// 源码仓库：外链只放行这一个地址。官网空着就不显示那一行。
export const SOURCE_URL = 'https://github.com/deskware-team/sidemate'
export const SITE_URL = 'https://deskware.cn/sidemate'
// 联系邮箱：「关于」页点一下复制（不用 mailto:，很多电脑没配邮件程序）
export const MAIL = 'hello@deskware.cn'

// 只认源码仓库这一个地址，别的（差一个字符、长得像的）都不放行
export function isSourceUrl(url) {
  return url === SOURCE_URL
}

// 文档落在哪：
//   桌伴通行证使用须知一直跟着 app/legal 走，开发和打包同一条路（appPath 是仓库根 / 应用目录）；
//   隐私声明和开源许可开发时在仓库根，打包后进应用目录，两种都在 appPath 下；
//   第三方组件声明开发时在仓库根，打包后被 extraFiles 放到 exe 旁边的安装目录。
export function docPath(name, { packaged = false, appPath = '', execPath = '' } = {}) {
  if (name === 'sidepass-terms.md') return join(appPath, 'app', 'legal', name)
  if (packaged && name === 'THIRD-PARTY-NOTICES.txt') return join(dirname(execPath), name)
  return join(appPath, name)
}
