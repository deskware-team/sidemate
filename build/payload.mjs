import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { inflateRawSync } from 'node:zlib'

// dsh 0.2.2-rc.5 的随包 Python 锁文件（跟 rc.3 那份一字不差）。raw.githubusercontent 偶尔连不上（connection reset），
// 拿不到就换 jsdelivr 的 GitHub 镜像，同样的内容。
const LOCK_URL = 'https://raw.githubusercontent.com/deepseek-ai/deepseek-harness/dsh-v0.2.2-rc.5/scripts/primary-runtime/lock.json'
const LOCK_MIRROR = 'https://cdn.jsdelivr.net/gh/deepseek-ai/deepseek-harness@dsh-v0.2.2-rc.5/scripts/primary-runtime/lock.json'
// 随包 node 跑 dsh。24.13.0 的 fs.rmSync 碰上带中文的路径不删也不报错，有的路径（中文后面跟着点、空格）直接把进程崩掉（0xC0000409）；
// 24.13.1 起修了，这里跟 24 最新的 LTS。
// win-x64 zip 的 sha256 钉在这里（跟 PYPDF_WHEEL 一样）：nodejs.org 的 SHASUMS256.txt 那一行、下下来的 zip 都得对上它。
// 换版本时两个一起改，build/licenses.mjs 照 NODE_VERSION 这一行认版本。
export const NODE_VERSION = '24.22.3'
export const NODE_SHA256 = 'e612af99f626ab415ea225af6bce5c971feb448cb5cae250bb1c3fa50c5f7d9f'
// 随包 Python 照 dsh 自己的锁文件整份装（Office 那几个、numpy、pandas 和它们的依赖；12-03：尽量靠 dsh）。
// 这几个 Office 包只用来核对锁文件里该有的都有
const OFFICE = ['python-docx', 'lxml', 'typing-extensions', 'python-pptx', 'pillow', 'xlsxwriter', 'openpyxl', 'et-xmlfile']

// dsh 的锁文件里没有画图库：matplotlib 和它不在锁文件里的依赖另外钉（跟 pypdf 一样校验后解进 site-packages）。
// shortcut: 只钉了 win-x64 的 wheel（matplotlib、contourpy、fonttools、kiwisolver 分平台编译），别的平台的开发包不带画图库；要在 mac/linux 上画图时再钉那几个平台的
export const PLOT_WHEELS = {
  'win-x64': [
    { name: 'matplotlib', version: '3.11.2', url: 'https://files.pythonhosted.org/packages/04/93/0d239bde12b308262265c2d98909b2f0ecad2b5deeae96241642e822e9c7/matplotlib-3.11.2-cp312-cp312-win_amd64.whl', sha256: 'c5c1c68ee401fc98271263410f0e5ce88285abacf7627132914e8adf3d70ff43' },
    { name: 'contourpy', version: '1.4.0', url: 'https://files.pythonhosted.org/packages/50/a9/dab08786bb4d77ef9a046b3c1be923be4e73c5d07d91f5a54e8ea9b09e41/contourpy-1.4.0-cp312-cp312-win_amd64.whl', sha256: '6e697d94e69f499ff6bebb899cae97a58d5d14f0e1fe9568b43a0248d2f9af8c' },
    { name: 'cycler', version: '0.12.1', url: 'https://files.pythonhosted.org/packages/e7/05/c19819d5e3d95294a6f5947fb9b9629efb316b96de511b418c53d245aae6/cycler-0.12.1-py3-none-any.whl', sha256: '85cef7cff222d8644161529808465972e51340599459b8ac3ccbac5a854e0d30' },
    { name: 'fonttools', version: '4.69.1', url: 'https://files.pythonhosted.org/packages/37/a4/c64ac8a6259a43b00e1690898d25df897cc6ccdd61b3336c49048ed7e5bc/fonttools-4.69.1-cp312-cp312-win_amd64.whl', sha256: 'fc373eed76df520e33cdc37709f0e86c2b519a54faa0e84e7d9f772ce88d063a' },
    { name: 'kiwisolver', version: '1.5.1', url: 'https://files.pythonhosted.org/packages/6e/7c/7b210498f9f92e1cd7855f260fa69ef056881087b199ee20c208f0e4189a/kiwisolver-1.5.1-cp312-cp312-win_amd64.whl', sha256: '06a6917674de9e0fe3f66f5430787f59a9f2ddb64af9b714eaec547e29ef5c19' },
    { name: 'packaging', version: '26.4', url: 'https://files.pythonhosted.org/packages/ba/7b/5504f91c9c2733f693d7759e50ede5d27119d4da7e5836c46d3b5ff81d56/packaging-26.4-py3-none-any.whl', sha256: '81383611a09c1bc0b08b76e0fd5829d7c6824c65b27a6aee339da133f4233ea2' },
    { name: 'pyparsing', version: '3.3.3', url: 'https://files.pythonhosted.org/packages/38/bb/d215ee7c73b61497b28a5503f9f53523f294fcc936762b7caf90e0c1c2b5/pyparsing-3.3.3-py3-none-any.whl', sha256: 'ece8c00a69cf01b45d0b1dedabb469c90d8caf996d4fda40f147627a122849a4' },
  ],
}

