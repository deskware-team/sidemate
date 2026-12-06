// 发版签名：环境变量 SIDEMATE_SIGN_SHA1 给了证书指纹（40 位十六进制）才签，平时打包和 CI 都不签。
// 证书要在当前用户的证书库里（云证书的客户端登录以后会挂进来）；签名用系统装的 signtool：
// SIGNTOOL_PATH 指定，没指定就在 Windows Kits 里找版本最新的 x64 版。
// 已经有有效签名的文件（微软、Node 这些自己签过的）不动；没签名的、签名无效的（比如演练用的测试证书签的）签上。
// 用在两处：installer-assets.mjs 压 payload.7z 之前签 payload 里的；builder.config.cjs 把 signForBuilder
// 交给 electron-builder 签外层（sidemate.exe、Electron 的 dll、随包拷进去的 exe 和 node、安装包、卸载程序）。
// 发版前核对：node build/sign.cjs check <文件或目录…>，列出没有有效签名的二进制文件，有就退出码 1。
'use strict'
const { spawnSync } = require('node:child_process')
const { existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')

const TIMESTAMP = 'http://time.certum.pl'
const BINARY = /\.(exe|dll|pyd|node)$/i
const BATCH = 50
const KITS = 'C:\\Program Files (x86)\\Windows Kits\\10\\bin'

function thumbprint(env = process.env) {
  const raw = String(env.SIDEMATE_SIGN_SHA1 ?? '').replace(/\s+/g, '').toUpperCase()
  if (!raw) return null
  if (!/^[0-9A-F]{40}$/.test(raw)) throw new Error('SIDEMATE_SIGN_SHA1 要是 40 位十六进制的证书指纹')
  return raw
}

function findSignTool(env = process.env, kits = KITS) {
  if (env.SIGNTOOL_PATH) {
    if (!existsSync(env.SIGNTOOL_PATH)) throw new Error(`SIGNTOOL_PATH 指的文件不在：${env.SIGNTOOL_PATH}`)
    return env.SIGNTOOL_PATH
  }
  const versions = existsSync(kits) ? readdirSync(kits).filter((name) => /^\d+(\.\d+){3}$/.test(name)) : []
  versions.sort((a, b) => {
    const x = a.split('.').map(Number)
    const y = b.split('.').map(Number)
    return x.reduce((d, n, i) => d || y[i] - n, 0)
  })
  for (const version of versions) {
    const exe = join(kits, version, 'x64', 'signtool.exe')
    if (existsSync(exe)) return exe
  }
  throw new Error('找不到 signtool.exe：装 Windows SDK，或者用 SIGNTOOL_PATH 指定')
}

// 一个文件或一个目录下所有的 exe / dll / pyd / node
function binaries(path) {
  if (!statSync(path).isDirectory()) return BINARY.test(path) ? [path] : []
  return readdirSync(path).flatMap((name) => binaries(join(path, name)))
}

function signArgs(thumb, files) {
  return ['sign', '/sha1', thumb, '/fd', 'sha256', '/tr', TIMESTAMP, '/td', 'sha256', ...files]
}

// 每个文件现在的签名：一次 PowerShell 问完。[{ path, status, signer }]，status 是 Valid / NotSigned / UnknownError…，
// signer 是签名证书的指纹（没签名是空串）。路径经文件传过去，输出按 UTF-8 读，中文文件名（卸载程序）也不乱
function signatures(files) {
  if (!files.length) return []
  const dir = mkdtempSync(join(tmpdir(), 'sm-sign-'))
  try {
    const list = join(dir, 'files.txt')
    writeFileSync(list, files.join('\n'), 'utf8')
    const script = [
      '$ErrorActionPreference = "Stop"',
      '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
      `$rows = @(Get-Content -LiteralPath '${list}' -Encoding UTF8 | Where-Object { $_ } | ForEach-Object {`,
      '  $p = [string]$_',
      '  $s = Get-AuthenticodeSignature -LiteralPath $p',
      '  [pscustomobject]@{ path = $p; status = [string]$s.Status; signer = $(if ($s.SignerCertificate) { $s.SignerCertificate.Thumbprint } else { "" }) }',
      '})',
      'ConvertTo-Json -InputObject $rows -Compress',
    ].join('\n')
    // 不带 PSModulePath：从 PowerShell 7 里起的时候它指着 7 的模块，Windows PowerShell 5.1 加载不了自己的 Get-AuthenticodeSignature
    const env = { ...process.env, PSModulePath: undefined }
    const run = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024 })
    if (run.status !== 0) throw new Error(`查签名失败：${run.stderr || run.stdout}`)
    const rows = JSON.parse(run.stdout.trim() || '[]')
    return Array.isArray(rows) ? rows : [rows]
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// 分批签；时间戳服务偶尔超时，一批最多试三次
function signFiles(files, thumb, signtool) {
  for (let at = 0; at < files.length; at += BATCH) {
    const batch = files.slice(at, at + BATCH)
    let run = null
    for (let tries = 0; tries < 3; tries += 1) {
      run = spawnSync(signtool, signArgs(thumb, batch), { stdio: 'inherit' })
      if (run.status === 0) break
    }
    if (run.status !== 0) throw new Error(`signtool 签名失败（退出码 ${run.status}）`)
  }
}

// 签 paths（文件或目录）里没有有效签名的二进制文件。没给证书指纹就什么都不做，返回 null
function signUnsigned(paths, env = process.env) {
  const thumb = thumbprint(env)
  if (!thumb) return null
  const todo = signatures(paths.flatMap(binaries)).filter((one) => one.status !== 'Valid').map((one) => one.path)
  signFiles(todo, thumb, findSignTool(env))
  return todo
}

// electron-builder 的 signtoolOptions.sign：它每签一个文件调一次
async function signForBuilder(configuration) {
  signUnsigned([configuration.path])
}

// 发版前核对：没有有效签名的二进制文件。allowUntrusted 时只要求签了名（演练用测试证书，系统不信它）
function check(paths, { allowUntrusted = false } = {}) {
  const rows = signatures(paths.flatMap(binaries))
  const bad = rows.filter((one) => (allowUntrusted ? !one.signer : one.status !== 'Valid'))
  return { rows, bad }
}

module.exports = { TIMESTAMP, thumbprint, findSignTool, binaries, signArgs, signatures, signUnsigned, signForBuilder, check }

if (require.main === module) {
  const [cmd, ...rest] = process.argv.slice(2)
  if (cmd !== 'check' || !rest.length) {
    console.error('用法：node build/sign.cjs check [--untrusted-ok] <文件或目录…>')
    process.exit(2)
  }
  const allowUntrusted = rest.includes('--untrusted-ok')
  const { rows, bad } = check(rest.filter((one) => one !== '--untrusted-ok'), { allowUntrusted })
  const count = {}
  for (const one of rows) count[one.status] = (count[one.status] || 0) + 1
  console.log(`${rows.length} 个二进制文件：${Object.entries(count).map(([k, v]) => `${k} ${v}`).join('，')}`)
  for (const one of bad) console.log(`没签上：${one.status}  ${one.path}`)
  process.exit(bad.length ? 1 : 0)
}
