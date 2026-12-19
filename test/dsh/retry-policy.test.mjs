// 重试策略：桌伴不写了，交给 dsh 自己。
// dsh-llm-retry 的默认是「正常」模式——最多 5 次、间隔 0.5–10 秒、抖动 0.1，
// 空回复（EMPTY_RESPONSE）也重试；重试的码是那五个：
// EMPTY_RESPONSE、RATE_LIMIT、SERVER、TIMEOUT、TRANSPORT。每条线路都一样，没有单独一份的。

import assert from 'node:assert/strict'
import test from 'node:test'
import { noDeepseekYaml, providerOf, retryPolicyYaml, routesYaml, singleRequestYaml } from '../../app/dsh/models.mjs'
import { sidepassEntry } from '../../app/models/sidepass.mjs'

const CATALOG = {
  entries: [
    sidepassEntry('桌伴通行证'),
    {
      id: 'zhipu',
      kind: 'custom',
      name: '智谱',
      protocol: 'openai',
      baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
      models: [{ id: 'glm-4.7-flash', name: 'GLM-4.7-Flash' }],
    },
  ],
}

// 一段配置里的 retryPolicy（缩进跟着所在位置走）；没有就 null
function policyOf(text) {
  const lines = text.split('\n')
  const start = lines.findIndex((line) => /^\s*retryPolicy:\s*$/.test(line))
  if (start < 0) return null
  const indent = lines[start].match(/^\s*/)[0]
  const body = []
  for (const line of lines.slice(start + 1)) {
    if (!line.trim()) continue
    if (!line.startsWith(`${indent}  `)) break
    body.push(line.trim())
  }
  return body
}

test('自定义线路（通行证那条也是）都不写重试策略：照 dsh 自己的默认', () => {
  const yaml = routesYaml(CATALOG)
  assert.ok(yaml.includes('      sidepass:'))
  assert.ok(yaml.includes('      zhipu:'))
  assert.equal(policyOf(yaml), null, '哪条线路都不该带 retryPolicy')
  assert.equal(yaml.includes('retryableCodes'), false)
})

test('DeepSeek 那份补丁只有手写目录，没有重试策略', () => {
  const yaml = noDeepseekYaml()
  assert.ok(yaml.includes('- id: llm-deepseek'))
  assert.ok(yaml.includes('    models:'))
  assert.equal(yaml.includes('retryPolicy'), false)
})

test('这一轮要的重试策略：给 DeepSeek 那条线路写一份补丁（等不起默认那 5 次重试的场合用）', () => {
  const yaml = retryPolicyYaml({ initialDelayMs: 10, maxDelayMs: 20, maxRetries: 1 })
  assert.ok(yaml.includes('- id: llm-deepseek'))
  assert.match(yaml, /maxRetries: 1/)
  assert.match(yaml, /initialDelayMs: 10/)
  assert.match(yaml, /maxDelayMs: 20/)
  // 没给就不写：桌伴自己的线路照 dsh 的默认
  assert.equal(retryPolicyYaml(null), '')
  assert.equal(retryPolicyYaml({}), '')
})

test('同时只能 1 个请求的模型：子智能体关掉', () => {
  const text = singleRequestYaml()
  assert.match(text, /- id: tool-subagent\n {2}disabled: true/)
  assert.match(text, /- id: tool-subagent-fork\n {2}disabled: true/)
})

test('路线名：DeepSeek 是 deepseek-official，自定义（通行证也是）用自己的 id', () => {
  assert.equal(providerOf('deepseek'), 'deepseek-official')
  assert.equal(providerOf('sidepass'), 'sidepass')
  assert.equal(providerOf('zhipu'), 'zhipu')
})
