// 桌伴自己的几个 dsh 小插件：起进程前写到用户目录下的 patches/，每个配一行补丁（--patch）。
// 从 ./index.mjs 拆出来：那边只管把这里给的补丁文件挂上。
// 写不动的插件就不挂（这一轮少那一样，照常跑）；挂上了起不来就是程序崩溃（Si301），不偷偷去掉重起。
//   插话（steer）：干活中插一句；
//   重试播报（retry）：dsh 自己重试时报种类、次数、等几秒；
//   逐字流（stream）：回答一个字一个字冒；
//   bot 范围（bot-scope）：bot 只能写自己的文件夹和共用的 USER.md（不然每记一件关于用户的事都要点「允许」）；
//   浏览器工具闸（browser-guard）：拒危险的浏览器工具、人接管时等着。没挂上就不给 bot 浏览器工具（见 browserGuardReady）。

import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeBotScopePlugin } from './bot-scope-plugin.mjs'
import { writeBrowserGuardPlugin } from './browser-guard-plugin.mjs'
import { writeRetryPlugin } from './retry-plugin.mjs'
import { writeStreamPlugin } from './stream-plugin.mjs'
import { writeSteerPlugin } from './steer-plugin.mjs'

// 人接管浏览器时的标记文件放这儿（<数据根>\browser\takeover\<会话号>，app/dsh/browser-guard-plugin.mjs 的 takeoverFlag）
export function takeoverDir(home) {
  return join(String(home ?? ''), 'browser', 'takeover')
}

// 浏览器工具闸这次起 dsh 时挂上了没有：没挂上就不给 bot 浏览器工具（app/bots/host.mjs 看它）
let guarded = false
export function browserGuardReady() {
  return guarded
}

// 补丁文字写进 <home>/patches/<名字>，返回文件路径
function writeOne(home, name, text) {
  mkdirSync(join(home, 'patches'), { recursive: true })
  const file = join(home, 'patches', name)
  writeFileSync(file, text, 'utf8')
  return file
}

// home：桌伴的数据根（%LOCALAPPDATA%\sidemate），也是 bot 范围插件认的根；
// steerConfig：插话插件用哪条线路、哪个模型
export function writeOwnPlugins({ home, payloadRoot, steerConfig }) {
  const steer = writeSteerPlugin({ home, payloadRoot, config: steerConfig })
  const retry = writeRetryPlugin({ home })
  const stream = writeStreamPlugin({ home })
  const scope = writeBotScopePlugin({ home, sidemateRoot: home })
  const guard = writeBrowserGuardPlugin({ home, takeoverDir: takeoverDir(home) })
  const patches = []
  if (steer) patches.push(writeOne(home, 'sidemate-steer.patch.yml', steer.patchText))
  if (retry) patches.push(writeOne(home, 'sidemate-retry.patch.yml', retry.patchText))
  if (stream) patches.push(writeOne(home, 'sidemate-stream.patch.yml', stream.patchText))
  if (scope) patches.push(writeOne(home, 'sidemate-bot-scope.patch.yml', scope.patchText))
  if (guard) patches.push(writeOne(home, 'sidemate-browser-guard.patch.yml', guard.patchText))
  guarded = Boolean(guard)
  return { steer, retry, patches }
}
