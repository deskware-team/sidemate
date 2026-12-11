// 开工前先算清楚这一轮用哪个模型，再并上能力（技能开关、外部工具服务）：能力的补丁排在模型补丁后面，钥匙进子进程环境变量。
// 通行证退出了、默认被换回没填密钥的 DeepSeek：横幅改说通行证退出了（./pass-out.mjs）。
// 任务窗的每一轮、bot 例行到点那一段都用它。从 ./shell.mjs 拆出来，只给主进程用。

import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { abilitiesForTask, abilityFiles, withAbilities } from '../abilities/launch.mjs'
import { loadCatalog } from '../models/catalog.mjs'
import { modelFiles } from '../models/files.mjs'
import { resolveModel } from '../models/resolve.mjs'
import { openKeyring } from '../models/system-crypto.mjs'
import { appRoot, dataPaths } from '../paths.mjs'
import { passOut, usedPassIn } from './pass-out.mjs'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

export function pickModel(choice, { log = () => {} } = {}) {
  const keyring = openKeyring()
  const files = modelFiles()
  const picked = passOut(resolveModel({ choice: choice ?? null, files, keyring }), { choice, catalog: () => loadCatalog(files.catalog), usedPass: () => usedPassIn(dataPaths().dir) })
  return withAbilities(picked, abilitiesForTask({
    files: abilityFiles({ repo, deskRoot: appRoot() }),
    keyring,
    log,
    // 有没有 DeepSeek 的钥匙：有才挂联网搜索（没钥匙挂着只会报错）
    hasSearchKey: typeof picked?.apiKey === 'string' && picked.apiKey !== '',
  }))
}
