// 建 GitHub Release（本机跑）。安装包要用云证书签名（见 sign.cjs），云证书登录要手机上的动态码，
// 签名只能在本机做，所以 Release 不再由公开仓的流水线建：本机打好包、签好名以后跑这个。
// 用法：node build/release.mjs <owner/repo> <安装包>
// 先核对：安装包文件名里的版本跟 package.json 对得上、发版说明在、安装包有有效签名；
// 再在安装包旁边写 sha256 文件（只写文件名，下载后在同一个目录里 sha256sum -c 能验），
// 照发版说明建 Release，tag 打在 main 最新一次提交上。
// 预览版（版本号带 -，比如 0.4.3-beta.1）用正式版那份说明、建成 prerelease，正文头上说一句是预览版。
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { check } from './sign.cjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

// Release 正文：说明第一行「# 桌伴 x.y.z」跟标题重复，去掉它和紧跟的空行；预览版头上加一段
export function releaseBody(version, notes) {
  const base = version.split('-')[0]
  const lines = notes.replace(/\r\n/g, '\n').split('\n')
  if (lines[0]?.startsWith('# ')) lines.shift()
  while (lines.length && !lines[0].trim()) lines.shift()
  const head = version === base ? '' : `> 这是 ${base} 的预览版（${version}），给愿意先试的人用，可能还有问题；正式版发布前还会改。\n> This is a preview of ${base} (${version}) for early testers. It may still have problems and will change before the final release.\n\n`
  return head + lines.join('\n')
}

function main(repo, installer) {
  const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
  if (basename(installer) !== `sidemate-setup-${version}.exe`) throw new Error(`安装包 ${basename(installer)} 跟 package.json 的版本 ${version} 对不上`)
  const notes = join(root, 'docs', `release-${version.split('-')[0]}.md`)
  if (!existsSync(notes)) throw new Error(`没有发版说明：${notes}`)
  const { bad } = check([installer])
  if (bad.length) throw new Error(`安装包没有有效签名：${bad[0].status}`)
  const sum = `${installer}.sha256`
  writeFileSync(sum, `${createHash('sha256').update(readFileSync(installer)).digest('hex')}  ${basename(installer)}\n`)
  const body = join(dirname(installer), 'release-notes.md')
  writeFileSync(body, releaseBody(version, readFileSync(notes, 'utf8')))
  const args = ['release', 'create', `v${version}`, '--repo', repo, '--target', 'main', '--title', `桌伴 ${version}`, '--notes-file', body, installer, sum]
  if (version.includes('-')) args.splice(args.indexOf('--notes-file'), 0, '--prerelease')
  const run = spawnSync('gh', args, { stdio: 'inherit' })
  if (run.status !== 0) throw new Error(`gh release create 失败（${run.status}）`)
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1] ?? '')).href) {
  const [repo, installer] = process.argv.slice(2)
  if (!repo || !installer) {
    console.error('用法：node build/release.mjs <owner/repo> <安装包>')
    process.exit(2)
  }
  main(repo, resolve(installer))
}
