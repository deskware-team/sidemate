// 设置文件（data\settings.json）现在只记一件事：小岛开场放过没有。钥匙在 test/models 那边测。
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'

import { createVault } from '../../app/byok/vault.mjs'
import { appPaths } from '../../app/paths.mjs'

// 设置文件在 data\ 下面：写之前先把目录建出来
function writeSettingsFile(path, text) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}


test('the intro flag starts unset and gets remembered', () => {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-byok-vault-'))
  try {
    const vault = createVault({ root })
    assert.equal(vault.introPlayed(), false)
    vault.markIntro()
    assert.equal(vault.introPlayed(), true)
    assert.deepEqual(JSON.parse(readFileSync(join(root, 'data', 'settings.json'), 'utf8')), { introPlayed: true })
    // 再记一遍还是同一份
    vault.markIntro()
    assert.deepEqual(JSON.parse(readFileSync(join(root, 'data', 'settings.json'), 'utf8')), { introPlayed: true })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('legacy settings with extra fields are read and rewritten lean', () => {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-byok-vault-'))
  try {
    writeSettingsFile(join(root, 'data', 'settings.json'), '{"rate":8,"introPlayed":true}\n')
    const vault = createVault({ root })
    assert.equal(vault.introPlayed(), true)
    vault.markIntro()
    assert.deepEqual(JSON.parse(readFileSync(join(root, 'data', 'settings.json'), 'utf8')), { introPlayed: true })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a broken or missing settings file counts as not played', () => {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-byok-vault-'))
  try {
    writeSettingsFile(join(root, 'data', 'settings.json'), 'not json')
    assert.equal(createVault({ root }).introPlayed(), false)
    assert.equal(createVault({ root: join(root, 'nothing') }).introPlayed(), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('字号和小岛大小两档：写一项不冲掉别的', () => {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-byok-vault-'))
  try {
    const vault = createVault({ root })
    vault.markIntro()
    vault.setOpenAtLogin(false)
    vault.setFontScale(1.3)
    // 写字号不冲掉小岛大小（还没写过：不凭空造一项）
    assert.deepEqual(JSON.parse(readFileSync(join(root, 'data', 'settings.json'), 'utf8')), { introPlayed: true, openAtLogin: false, fontScale: 1.3 })
    vault.setIslandScale(1.25)
    // 写小岛大小不冲掉字号，也不冲掉开场和开机那两项
    assert.deepEqual(JSON.parse(readFileSync(join(root, 'data', 'settings.json'), 'utf8')), {
      introPlayed: true, openAtLogin: false, fontScale: 1.3, islandScale: 1.25,
    })
    vault.setFontScale(0.9)
    assert.deepEqual(JSON.parse(readFileSync(join(root, 'data', 'settings.json'), 'utf8')), {
      introPlayed: true, openAtLogin: false, fontScale: 0.9, islandScale: 1.25,
    })
    // 读回来还是存的那个数；档位认不认在 app/main/zoom.mjs 那边判
    assert.equal(vault.fontScale(), 0.9)
    assert.equal(vault.islandScale(), 1.25)
    // 没写过、坏了的都给 undefined，不当 false 也不当 1
    const other = createVault({ root: join(root, 'fresh') })
    assert.equal(other.fontScale(), undefined)
    assert.equal(other.islandScale(), undefined)
    writeFileSync(join(root, 'broken'), 'not json')
    assert.equal(createVault({ root: join(root, 'broken') }).fontScale(), undefined)
    // 手改坏的值（不在档位里的数）：原样存取，档位那边当标准
    writeSettingsFile(join(root, 'data', 'settings.json'), '{"fontScale":1.07}\n')
    const kept = createVault({ root })
    assert.equal(kept.fontScale(), 1.07)
    kept.setIslandScale(0.85)
    assert.deepEqual(JSON.parse(readFileSync(join(root, 'data', 'settings.json'), 'utf8')), { fontScale: 1.07, islandScale: 0.85 })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('分享统计数据：默认开、不登录也算；用户关了记 false，再打开回到默认（文件里不留这一项）', () => {
  const root = mkdtempSync(join(tmpdir(), 'vault-share-'))
  try {
    const vault = createVault({ root })
    assert.equal(vault.shareStats(), true, '没记过：默认开')
    vault.setShareStats(false)
    assert.equal(vault.shareStats(), false)
    const file = appPaths(root).settings
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).shareStats, false)
    vault.setShareStats(true)
    assert.equal(vault.shareStats(), true)
    assert.equal('shareStats' in JSON.parse(readFileSync(file, 'utf8')), false)
    // 以前打开过的（文件里是 true）照旧是开
    writeSettingsFile(file, '{ "shareStats": true }')
    assert.equal(createVault({ root }).shareStats(), true)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('分享统计数据关了又打开：记下打开那天（北京时间）；一直开着的没有这条；再关掉就不留', () => {
  const root = mkdtempSync(join(tmpdir(), 'vault-share-since-'))
  try {
    const vault = createVault({ root })
    const file = appPaths(root).settings
    assert.equal(vault.shareSince(), '', '一直开着（默认）：没有这条，照旧发最近 7 天')
    vault.setShareStats(true, Date.UTC(2026, 10, 20, 2))
    assert.equal(vault.shareSince(), '', '本来就开着再点开：不记')
    vault.setShareStats(false)
    assert.equal(vault.shareSince(), '')
    // 北京时间 11-30 00:30 打开（UTC 还是 11-29）
    vault.setShareStats(true, Date.UTC(2026, 10, 29, 16, 30))
    assert.equal(vault.shareSince(), '2026-11-30')
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).shareSince, '2026-11-30')
    // 开着的时候写别的、再点一次开：那天不动
    vault.setFontScale(1.1)
    vault.setShareStats(true, Date.UTC(2026, 11, 5, 2))
    assert.equal(vault.shareSince(), '2026-11-30')
    // 关掉：不留；文件里手改成坏的：当没有
    vault.setShareStats(false)
    assert.equal('shareSince' in JSON.parse(readFileSync(file, 'utf8')), false)
    writeSettingsFile(file, '{ "shareSince": "昨天" }')
    assert.equal(createVault({ root }).shareSince(), '')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('隐私三项以 privacy.json 为准：装回 0.4.3（它整份重写 settings.json、冲掉这三项）再回来，「不分享」「不检查更新」不变回开', () => {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-byok-vault-'))
  try {
    const settings = join(root, 'data', 'settings.json')
    const vault = createVault({ root })
    vault.setShareStats(false)
    vault.setCheckUpdates(false)
    // settings.json 里照旧也写一份：装回 0.4.x 的人看得到自己选过什么
    assert.equal(JSON.parse(readFileSync(settings, 'utf8')).shareStats, false)
    assert.deepEqual(JSON.parse(readFileSync(join(root, 'data', 'privacy.json'), 'utf8')), { shareStats: false, checkUpdates: false })
    // 0.4.3 改了一下字号：只认它那四个键，整份重写
    writeSettingsFile(settings, `${JSON.stringify({ introPlayed: true, fontScale: 1.1 })}\n`)
    const back = createVault({ root })
    assert.equal(back.shareStats(), false)
    assert.equal(back.checkUpdates(), false)
    // 回到 0.5 以后再改字号：两边都补回来
    back.setFontScale(1.2)
    assert.equal(JSON.parse(readFileSync(settings, 'utf8')).shareStats, false)
    assert.equal(JSON.parse(readFileSync(settings, 'utf8')).fontScale, 1.2)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('刚从 0.4 升上来（没有 privacy.json）：读 settings.json 里原来选的', () => {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-byok-vault-'))
  try {
    writeSettingsFile(join(root, 'data', 'settings.json'), `${JSON.stringify({ shareStats: false, checkUpdates: false })}\n`)
    const vault = createVault({ root })
    assert.equal(vault.shareStats(), false)
    assert.equal(vault.checkUpdates(), false)
    // 第一次写：搬进 privacy.json
    vault.markIntro()
    assert.deepEqual(JSON.parse(readFileSync(join(root, 'data', 'privacy.json'), 'utf8')), { shareStats: false, checkUpdates: false })
    // 打开分享：记从今天开始
    vault.setShareStats(true, Date.UTC(2026, 11, 7, 2))
    assert.equal(vault.shareSince(), '2026-12-07')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
