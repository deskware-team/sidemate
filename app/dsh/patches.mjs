// 起 dsh 时叠上去的那几份补丁（--patch，按这个顺序）。从 ./index.mjs 拆出来，那边原样转出 patchFiles。

import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))

const NAMES = [
  'office.patch.yml',
  'skill.patch.yml',
  // 技能目录不在这里定：--patch 比全局配置后叠、整块 config 换掉，原来这份把「能力」页按开关写的技能目录整个盖了
  // （推荐的画图技能从没挂上、关掉的技能照样在）。技能目录只由全局配置写（app/abilities/skills.mjs 的 skillsPatchYaml）；
  // 那份没写上时 dsh 照 DSH_AGENTS_HOME 环境变量找 agents 目录，用户的 ~/.agents 照样进不来
  'title.patch.yml',
  'rules.patch.yml',
  'present.patch.yml',
  'cache.patch.yml',
  'safety.patch.yml',
  'privacy.patch.yml',
  // 一个 bot 一个文件夹：dsh 读 bot 的几份文件和共用的 USER.md（app/bots）
  'bots.patch.yml',
]

export function patchFiles() {
  return NAMES.map((name) => join(here, name))
}
