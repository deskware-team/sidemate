// 「再认识一次桌伴」（设置 › 关于，0.5.1）：桌伴文件夹里放回 BOOTSTRAP.md；对话不空也替它开一轮第一次见面

import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { BOOTSTRAP_FILE, botDir, ensureBotsHome, seedBootstrapAgain } from '../../app/bots/index.mjs'
import { createGreeter } from '../../app/task/greet.mjs'
import { t } from '../../app/copy/copy.mjs'

const roots = []
after(() => { for (const dir of roots) rmSync(dir, { recursive: true, force: true }) })

test('放回 BOOTSTRAP.md：走完删了的放回去；还没走完的不动；没有这个伙伴不放', () => {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-meet-'))
  roots.push(root)
  ensureBotsHome(root)
  const file = join(botDir(root, 'desk'), BOOTSTRAP_FILE)
  rmSync(file)
  assert.equal(seedBootstrapAgain(root, 'desk'), botDir(root, 'desk'))
  assert.equal(readFileSync(file, 'utf8'), t('bots.bootstrapTemplate'))
  writeFileSync(file, '还没走完，伙伴改过的')
  seedBootstrapAgain(root, 'desk')
  assert.equal(readFileSync(file, 'utf8'), '还没走完，伙伴改过的')
  writeFileSync(file, '  ')
  seedBootstrapAgain(root, 'desk')
  assert.equal(readFileSync(file, 'utf8'), t('bots.bootstrapTemplate'), '写空了（走完了）的照样放回')
  assert.equal(seedBootstrapAgain(root, 'nobody'), '')
  assert.equal(existsSync(join(botDir(root, 'nobody'), BOOTSTRAP_FILE)), false)
})

test('again：对话不空也开一轮，用第一次见面那段；在干活、没配模型不开', () => {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-meet-'))
  roots.push(root)
  ensureBotsHome(root)
  const sent = []
  let running = false
  let modelOk = true
  const session = { running: () => running, state: () => ({ phase: 'done', flow: [{ kind: 'user' }], files: [], model: null }), feed: (event) => sent.push(event) }
  const greeter = createGreeter({
    deps: { bots: { get: (id) => (id === 'desk' ? { id: 'desk', name: '桌伴', dir: botDir(root, 'desk') } : null) }, model: () => ({ ok: modelOk }) },
    find: (id) => (id === 'desk' ? session : null),
    newRunId: () => 'r1',
  })
  assert.equal(greeter.again({ id: 'desk', name: '桌伴' }), true)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].hidden, true)
  assert.ok(sent[0].text.includes('你好，我是桌伴，平时待在屏幕顶上'))
  assert.ok(sent[0].text.includes('需要我帮你做什么呢？'))
  running = true
  assert.equal(greeter.again({ id: 'desk', name: '桌伴' }), false)
  running = false
  modelOk = false
  assert.equal(greeter.again({ id: 'desk', name: '桌伴' }), false)
  assert.equal(greeter.again({ id: 'nobody' }), false)
})
