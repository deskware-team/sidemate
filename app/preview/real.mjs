// 预览窗的路径按真实路径再核一遍（只给主进程用：引 node:，页面那边不许引）。
// 字面上在任务文件夹里还不够：received 换成指到别处的目录链接（mklink /J）、或者文件本身是指到别处的链接时，
// 真实路径落在任务文件夹外面，一律拒绝。对话记录里那几份用户原文件（名单 extra）本来就在任务文件夹外，
// 照原来的精确匹配，不按真实路径核。
// realpath 用异步的：同步的碰上掉线的网络盘会把整个主进程卡住。

import { realpath } from 'node:fs/promises'
import { isBotOwn, listChecked, originalsOfAsync } from './list.mjs'
import { allowedPath, mdImageInside, sortGroups } from './model.mjs'

// 任务文件夹和这个路径的真实路径；有一个拿不到（不在了、没权限）就是 null
async function realOf(taskFolder, path) {
  try {
    return await Promise.all([realpath(String(taskFolder)), realpath(String(path))])
  } catch {
    return null
  }
}

// 左栏列的、能看能打开的（show / pages / open / reveal / save-as）：
// 名单里的用户原文件精确匹配就算；任务文件夹里的（根上、received 里）真实路径也得落在任务文件夹里同样的位置
export async function allowedReal(taskFolder, path, extra = []) {
  if (allowedPath('', path, extra)) return true
  if (!allowedPath(taskFolder, path)) return false
  // bot 自己的规矩、名片、记忆：锁给 bot 的，不给看（./list.mjs 的 isBotOwn）
  if (isBotOwn(taskFolder, path)) return false
  const real = await realOf(taskFolder, path)
  return real !== null && allowedPath(real[0], real[1])
}

// 预览窗左栏那两组（打开文件夹时挑哪一份也用这一份）：跟 ./list.mjs 的 listChecked 一样
// （全是异步的文件系统调用；指回的原文件在不在异步查，不在的标 missing），
// 再把真实路径落在任务文件夹外面的去掉（列了也看不了、打不开）；成品按时间倒序
export async function listViewable(folder) {
  const [groups, extra] = await Promise.all([listChecked(folder), originalsOfAsync(folder)])
  const keep = async (list) => {
    const ok = await Promise.all(list.map((one) => allowedReal(folder, one.path, extra)))
    return list.filter((_one, at) => ok[at])
  }
  return sortGroups({ done: await keep(groups.done), material: await keep(groups.material) })
}

// md 里的本地图片：任务文件夹里任意深度的图片（mdImageInside），真实路径也得在里面（子文件夹换成指到别处的链接也不行）。
// 放行给真实路径，不放行给 ''
export async function mdImageReal(taskFolder, path) {
  if (!mdImageInside(taskFolder, path)) return ''
  const real = await realOf(taskFolder, path)
  return real !== null && mdImageInside(real[0], real[1]) ? real[1] : ''
}
