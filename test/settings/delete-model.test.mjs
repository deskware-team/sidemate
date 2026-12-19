// 删模型：退出通行证以后删一个没人用的模型，不问「编辑模型会中断已有会话」，直接删；
// 真有任务在用这个模型才问一句「删除模型会中断正在使用它的任务」。
// 临时目录 + 假加密，照 test/settings/models.test.mjs 那一套。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadCatalog, markTested, removeModel, saveCatalog } from '../../app/models/catalog.mjs'
import { modelFiles } from '../../app/models/files.mjs'
import { createKeyring } from '../../app/models/keys.mjs'
import { logoutSidepass } from '../../app/models/sidepass-login.mjs'
import { sidepassEntry } from '../../app/models/sidepass.mjs'
import { planChange, setRestartHandlers } from '../../app/models/restart-service.mjs'
import { defaultAfterModel, deleteAskOf } from '../../app/settings/models.mjs'

// 假加密：异或一下，够测试用
function xor() {
  return {
    available: () => true,
    encrypt(text) {
      const buf = Buffer.from(text, 'utf8')
      for (let i = 0; i < buf.length; i++) buf[i] ^= 0x5a
      return buf
    },
    decrypt(buf) {
      const copy = Buffer.from(buf)
      for (let i = 0; i < copy.length; i++) copy[i] ^= 0x5a
      return copy.toString('utf8')
    },
  }
}

// 搭一个临时桌伴根：登着通行证、一条有两个模型的自定义条目，默认是通行证
function stage() {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-settings-del-'))
  const files = modelFiles(root)
  const keyring = createKeyring({ root, crypto: xor() })
  const base = loadCatalog(files.catalog)
  const catalog = {
    ...base,
    default: { entry: 'sidepass', model: 'deepseek-flash', effort: null },
    entries: [
      ...base.entries,
      sidepassEntry('桌伴通行证'),
      {
        id: 'c-x',
        kind: 'custom',
        name: '公司模型',
        protocol: 'anthropic',
        baseUrl: 'https://model.example.test/v1',
        concurrency: 0,
        models: [{ id: 'one', name: '一号' }, { id: 'two', name: '二号' }],
      },
    ],
  }
  saveCatalog(files.catalog, markTested(catalog, 'c-x', 'ok'))
  keyring.save('sidepass', 'ABCDEFGHJKMNPQRS')
  keyring.save('c-x', 'demo-key-custom-value')
  return { root, files, keyring, done: () => rmSync(root, { recursive: true, force: true }) }
}

// 退出通行证：清单里没有通行证那条了，默认落到自己那条（fallbackDefault；测通过的那条才接得住）
function afterLogout(s) {
  logoutSidepass({ files: s.files, keyring: s.keyring })
  return loadCatalog(s.files.catalog)
}

// 删掉默认那个模型以后，清单长什么样（默认换到还能用的那条）
function removedCatalog(s, catalog, modelId) {
  const removed = removeModel(catalog, 'c-x', modelId)
  assert.equal(removed.ok, true)
  return defaultAfterModel(removed.catalog, 'c-x', modelId, { hasKey: (id) => s.keyring.has(id) })
}

test('退出通行证以后删一个没人用的模型：不问「编辑模型会中断已有会话」，直接删', (t) => {
  const s = stage()
  t.after(() => {
    setRestartHandlers({ busy: () => false, inUse: () => [] })
    s.done()
  })
  const catalog = afterLogout(s)
  assert.equal(catalog.default.entry, 'c-x', '退出以后默认落到自己那条')
  assert.equal(catalog.default.model, 'one')
  const next = removedCatalog(s, catalog, 'one')
  assert.equal(next.default.entry, 'c-x', '删掉的是默认那个模型：默认换到还能用的那条')
  assert.equal(next.default.model, 'two')
  // 有人在跑任务，但没人用这个模型
  setRestartHandlers({ busy: () => true, inUse: () => [] })
  const { plan } = planChange(s.files, s.keyring, { catalog: next, deleting: true })
  assert.equal(plan.ask, 'restart', '那套「要不要重起」的算法会算成要重起（就是这一句冒出来的原因）')
  assert.equal(deleteAskOf(plan, false), null, '没人用这个模型：不问，直接删')
})

test('真有任务在用被删的模型：问一句「删除模型会中断正在使用它的任务」；用户点了「继续删除」就不再问', (t) => {
  const s = stage()
  t.after(() => {
    setRestartHandlers({ busy: () => false, inUse: () => [] })
    s.done()
  })
  const catalog = afterLogout(s)
  const next = removedCatalog(s, catalog, 'one')
  setRestartHandlers({ busy: () => true, inUse: () => ['c-x/one'] })
  const { plan } = planChange(s.files, s.keyring, { catalog: next, deleting: true })
  assert.equal(plan.ask, 'delete')
  assert.deepEqual(deleteAskOf(plan, false), { kind: 'delete', text: '删除模型会中断正在使用它的任务', stage: 'before' })
  assert.equal(deleteAskOf(plan, true), null, '用户点了「继续删除」：不再问，直接删')
})