// runtime lock 里没有 pypdf：钉 6.1.1，跟 office wheel 一样校验后解进 site-packages。
export const PYPDF_WHEEL = {
  version: '6.1.1',
  url: 'https://files.pythonhosted.org/packages/07/ed/adae13756d9dabdddee483fc7712905bb5585fbf6e922b1a19aca3a29cd1/pypdf-6.1.1-py3-none-any.whl',
  sha256: '7781f99493208a37a7d4275601d883e19af24e62a525c25844d22157c2e4cde7',
}

// runtime lock 里也没有 charset-normalizer：钉 3.5.3（纯 Python 的 py3-none-any），照 pypdf 那样校验后解进 site-packages。
// 为什么带它：app/files/read_document.py 判断 txt 的编码用它（Big5 / GBK / 没 BOM 的 UTF-8），照 MarkItDown 的做法。
export const CHARSET_WHEEL = {
  version: '3.5.3',
  url: 'https://files.pythonhosted.org/packages/d2/0d/07ab8eb9b7015274353eac2add4067bde1ab1b51912bbae505392905eedd/charset_normalizer-3.5.3-py3-none-any.whl',
  sha256: '96e268b0cbda016ac519513294fcd17032264085b600abaac58b93049477e132',
}

const here = dirname(fileURLToPath(import.meta.url))
const payload = join(dirname(here), 'payload')

export function hostTarget() {
  const os = process.platform === 'win32' ? 'win' : process.platform === 'darwin' ? 'mac' : 'linux'
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64'
  return `${os}-${arch}`
}

function normPkg(name) {
  return name.toLowerCase().replaceAll('_', '-')
}

export function wheelKey(url) {
  const file = decodeURIComponent(url.split('/').pop() ?? '')
  return normPkg(file.split('-')[0])
}

export function selectWheels(lock, target) {
  const seen = new Set()
  const picked = []
  for (const wheel of [...lock.targets[target].wheels, ...lock.wheels]) {
    const key = wheelKey(wheel.url)
    if (seen.has(key)) continue
    seen.add(key)
    picked.push(wheel)
  }
  const wanted = [...OFFICE, ...Object.keys(lock.pythonPackages ?? {}).map(normPkg)]
  const missing = [...new Set(wanted)].filter(name => !seen.has(name))
  if (missing.length) throw new Error(`missing wheels: ${missing.join(', ')}`)
  return picked
}

export function runtimePackages(lock) {
  const out = { ...lock.pythonPackages }
  const names = Object.keys(out).map(normPkg)
  if (OFFICE.some(name => !names.includes(name))) throw new Error('lock is missing an office package')
  return out
}

export function bundledPackages(lock, target = hostTarget()) {
  const plot = Object.fromEntries((PLOT_WHEELS[target] ?? []).map(wheel => [wheel.name, wheel.version]))
  return { ...runtimePackages(lock), pypdf: PYPDF_WHEEL.version, 'charset-normalizer': CHARSET_WHEEL.version, ...plot }
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

// 下载：一次不成重试几次（网络偶尔会断），每次最多等五分钟，别挂死在那儿。
async function fetchBuf(url, attempt = 0) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(300_000) })
    if (!res.ok) throw new Error(`${res.status} ${url}`)
    return Buffer.from(await res.arrayBuffer())
  } catch (error) {
    if (attempt >= 4) throw new Error(`${url}: ${String(error?.message || error)}`)
    await sleep(2_000)
    return fetchBuf(url, attempt + 1)
  }
}

