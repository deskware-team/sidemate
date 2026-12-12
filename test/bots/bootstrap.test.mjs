// 第一次见面的带路（0.5.1 照 OpenClaw 的 BOOTSTRAP.md）：
// 新装好时桌伴带一份 BOOTSTRAP.md，0.5.0 起就在用的不带；伙伴走完写成空的，下次起来删掉；开场照它第 1 步问需要帮你做什么。

import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { BOOTSTRAP_FILE, botDir, ensureBotsHome } from '../../app/bots/index.mjs'
import { greetPrompt } from '../../app/task/greet.mjs'
import { t } from '../../app/copy/copy.mjs'

const roots = []
after(() => { for (const dir of roots) rmSync(dir, { recursive: true, force: true }) })
const scratch = () => { const dir = mkdtempSync(join(tmpdir(), 'sidemate-boot-')); roots.push(dir); return dir }

test('新装好：桌伴带一份 BOOTSTRAP.md（照 OpenClaw：问需要帮你做什么、做一件真事、记进 USER.md、走完写空）；新闻不带', () => {
  const root = scratch()
  ensureBotsHome(root)
  const text = readFileSync(join(botDir(root, 'desk'), BOOTSTRAP_FILE), 'utf8')
  assert.equal(text, t('bots.bootstrapTemplate'))
  for (const needle of ['ask_user', '需要我帮你做什么呢？', '「写材料、做 PPT」「整理表格数据」「每天看行业新闻」「其他需要的再和我说」', 'USER.md', 'send_to_bot', '写成空文件']) assert.ok(text.includes(needle), needle)
  assert.equal(existsSync(join(botDir(root, 'news'), BOOTSTRAP_FILE)), false)
})

test('0.5.0 起就在用的（桌伴文件夹已经有名片）：不再放，老用户不被带一遍', () => {
  const root = scratch()
  ensureBotsHome(root)
  rmSync(join(botDir(root, 'desk'), BOOTSTRAP_FILE))
  ensureBotsHome(root)
  assert.equal(existsSync(join(botDir(root, 'desk'), BOOTSTRAP_FILE)), false)
})

test('走完了（伙伴写成空的）：下次起来删掉；没写空的留着', () => {
  const root = scratch()
  ensureBotsHome(root)
  const file = join(botDir(root, 'desk'), BOOTSTRAP_FILE)
  ensureBotsHome(root)
  assert.equal(existsSync(file), true, '还没走完的留着')
  writeFileSync(file, '  \n')
  ensureBotsHome(root)
  assert.equal(existsSync(file), false)
})

test('开场：带着 BOOTSTRAP.md 的桌伴先说那句招呼、照它第 1 步问需要帮你做什么；没有的照旧问「想先试试哪件？」；别的伙伴不受影响', () => {
  const root = scratch()
  ensureBotsHome(root)
  const desk = { id: 'desk', name: '桌伴', dir: botDir(root, 'desk') }
  assert.equal(greetPrompt(desk, '桌伴'), t('greet.deskBootstrap', { name: '桌伴' }))
  assert.ok(greetPrompt(desk, '桌伴').includes('你好，我是桌伴，平时待在屏幕顶上'), '开场照定好的那一句')
  rmSync(join(desk.dir, BOOTSTRAP_FILE))
  assert.ok(greetPrompt(desk, '桌伴').startsWith(t('greet.desk', { options: '' }).slice(0, 20)))
  assert.notEqual(greetPrompt({ id: 'desk', name: '桌伴' }, '桌伴'), t('greet.deskBootstrap'), '不知道文件夹在哪就当没有')
})
