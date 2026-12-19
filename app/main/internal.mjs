// 这台机器是不是「内部机器」（团队自己的开发/测试机，管理台要跟真实用户分开算）。
// 三种情况算内部：
//   ① 开发环境里跑的（Electron 的 app.isPackaged 为 false）
//   ② 环境变量 SIDEMATE_INTERNAL=1（压测脚本、自动测试起桌伴时设）
//   ③ 数据根（%LOCALAPPDATA%\sidemate）里有 .internal 文件（团队自己装的正式版放一个空文件就行）
// 不是内部的一概不带标记（不发 internal: false，免得看着像有个开关）。
//
// isInternal 是纯函数：各项从参数传，方便测。
// internalNow 给主进程用：自己读 electron、进程环境变量、数据根，结果缓存一份。

import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { appRoot } from '../paths.mjs'

const nodeRequire = createRequire(import.meta.url)

// Electron 主进程里 require('electron') 拿到的是模块本身；普通 node 里拿到的是可执行文件路径。
// 拿不到就当正式版（不是开发环境），开发环境那一条靠 isPackaged 判。
function packagedFlag() {
  try {
    const mod = nodeRequire('electron')
    if (mod && typeof mod === 'object' && mod.app) return mod.app.isPackaged === true
  } catch { /* 没装 electron */ }
  return true
}

// packaged：Electron 的 app.isPackaged（false = 开发环境里跑的）
// env：进程环境变量（看 SIDEMATE_INTERNAL）
// root：数据根（%LOCALAPPDATA%\sidemate），里面有 .internal 文件也算内部
// exists：查 .internal 在不在（existsSync 那样的函数）
export function isInternal({ packaged, env = {}, root = '', exists = () => false } = {}) {
  if (packaged === false) return true
  if (String(env?.SIDEMATE_INTERNAL ?? '') === '1') return true
  return Boolean(exists(join(String(root), '.internal')))
}

let cached = null

// 现在这台算不算内部（结果缓存一份：这个判断起来之后不会变）
export function internalNow() {
  if (cached !== null) return cached
  cached = isInternal({ packaged: packagedFlag(), env: process.env, root: appRoot(), exists: existsSync })
  return cached
}
