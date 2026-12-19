import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { addCustom, loadCatalog, markTested, saveCatalog, setDefault } from '../../app/models/catalog.mjs'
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
    assert.equal(after.default.entry, '', '没有能接住的线路：默认空着')
  } finally {
    rmSync(s.dir, { recursive: true, force: true })
  }
})

test('退出通行证时默认换到测通了的那条；没测过的自定义线路不接', async () => {
  const s = stage()
  try {
    const keyring = fakeKeyring()
    const { saveCatalog } = await import('../../app/models/catalog.mjs')
    const base = loadCatalog(s.files.catalog)
    saveCatalog(s.files.catalog, { ...base, entries: [...base.entries, { id: 'mine', kind: 'custom', name: '公司线路', protocol: 'openai', baseUrl: 'https://a.example/v1', models: [{ id: 'm1' }] }] })
    keyring.save('mine', 'sk-mine')
    await loginSidepass({ files: s.files, keyring, code: 'ABCD2345EFGH6789', fetchImpl: reply(200, {}) })
    assert.equal(loadCatalog(s.files.catalog).default.entry, 'sidepass', 'DeepSeek 没密钥：登录时通行证当了默认')
    // 这条自定义线路没测过：退出以后它不接默认（接住了下一句就报错）
    logoutSidepass({ files: s.files, keyring })
    assert.equal(loadCatalog(s.files.catalog).default.entry, '', '没测过的自定义线路没接住默认')
    assert.notEqual(loadCatalog(s.files.catalog).default.entry, 'mine')
    // 测通了：它接住默认
    const cat = loadCatalog(s.files.catalog)
    saveCatalog(s.files.catalog, markTested(cat, 'mine', 'ok'))
    await loginSidepass({ files: s.files, keyring, code: 'ABCD2345EFGH6789', fetchImpl: reply(200, {}) })
    logoutSidepass({ files: s.files, keyring })
    assert.equal(loadCatalog(s.files.catalog).default.entry, 'mine', '测通了的那条接住默认')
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

test('退出通行证再登回来：默认模型回到通行证（中间换过别的模型也一样）', async () => {
  const s = stage()
  try {
    const keyring = fakeKeyring()
    await loginSidepass({ files: s.files, keyring, code: 'ABCD2345EFGH6789', fetchImpl: reply(200, {}) })
    assert.equal(loadCatalog(s.files.catalog).default.entry, 'sidepass', '登录时通行证当了默认')
    logoutSidepass({ files: s.files, keyring })
    assert.equal(loadCatalog(s.files.catalog).default.entry, '', '退出后默认换走了')
    assert.equal(loadCatalog(s.files.catalog).sidepassWasDefault, true, '清单上记着「默认原来是通行证」')
    // 中间用户换了模型：自己的 DeepSeek 密钥（测通了）
    keyring.save('deepseek', 'sk-own')
    const cat = markTested(loadCatalog(s.files.catalog), 'deepseek', 'ok')
    saveCatalog(s.files.catalog, setDefault(cat, { entry: 'deepseek', model: 'deepseek-flash', effort: null }).catalog)
    assert.equal(loadCatalog(s.files.catalog).default.entry, 'deepseek')
    // 再用通行证登回来：默认回到通行证
    await loginSidepass({ files: s.files, keyring, code: 'ABCD2345EFGH6789', fetchImpl: reply(200, {}) })
    assert.equal(loadCatalog(s.files.catalog).default.entry, 'sidepass', '登回来默认回到通行证')
    assert.equal(loadCatalog(s.files.catalog).sidepassWasDefault, undefined, '标记用掉了就清掉')
  } finally {
    rmSync(s.dir, { recursive: true, force: true })
  }
})

test('退出通行证时：最后测试没通过的密钥不当默认', async () => {
  const s = stage()
  try {
    const keyring = fakeKeyring()
    // 清单里一条自定义线路：密钥有，但最后一次测试没通过
    const added = addCustom(loadCatalog(s.files.catalog), { name: '公司线路', protocol: 'openai', baseUrl: 'https://a.example/v1', models: [{ id: 'm1' }] })
    saveCatalog(s.files.catalog, markTested(added.catalog, added.id, 'failed'))
    keyring.save(added.id, 'sk-mine')
    await loginSidepass({ files: s.files, keyring, code: 'ABCD2345EFGH6789', fetchImpl: reply(200, {}) })
    assert.equal(loadCatalog(s.files.catalog).default.entry, 'sidepass')
    logoutSidepass({ files: s.files, keyring })
    assert.equal(loadCatalog(s.files.catalog).default.entry, '', '没测通的密钥没被挑成默认')
    assert.notEqual(loadCatalog(s.files.catalog).default.entry, added.id, '没测通的那条线路没接住默认')
  } finally {
    rmSync(s.dir, { recursive: true, force: true })
  }
})

test('P0 12-15：DeepSeek 钥匙存着但解不开（「密钥无效」）时登通行证，默认换成通行证，点小岛不再回到首次运行', async () => {
  const s = stage()
  try {
    const keyring = fakeKeyring()
    keyring.save('deepseek', 'sk-own')
    // 换了系统、换了用户：密文还在（has 是真），读不出来
    keyring.read = (id) => (id === 'deepseek' ? '' : keyring.keys.get(id) || '')
    const { resolveModel } = await import('../../app/models/resolve.mjs')
    assert.equal(resolveModel({ files: s.files, keyring }).ok, false, '登录前：密钥无效，模型用不了')
    await loginSidepass({ files: s.files, keyring, code: 'ABCD2345EFGH6789', fetchImpl: reply(200, {}) })
    assert.equal(loadCatalog(s.files.catalog).default.entry, 'sidepass', '解不开的钥匙不算能用的默认')
    assert.equal(resolveModel({ files: s.files, keyring }).ok, true, '登好以后模型能用了')
    // 退出时也不挑这把解不开的钥匙接默认
    logoutSidepass({ files: s.files, keyring })
    assert.equal(loadCatalog(s.files.catalog).default.entry, '')
  } finally {
    rmSync(s.dir, { recursive: true, force: true })
  }
})

test('首次运行里点了通行证登录（makeDefault: true）：就用通行证，哪怕原来的 DeepSeek 能用', async () => {
  const s = stage()
  try {
    const keyring = fakeKeyring()
    keyring.save('deepseek', 'sk-own')
    await loginSidepass({ files: s.files, keyring, code: 'ABCD2345EFGH6789', fetchImpl: reply(200, {}), makeDefault: true })
    assert.equal(loadCatalog(s.files.catalog).default.entry, 'sidepass')
    const shell = (await import('node:fs')).readFileSync(new URL('../../app/byok/shell.mjs', import.meta.url), 'utf8')
    assert.equal((shell.match(/makeDefault: true/g) || []).length, 2, '首次运行的输码登录、微信扫码绑好都设成默认')
  } finally {
    rmSync(s.dir, { recursive: true, force: true })
  }
})

test('登回来时现在的默认最后测试没通过：换成通行证', async () => {
  const s = stage()
  try {
    const keyring = fakeKeyring()
    keyring.save('deepseek', 'sk-wrong')
    saveCatalog(s.files.catalog, markTested(loadCatalog(s.files.catalog), 'deepseek', 'failed'))
    await loginSidepass({ files: s.files, keyring, code: 'ABCD2345EFGH6789', fetchImpl: reply(200, {}) })
    assert.equal(loadCatalog(s.files.catalog).default.entry, 'sidepass', '测试没通过的默认不接住，通行证接住')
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
