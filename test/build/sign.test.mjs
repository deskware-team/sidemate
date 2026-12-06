// 发版签名（build/sign.cjs）：给了证书指纹才签，签名参数、找 signtool、挑要签的文件、打包配置只在发版时接上签名。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const require = createRequire(import.meta.url)
const sign = require('../../build/sign.cjs')
const root = join(import.meta.dirname, '..', '..')
const THUMB = 'ABCDEF0123456789ABCDEF0123456789ABCDEF01'

test('证书指纹：没给是 null（不签）；空格、小写都认；不是 40 位十六进制就报错', () => {
  assert.equal(sign.thumbprint({}), null)
  assert.equal(sign.thumbprint({ SIDEMATE_SIGN_SHA1: '' }), null)
  assert.equal(sign.thumbprint({ SIDEMATE_SIGN_SHA1: ' abcdef01 23456789abcdef0123456789abcdef01 ' }), THUMB)
  assert.throws(() => sign.thumbprint({ SIDEMATE_SIGN_SHA1: 'abc' }), /40 位/)
})

test('signtool 参数：按指纹找证书、sha256、RFC 3161 时间戳，文件排最后', () => {
  assert.deepEqual(sign.signArgs(THUMB, ['a.exe', 'b.dll']), ['sign', '/sha1', THUMB, '/fd', 'sha256', '/tr', sign.TIMESTAMP, '/td', 'sha256', 'a.exe', 'b.dll'])
})

test('找 signtool：SIGNTOOL_PATH 优先；不然取 Windows Kits 里版本最新的 x64 版', (t) => {
  const kits = mkdtempSync(join(tmpdir(), 'sm-kits-'))
  t.after(() => rmSync(kits, { recursive: true, force: true }))
  for (const version of ['10.0.9600.0', '10.0.22621.0', '10.0.26100.0']) {
    mkdirSync(join(kits, version, 'x64'), { recursive: true })
    if (version !== '10.0.26100.0') writeFileSync(join(kits, version, 'x64', 'signtool.exe'), '')
  }
  mkdirSync(join(kits, 'x64'))
  // 最新的那版没有 signtool，退到下一版
  assert.equal(sign.findSignTool({}, kits), join(kits, '10.0.22621.0', 'x64', 'signtool.exe'))
  const own = join(kits, 'own-signtool.exe')
  writeFileSync(own, '')
  assert.equal(sign.findSignTool({ SIGNTOOL_PATH: own }, kits), own)
  assert.throws(() => sign.findSignTool({ SIGNTOOL_PATH: join(kits, 'nope.exe') }, kits), /SIGNTOOL_PATH/)
  assert.throws(() => sign.findSignTool({}, join(kits, 'none')), /signtool/)
})

test('要签的文件：目录里所有 exe / dll / pyd / node（不分大小写），别的不算', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'sm-bin-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(join(dir, 'a', 'b'), { recursive: true })
  for (const name of ['x.EXE', 'a/y.dll', 'a/b/z.pyd', 'a/b/k.node', 'a/readme.txt', 'a/b/m.py']) writeFileSync(join(dir, name), '')
  const got = sign.binaries(dir).map((path) => path.slice(dir.length + 1).replaceAll('\\', '/')).sort()
  assert.deepEqual(got, ['a/b/k.node', 'a/b/z.pyd', 'a/y.dll', 'x.EXE'])
  assert.deepEqual(sign.binaries(join(dir, 'a', 'readme.txt')), [])
})

test('没给证书指纹：signUnsigned 什么都不做', () => {
  assert.equal(sign.signUnsigned([root], {}), null)
})

test('查签名：node.exe 有有效签名，签名者指纹带出来', { skip: process.platform !== 'win32' }, () => {
  const [one] = sign.signatures([process.execPath])
  assert.equal(one.path, process.execPath)
  assert.equal(one.status, 'Valid')
  assert.match(one.signer, /^[0-9A-F]{40}$/)
})

// 打包配置在 require 时读环境变量，各开一个进程读
function configWith(env) {
  const code = "const c = require('./build/builder.config.cjs'); console.log(JSON.stringify({ exts: c.win.signExts ?? null, sign: typeof c.win.signtoolOptions?.sign, hashes: c.win.signtoolOptions?.signingHashAlgorithms ?? null }))"
  const run = spawnSync(process.execPath, ['-e', code], { cwd: root, encoding: 'utf8', env: { ...process.env, SIDEMATE_SIGN_SHA1: '', ...env } })
  assert.equal(run.status, 0, run.stderr)
  return JSON.parse(run.stdout)
}

test('打包配置：平时不签；给了证书指纹，exe 以外 dll、node 也签，交给 sign.cjs，只签 sha256', () => {
  assert.deepEqual(configWith({}), { exts: null, sign: 'undefined', hashes: null })
  assert.deepEqual(configWith({ SIDEMATE_SIGN_SHA1: THUMB }), { exts: ['.dll', '.node'], sign: 'function', hashes: ['sha256'] })
})
