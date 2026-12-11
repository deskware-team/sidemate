// 接着说的那条对话，上一轮用的线路已经不在了（退出了通行证、删了自定义模型），这一轮换成 DeepSeek：
// 12-11 实机：dsh 接会话时要找回上一轮那条线路，找不到就回一句 Internal error，任务窗报「这一步没做成」。
// 这里照那样走一遍：第一轮走自定义线路（代替通行证），删掉它，第二轮带同一个会话、走 DeepSeek。

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { runTaskWithGlobal as runTask } from './global.mjs'
import { choiceValue, routesYaml } from '../../app/dsh/models.mjs'
import { envName } from '../../app/models/keys.mjs'
import { startFake } from './fake-messages.mjs'

const KEY = 'sidemate-test-key'
const ROUTE = 'c-gone'
const roots = []
const scratch = (prefix) => { const dir = mkdtempSync(join(tmpdir(), prefix)); roots.push(dir); return dir }
after(() => { for (const dir of roots) rmSync(dir, { recursive: true, force: true }) })

test('上一轮的线路只剩一个空壳（没钥匙、地址不通）：接得上会话，换 DeepSeek 照常做完，上一轮的话模型那头还在', { timeout: 120_000 }, async () => {
  const fake = await startFake({ expectKey: KEY, respond: () => ({ kind: 'text', text: '好' }) })
  try {
    const workspace = scratch('sidemate-ws-')
    const lowRoot = scratch('sidemate-low-')
    const entry = { id: ROUTE, kind: 'custom', name: '假通行证', protocol: 'anthropic', baseUrl: fake.url, models: [{ id: 'fake-model', name: '假模型' }] }
    const first = runTask({
      taskId: 'ghost-1', prompt: '第一轮说的话', workspace, lowRoot, apiKey: KEY,
      env: { [envName(ROUTE)]: KEY }, model: { value: choiceValue(ROUTE, 'fake-model'), effort: null }, route: ROUTE,
      patchTexts: [routesYaml({ entries: [entry] })], onEvent: () => {},
    })
    assert.equal((await first.done).status, 'done')
    const logs = []
    const second = runTask({
      taskId: 'ghost-2', prompt: '第二轮', workspace, lowRoot, apiKey: KEY, baseUrl: fake.url,
      sessionId: first.sessionId, model: { value: choiceValue('deepseek', 'deepseek-flash'), effort: null }, patchTexts: [routesYaml({ entries: [] }, { ghosts: [{ ...entry, baseUrl: 'http://127.0.0.1:9' }] })],
      onEvent: () => {}, onLog: (line) => logs.push(line),
    })
    const end = await second.done
    assert.equal(end.status, 'done', `${JSON.stringify(end)}\n${logs.join('\n')}`)
    assert.equal(second.sessionId, first.sessionId, '应该接着原来那条会话')
    assert.ok(JSON.stringify(fake.calls.at(-1).messages).includes('第一轮说的话'), '上一轮的话没带上')
  } finally {
    await fake.close()
  }
})

test('上一轮的线路没了，换 DeepSeek 接着说：照常做完，不报 Internal error', { timeout: 120_000 }, async () => {
  const fake = await startFake({ expectKey: KEY, respond: () => ({ kind: 'text', text: '好' }) })
  try {
    const workspace = scratch('sidemate-ws-')
    const lowRoot = scratch('sidemate-low-')
    const custom = routesYaml({ entries: [{ id: ROUTE, kind: 'custom', name: '假通行证', protocol: 'anthropic', baseUrl: fake.url, models: [{ id: 'fake-model', name: '假模型' }] }] })
    const events1 = []
    const first = runTask({
      taskId: 'gone-1', prompt: '第一轮', workspace, lowRoot, apiKey: KEY,
      env: { [envName(ROUTE)]: KEY }, model: { value: choiceValue(ROUTE, 'fake-model'), effort: null }, route: ROUTE,
      patchTexts: [custom], onEvent: (event) => events1.push(event),
    })
    assert.equal((await first.done).status, 'done', JSON.stringify(events1.slice(-3)))
    assert.ok(first.sessionId)
    const logs = []
    const events2 = []
    const second = runTask({
      taskId: 'gone-2', prompt: '第二轮', workspace, lowRoot, apiKey: KEY, baseUrl: fake.url,
      sessionId: first.sessionId, patchTexts: [routesYaml({ entries: [] })],
      onEvent: (event) => events2.push(event), onLog: (line) => logs.push(line),
    })
    const end = await second.done
    assert.equal(end.status, 'done', `${JSON.stringify(end)}\n${logs.join('\n')}`)
  } finally {
    await fake.close()
  }
})