// 拿随包 Python 的锁文件：raw 连不上就换 jsdelivr 镜像。
async function fetchLock(url) {
  try {
    return await fetchBuf(url)
  } catch (error) {
    const mirror = LOCK_MIRROR
    try {
      return await fetchBuf(mirror)
    } catch {
      throw error
    }
  }
}

async function downloadChecked(url, sha256) {
  const buf = await fetchBuf(url)
  const got = createHash('sha256').update(buf).digest('hex')
  if (got !== sha256) throw new Error(`sha256 mismatch for ${url}`)
  return buf
}

export function unzip(buf, dest) {
  let eocd = -1
  const min = Math.max(0, buf.length - 22 - 0xffff)
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw new Error('zip: no end of central directory')
  const count = buf.readUInt16LE(eocd + 10)
  let pos = buf.readUInt32LE(eocd + 16)
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) throw new Error('zip: bad central directory')
    const method = buf.readUInt16LE(pos + 10)
    const size = buf.readUInt32LE(pos + 20)
    const nameLen = buf.readUInt16LE(pos + 28)
    const extraLen = buf.readUInt16LE(pos + 30)
    const commentLen = buf.readUInt16LE(pos + 32)
    const local = buf.readUInt32LE(pos + 42)
    const name = buf.toString('utf8', pos + 46, pos + 46 + nameLen)
    pos += 46 + nameLen + extraLen + commentLen
    if (name.includes('..')) throw new Error(`zip path ${name}`)
    const path = join(dest, name)
    if (name.endsWith('/')) { mkdirSync(path, { recursive: true }); continue }
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
    mkdirSync(dirname(path), { recursive: true })
    const data = buf.subarray(start, start + size)
    writeFileSync(path, method === 0 ? data : inflateRawSync(data))
  }
}

