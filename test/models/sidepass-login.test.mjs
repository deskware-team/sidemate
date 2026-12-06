import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadCatalog } from '../../app/models/catalog.mjs'
import { checkCode, loginSidepass, logoutSidepass } from '../../app/models/sidepass-login.mjs'

const reply = (status, body) => async () => ({ status, ok: status >= 200 && status < 300, json: async () => body })
const fakeKeyring = () => {
  const keys = new Map()
  return { keys, save: (id, k) => { keys.set(id, k); return { ok: true } }, has: (id) => keys.has(id), read: (id) => keys.get(id) || '', remove: (id) => keys.delete(id) }
}
const stage = () => {
  const dir = mkdtempSync(join(tmpdir(), 'pass-'))
  return { dir, files: { catalog: join(dir, 'model.json') } }
}

test('问码——码不对、过期、连不上、能用', async () => {
  const later = Math.floor(Date.now() / 1000) + 86400
  assert.deepEqual(await checkCode('ABCD2345EFGH6789', { fetchImpl: reply(401, {}) }), { ok: false, kind: 'bad' })
  assert.deepEqual(await checkCode('ABCD2345EFGH6789', { fetchImpl: reply(200, { access_until: 100 }) }), { ok: false, kind: 'expired' })
  assert.deepEqual(await checkCode('ABCD2345EFGH6789', { fetchImpl: async () => { throw new Error('ECONNRESET') } }), { ok: false, kind: 'net' })
  assert.deepEqual(await checkCode('ABCD2345EFGH6789', { fetchImpl: reply(200, { access_until: later }) }), { ok: true, until: later })
  assert.deepEqual(await checkCode('', { fetchImpl: reply(200, {}) }), { ok: false, kind: 'bad' })
})

test('输码登录——问通了才写；首次运行没有能用的默认就设成默认；退出删干净', async () => {
  const s = stage()
  try {
    const keyring = fakeKeyring()
    const bad = await loginSidepass({ files: s.files, keyring, code: 'sk-nope', fetchImpl: reply(401, {}) })
    assert.equal(bad.ok, false)
    assert.equal(keyring.keys.size, 0)
    assert.equal(loadCatalog(s.files.catalog).entries.some((one) => one.id === 'sidepass'), false)

    const ok = await loginSidepass({ files: s.files, keyring, code: ' abcd 2345 efgh 6789 ', name: '桌伴通行证', fetchImpl: reply(200, { access_until: Math.floor(Date.now() / 1000) + 9999 }) })
    assert.equal(ok.ok, true)
    assert.equal(keyring.read('sidepass'), 'ABCD2345EFGH6789', '存的是 16 位大写')
    const cat = loadCatalog(s.files.catalog)
    assert.equal(cat.entries.find((one) => one.id === 'sidepass').pass, true)
    assert.deepEqual(cat.default, { entry: 'sidepass', model: 'deepseek-flash', effort: null })

    logoutSidepass({ files: s.files, keyring })
    assert.equal(keyring.has('sidepass'), false)
    const after = loadCatalog(s.files.catalog)
    assert.equal(after.entries.some((one) => one.id === 'sidepass'), false)
    assert.equal(after.default.entry, 'deepseek')
  } finally {
    rmSync(s.dir, { recursive: true, force: true })
  }
})

test('退出通行证时默认换到还能用的那条（这里是自定义线路）；都用不了才回 DeepSeek', async () => {
  const s = stage()
  try {
    const keyring = fakeKeyring()
    const { saveCatalog } = await import('../../app/models/catalog.mjs')
    const base = loadCatalog(s.files.catalog)
    saveCatalog(s.files.catalog, { ...base, entries: [...base.entries, { id: 'mine', kind: 'custom', name: '公司线路', protocol: 'openai', baseUrl: 'https://a.example/v1', models: [{ id: 'm1' }] }] })
    keyring.save('mine', 'sk-mine')
    await loginSidepass({ files: s.files, keyring, code: 'ABCD2345EFGH6789', fetchImpl: reply(200, {}) })
    assert.equal(loadCatalog(s.files.catalog).default.entry, 'sidepass', 'DeepSeek 没密钥：登录时通行证当了默认')
    logoutSidepass({ files: s.files, keyring })
    assert.equal(loadCatalog(s.files.catalog).default.entry, 'mine', '原来固定回到没填密钥的 DeepSeek')
  } finally {
    rmSync(s.dir, { recursive: true, force: true })
  }
})

test('已经有能用的默认（自己的 DeepSeek 钥匙）时，登通行证不抢默认', async () => {
  const s = stage()
  try {
    const keyring = fakeKeyring()
    keyring.save('deepseek', 'sk-own')
    await loginSidepass({ files: s.files, keyring, code: 'ABCD2345EFGH6789', fetchImpl: reply(200, {}) })
    assert.equal(loadCatalog(s.files.catalog).default.entry, 'deepseek')
  } finally {
    rmSync(s.dir, { recursive: true, force: true })
  }
})

test('输码登录带上这台电脑（登录就算绑了一台）；绑满、被解除、兑换进微信各说各的', async () => {
  let seen = null
  const ok = await checkCode('ABCD2345EFGH6789', { headers: { 'X-Sidemate-Device': 'dev-1', 'X-Sidemate-Computer': 'PC' }, fetchImpl: async (_url, init) => { seen = init.headers; return { ok: true, status: 200, json: async () => ({}) } } })
  assert.equal(ok.ok, true)
  assert.equal(seen['X-Sidemate-Device'], 'dev-1')
  assert.equal(seen.Authorization, 'Bearer ABCD2345EFGH6789')
  const refuse = (type) => async () => ({ ok: false, status: 403, json: async () => ({ error: { type } }) })
  assert.equal((await checkCode('ABCD2345EFGH6789', { fetchImpl: refuse('device_limit') })).kind, 'limit')
  assert.equal((await checkCode('ABCD2345EFGH6789', { fetchImpl: refuse('device_removed') })).kind, 'removed')
  assert.equal((await checkCode('ABCD2345EFGH6789', { fetchImpl: refuse('code_bound') })).kind, 'bound')
  assert.equal((await checkCode('ABCD2345EFGH6789', { fetchImpl: refuse('whatever') })).kind, 'bad')
})
