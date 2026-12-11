import assert from 'node:assert/strict'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after, describe } from 'node:test'
import { payloadLayout } from '../../app/dsh/index.mjs'
import { choiceValue, routesYaml } from '../../app/dsh/models.mjs'
import { envName } from '../../app/models/keys.mjs'
// 全局配置由测试先写好（设置那边做的事）：任务自己不再写这份文件
import { runTaskWithGlobal as runTask } from './global.mjs'
import { startFake } from './fake-messages.mjs'

// 联网搜索按对话的线路挑（dsh 0.2.2-rc.5 起）：
//   对话走 DeepSeek 官方线路 → DeepSeek 服务端的 Messages 搜索，用的就是对话那把 DeepSeek 钥匙，
//     所以全局配置里搜索那一行的钥匙配没配都有搜索；
//   对话走别的线路（通行证、自定义）→ Search API，钥匙、地址照全局配置里那一行（通行证钉到网关），
//     那把钥匙没有时 dsh 自己把 web_search 从那一次请求里撤掉。

const KEY = 'sidemate-test-key'
const ROUTE = 'c-fake'
const layout = payloadLayout()
const roots = []

function scratch(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  roots.push(dir)
  return dir
}

function ensureNode() {
  if (existsSync(layout.node)) return
  mkdirSync(join(layout.root, 'node'), { recursive: true })
  copyFileSync(process.execPath, layout.node)
  chmodSync(layout.node, 0o755)
}

after(() => {
  for (const dir of roots) { try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* Windows 上进程刚收掉还占着文件：删不掉就留给系统清 */ } }
})

// 请求里带的工具名
function toolNames(body) {
  return (Array.isArray(body?.tools) ? body.tools : [])
    .map((tool) => tool?.name ?? tool?.function?.name)
    .filter((name) => typeof name === 'string')
}

// 一条自定义线路（Anthropic 格式）指到假服务：跟通行证在桌伴里是同一种线路
function customRoute(url) {
  return routesYaml({ entries: [{ id: ROUTE, kind: 'custom', name: '假服务', protocol: 'anthropic', baseUrl: url, models: [{ id: 'fake-model', name: '假模型' }] }] })
}

async function runOnce(taskId, { custom = false, ...extra } = {}) {
  const fake = await startFake({ expectKey: KEY, respond: () => ({ kind: 'text', text: '好了' }) })
  try {
    const route = custom
      // 自定义线路：不给 DeepSeek 钥匙（DEEPSEEK_API_KEY 不设），钥匙只放在这条线路自己的环境变量里
      ? { env: { [envName(ROUTE)]: KEY }, model: { value: choiceValue(ROUTE, 'fake-model'), effort: null }, route: ROUTE, patchTexts: [customRoute(fake.url)] }
      : { apiKey: KEY, baseUrl: fake.url }
    const handle = runTask({
      taskId,
      workspace: scratch('sidemate-search-ws-'),
      lowRoot: scratch('sidemate-search-low-'),
      prompt: '查一下',
      searchBaseUrl: fake.url,
      ...route,
      ...extra,
    })
    const end = await handle.done
    return { end, calls: fake.calls }
  } finally {
    await fake.close()
  }
}

describe('联网搜索按对话的线路挑', { concurrency: 1 }, () => {
  test('DeepSeek 线路：请求里带着 web_search', { timeout: 60_000 }, async () => {
    ensureNode()
    const { end, calls } = await runOnce('search-ready')
    assert.equal(end.status, 'done', JSON.stringify(calls).slice(0, 800))
    assert.ok(calls.length > 0, '模型请求发出去了')
    assert.equal(toolNames(calls[0]).includes('web_search'), true, '有凭据时 web_search 在工具列表里')
  })

  test('DeepSeek 线路：搜索那一行的钥匙没配也有搜索（Messages 搜索用对话那把 DeepSeek 钥匙）', { timeout: 60_000 }, async () => {
    ensureNode()
    const { end, calls } = await runOnce('search-ds-own-key', { searchApiKeyEnv: 'SIDEMATE_SEARCH_KEY_NOT_SET' })
    assert.equal(end.status, 'done', JSON.stringify(calls).slice(0, 800))
    assert.equal(toolNames(calls[0]).includes('web_search'), true)
  })

  test('自定义线路（通行证同类）：搜索那一行的钥匙在，就有搜索', { timeout: 60_000 }, async () => {
    ensureNode()
    const { end, calls } = await runOnce('search-custom-ready', { custom: true, searchApiKeyEnv: envName(ROUTE) })
    assert.equal(end.status, 'done', JSON.stringify(calls).slice(0, 800))
    assert.ok(calls.length > 0, '模型请求发出去了')
    assert.equal(toolNames(calls[0]).includes('web_search'), true)
  })

  test('自定义线路：搜索那一行的钥匙没有，dsh 自己撤掉 web_search（不会借 DeepSeek 的路去搜）', { timeout: 60_000 }, async () => {
    ensureNode()
    const { end, calls } = await runOnce('search-custom-nokey', { custom: true, searchApiKeyEnv: 'SIDEMATE_SEARCH_KEY_NOT_SET' })
    assert.equal(end.status, 'done', JSON.stringify(calls).slice(0, 800))
    assert.ok(calls.length > 0, '模型请求发出去了')
    assert.equal(toolNames(calls[0]).includes('web_search'), false, '没凭据时 web_search 不在工具列表里')
  })
})