function run(cmd, args, cwd) {
  const child = spawnSync(cmd, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' && cmd.endsWith('.cmd') })
  if (child.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed`)
}

function stripPython(root) {
  const dropDir = new Set(['idlelib', 'tkinter', 'turtledemo', 'ensurepip', 'include', 'tcl8.6', 'tk8.6'])
  const walk = (dir) => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, ent.name)
      if (ent.isDirectory()) {
        if (dropDir.has(ent.name) || ent.name === 'pip' || ent.name.startsWith('pip-')) rmSync(path, { recursive: true, force: true })
        else walk(path)
      } else if (ent.name.startsWith('_tkinter') || ent.name.startsWith('tcl86') || ent.name.startsWith('tk86')) {
        rmSync(path, { force: true })
      }
    }
  }
  walk(root)
}

// 库自带的测试（pandas 12 MB、numpy、matplotlib 加起来约 21 MB）用不上；numpy.testing、pandas._testing 是另外的目录，不受影响
function dropTests(dir) {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue
    const path = join(dir, ent.name)
    if (ent.name === 'tests') rmSync(path, { recursive: true, force: true })
    else dropTests(path)
  }
}

function sitePackages(root, version, windows) {
  if (windows) return join(root, 'Lib', 'site-packages')
  const minor = version.split('.').slice(0, 2).join('.')
  return join(root, 'lib', `python${minor}`, 'site-packages')
}

async function preparePython(lock, target) {
  const spec = lock.targets[target]
  if (!spec) throw new Error(`unknown target ${target}`)
  const windows = target.startsWith('win-')
  const file = `cpython-${lock.pythonVersion}+${lock.pythonRelease}-${spec.pythonTarget}-install_only_stripped.tar.gz`
  const url = `https://github.com/astral-sh/python-build-standalone/releases/download/${lock.pythonRelease}/${encodeURIComponent(file)}`
  // GNU tar reads "C:\…" as a remote archive. Give it only the file name.
  const archive = `sidemate-${target}.tar.gz`
  writeFileSync(join(tmpdir(), archive), await downloadChecked(url, spec.pythonSha256))
  run('tar', ['-xzf', archive, '-C', payload], tmpdir())
  const dest = join(payload, 'python')
  stripPython(dest)
  const site = sitePackages(dest, lock.pythonVersion, windows)
  mkdirSync(site, { recursive: true })
  for (const wheel of selectWheels(lock, target)) unzip(await downloadChecked(wheel.url, wheel.sha256), site)
  unzip(await downloadChecked(PYPDF_WHEEL.url, PYPDF_WHEEL.sha256), site)
  unzip(await downloadChecked(CHARSET_WHEEL.url, CHARSET_WHEEL.sha256), site)
  for (const wheel of PLOT_WHEELS[target] ?? []) unzip(await downloadChecked(wheel.url, wheel.sha256), site)
  dropTests(site)
  const manifest = {
    desktopVersion: '0.1.0',
    platform: windows ? 'win32' : target.startsWith('linux-') ? 'linux' : 'darwin',
    arch: target.endsWith('-arm64') ? 'arm64' : 'x64',
    python: lock.pythonVersion,
    pythonPackages: bundledPackages(lock, target),
  }
  writeFileSync(join(dest, 'runtime.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  if (target === hostTarget()) {
    const bin = windows ? join(dest, 'python.exe') : join(dest, 'bin', 'python3')
    run(bin, ['-I', '-c', `import docx, pptx, openpyxl, pypdf, charset_normalizer, numpy, pandas${PLOT_WHEELS[target] ? ', matplotlib' : ''}`])
  }
}

// SHASUMS256.txt 里这个 zip 那一行的 sha256；没有、或者跟钉的对不上都不往下走
export function listedNodeSha(sums, name, pinned = NODE_SHA256) {
  const line = sums.split(/\r?\n/).find(item => item.endsWith(`  ${name}`))
  if (!line) throw new Error(`SHASUMS256.txt has no ${name}`)
  const listed = line.split(/\s+/)[0]
  if (listed !== pinned) throw new Error(`SHASUMS256.txt lists ${listed} for ${name}, pinned ${pinned}`)
  return listed
}

export async function prepareNode(target) {
  const dir = join(payload, 'node')
  mkdirSync(dir, { recursive: true })
  if (target === 'win-x64') {
    const name = `node-v${NODE_VERSION}-win-x64.zip`
    const sums = (await fetchBuf(`https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt`)).toString('utf8')
    const sha = listedNodeSha(sums, name)
    const staging = join(tmpdir(), `sidemate-node-${NODE_VERSION}`)
    rmSync(staging, { recursive: true, force: true })
    mkdirSync(staging)
    unzip(await downloadChecked(`https://nodejs.org/dist/v${NODE_VERSION}/${name}`, sha), staging)
    const unpacked = join(staging, `node-v${NODE_VERSION}-win-x64`)
    cpSync(join(unpacked, 'node.exe'), join(dir, 'node.exe'))
    cpSync(join(unpacked, 'LICENSE'), join(dir, 'LICENSE'))
    return
  }
  if (target !== hostTarget()) throw new Error(`${target} node is only downloaded for win-x64`)
  const out = join(dir, process.platform === 'win32' ? 'node.exe' : 'node')
  cpSync(process.execPath, out)
  chmodSync(out, 0o755)
}

function prepareDsh(target) {
  const dir = join(payload, 'dsh')
  mkdirSync(dir, { recursive: true })
  cpSync(join(here, 'dsh', 'package.json'), join(dir, 'package.json'))
  cpSync(join(here, 'dsh', 'package-lock.json'), join(dir, 'package-lock.json'))
  const args = ['ci']
  if (target === 'win-x64') args.push('--os=win32', '--cpu=x64')
  run(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, dir)
  const installed = (name) => existsSync(join(dir, 'node_modules', '@deepseek-ai', name, 'package.json'))
  if (!installed('dsh') || !installed('libreoffice-kit')) throw new Error('dsh or libreoffice-kit missing')
  // 内置浏览器的工具（桌伴按会话挂进 mcpServers，连桌伴自己的 Electron 当浏览器；不下 Chromium）
  if (!existsSync(join(dir, 'node_modules', '@playwright', 'mcp', 'cli.js'))) throw new Error('@playwright/mcp missing')
}

export async function prepare(target = hostTarget()) {
  rmSync(payload, { recursive: true, force: true })
  mkdirSync(payload, { recursive: true })
  const lock = JSON.parse((await fetchLock(LOCK_URL)).toString('utf8'))
  if (lock.pythonVersion !== '3.12.14' || lock.pythonRelease !== '20260901') {
    throw new Error(`unexpected python lock ${lock.pythonVersion} ${lock.pythonRelease}`)
  }
  await preparePython(lock, target)
  await prepareNode(target)
  prepareDsh(target)
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1] ?? '')).href) {
  await prepare(process.argv[2] || hostTarget())
}
