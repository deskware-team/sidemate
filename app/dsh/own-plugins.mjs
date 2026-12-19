// 桌伴自己的几个 dsh 小插件：起进程前写到用户目录下的 patches/，每个配一行补丁（--patch）。
// 从 ./index.mjs 拆出来：那边只管把这里给的补丁文件挂上。
// 写不动的插件就不挂（这一轮少那一样，照常跑）；挂上了起不来就是程序崩溃（Si301），不偷偷去掉重起。
//   插话（steer）：干活中插一句；
//   重试播报（retry）：dsh 自己重试时报种类、次数、等几秒；
//   逐字流（stream）：回答一个字一个字冒；
//   bot 范围（bot-scope）：bot 只能写自己的文件夹和共用的 USER.md（不然每记一件关于用户的事都要点「允许」），
//   读只读给了的地方（0.5.2 起）；
//   浏览器工具闸（browser-guard）：拒危险的浏览器工具、人接管时等着。没挂上就不给 bot 浏览器工具（见 browserGuardReady）。

import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { retryPolicyYaml } from './models.mjs'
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
// steerConfig：插话插件用哪条线路、哪个模型；
// readGate：读闸要的（appRoots 安装目录里伙伴要读的、tempRoot dsh 的临时目录；没给就退回数据根下的常规位置），
// 都交给 bot 范围插件的 config；用户中途改的那两样（给的文件夹、检索范围）插件每次判断时自己现读
export function writeOwnPlugins({ home, payloadRoot, steerConfig, readGate = {}, retryPolicy = null }) {
  const steer = writeSteerPlugin({ home, payloadRoot, config: steerConfig })
  const retry = writeRetryPlugin({ home })
  const stream = writeStreamPlugin({ home })
  const scope = writeBotScopePlugin({
    home,
    sidemateRoot: home,
    appRoots: Array.isArray(readGate.appRoots) ? readGate.appRoots : [],
    findScopesFile: typeof readGate.findScopesFile === 'string' && readGate.findScopesFile !== '' ? readGate.findScopesFile : join(home, 'ability.json'),
    tempRoot: String(readGate.tempRoot || ''),
  })
  const guard = writeBrowserGuardPlugin({ home, takeoverDir: takeoverDir(home) })
  const patches = []
  if (steer) patches.push(writeOne(home, 'sidemate-steer.patch.yml', steer.patchText))
  if (retry) patches.push(writeOne(home, 'sidemate-retry.patch.yml', retry.patchText))
  if (stream) patches.push(writeOne(home, 'sidemate-stream.patch.yml', stream.patchText))
  if (scope) patches.push(writeOne(home, 'sidemate-bot-scope.patch.yml', scope.patchText))
  if (guard) patches.push(writeOne(home, 'sidemate-browser-guard.patch.yml', guard.patchText))
  // 这一轮要的重试策略（给等不起默认那 5 次重试的场合用）：也是一份补丁，只影响这一轮的这个进程。
  // 写不动就不挂：这一轮照 dsh 的默认重试（慢一点，对错不受影响）。
  const policyText = retryPolicyYaml(retryPolicy)
  if (policyText) {
    try {
      patches.push(writeOne(home, 'sidemate-retry-policy.patch.yml', policyText))
    } catch {
      // 写不动：这一轮照 dsh 的默认重试
    }
  }
  guarded = Boolean(guard)
  return { steer, retry, patches }
}
