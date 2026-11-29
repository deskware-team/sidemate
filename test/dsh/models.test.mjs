import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  choiceValue,
  hasChoice,
  noDeepseekYaml,
  pickEffort,
  providerOf,
  routesYaml,
} from '../../app/dsh/models.mjs'

// 照 docs/多家模型.md 第三节 session/new 回包的 configOptions 原样（第二组是一条自定义线路）。
const NEW_OPTIONS = JSON.parse(
  '[{"id":"model","name":"Model","category":"model","type":"select","currentValue":"[\\"deepseek-official\\",\\"deepseek-v4-flash\\"]","options":[{"group":"deepseek-official","name":"DeepSeek","options":[{"value":"[\\"deepseek-official\\",\\"deepseek-v4-flash\\"]","name":"deepseek-v4-flash"},{"value":"[\\"deepseek-official\\",\\"deepseek-flash\\"]","name":"DeepSeek-V4.1-Flash"},{"value":"[\\"deepseek-official\\",\\"deepseek-v4-pro\\"]","name":"DeepSeek-V4-Pro","description":"Stronger agentic coding, knowledge, and difficult reasoning; suited to complex and quality-critical tasks at higher cost."}]},{"group":"c-kimi","name":"Kimi","options":[{"value":"[\\"c-kimi\\",\\"kimi-k2\\"]","name":"Kimi K2"}]}]},{"id":"reasoning_effort","name":"Reasoning effort","category":"thought_level","type":"select","currentValue":"high","options":[{"value":"off","name":"Off","description":"Use for simple tasks that do not need reasoning."},{"value":"low","name":"Low","description":"Prefer for routine tasks and latency-sensitive tasks."},{"value":"high","name":"High","description":"The default balance for most tasks."},{"value":"max","name":"Max","description":"Reserve for the hardest quality-first tasks."}]}]',
)

// 照 docs/多家模型.md 第四节：切到没有思考档位的那条线路后，回包只剩 model。
const SWITCHED_OPTIONS = JSON.parse(
  '[{"id":"model","name":"Model","category":"model","type":"select","currentValue":"[\\"c-kimi\\",\\"kimi-k2\\"]","options":[{"group":"deepseek-official","name":"DeepSeek","options":[{"value":"[\\"deepseek-official\\",\\"deepseek-flash\\"]","name":"DeepSeek-V4.1-Flash"},{"value":"[\\"deepseek-official\\",\\"deepseek-v4-pro\\"]","name":"DeepSeek-V4-Pro","description":"Stronger agentic coding, knowledge, and difficult reasoning; suited to complex and quality-critical tasks at higher cost."}]},{"group":"c-kimi","name":"Kimi","options":[{"value":"[\\"c-kimi\\",\\"kimi-k2\\"]","name":"Kimi K2"}]}]}]',
)

// 一份带各种字段的样例清单；夹在条目上的 apiKey 字段是假钥匙，生成器必须无视它。
function sampleCatalog() {
  return {
    version: 1,
    default: { entry: 'deepseek', model: 'deepseek-flash', effort: null },
    entries: [
      {
        id: 'deepseek',
        kind: 'deepseek',
        name: 'DeepSeek',
        protocol: 'anthropic',
        baseUrl: 'https://api.deepseek.com/anthropic',
        apiKey: 'plain-fake-key-1',
        models: [{ id: 'deepseek-flash', name: 'DeepSeek' }],
      },
      {
        id: 'c-kimi',
        kind: 'custom',
        name: 'Kimi',
        protocol: 'openai',
        baseUrl: 'https://api.moonshot.cn/v1',
        apiKey: 'plain-fake-key-2',
        models: [
          {
            id: 'kimi-k2',
            name: 'Kimi K2',
            contextWindow: 262144,
            maxTokens: 16384,
            efforts: [],
            vision: false,
          },
        ],
      },
      {
        id: 'c-claude',
        kind: 'custom',
        name: 'Claude: 中转#2',
        protocol: 'anthropic',
        baseUrl: 'https://gw.example.com/v1',
        apiKey: 'plain-fake-key-3',
        models: [
          {
            id: 'claude-sonnet',
            name: 'Sonnet: 快#1',
            contextWindow: 200000,
            maxTokens: null,
            efforts: ['off', 'high'],
            vision: true,
          },
        ],
      },
    ],
  }
}

test('providerOf 和 choiceValue', () => {
  assert.equal(providerOf('deepseek'), 'deepseek-official')
  assert.equal(providerOf('c-kimi'), 'c-kimi')
  assert.equal(providerOf('sidepass'), 'sidepass')
  assert.equal(choiceValue('deepseek', 'deepseek-flash'), '["deepseek-official","deepseek-flash"]')
  assert.equal(choiceValue('c-kimi', 'kimi-k2'), '["c-kimi","kimi-k2"]')
})

test('只有自定义条目进路线：别的种类（DeepSeek、认不得的）都不写', () => {
  const catalog = sampleCatalog()
  catalog.entries.push({ id: 'odd', kind: 'other', name: '别的', protocol: 'openai', baseUrl: 'https://odd.example/v1', models: [{ id: 'm1' }] })
  const yaml = routesYaml(catalog)
  assert.ok(!yaml.includes('      odd:'))
  assert.ok(!yaml.includes('odd.example'))
  assert.ok(!yaml.includes('Authorization'), '不写任何占位标头')
})

test('自定义条目的路线字段', () => {
  const yaml = routesYaml(sampleCatalog())
  assert.ok(yaml.includes('      c-kimi:'))
  assert.ok(yaml.includes('apiKeyEnv: "SIDEMATE_KEY_C_KIMI"'), '钥匙只写环境变量名')
  assert.ok(yaml.includes('      c-claude:'))
  assert.ok(yaml.includes('apiKeyEnv: "SIDEMATE_KEY_C_CLAUDE"'))
  assert.ok(yaml.includes('api: "anthropic-messages"'), 'Anthropic 格式要写对')
  assert.ok(yaml.includes('baseURL: "https://gw.example.com/v1"'))
  assert.ok(yaml.includes('contextWindow: 262144'))
  assert.ok(yaml.includes('maxTokens: 16384'))
  assert.ok(!yaml.includes('maxTokens: null'), '留空的上限不写')
  assert.ok(yaml.includes('maxTokens: 128000'), '没写上限的按 128K 写')
  assert.ok(yaml.includes('reasoningEfforts: false'), '空档位写成 false')
  assert.ok(yaml.includes('"off":'), 'off 档位写成空值')
  assert.ok(!yaml.includes('"off": "off"'), 'off 的值必须是空的')
  assert.ok(yaml.includes('"high": "high"'), '其余档位的值等于档位名')
  assert.ok(yaml.includes('input: ["text"]'), '不看图的模型只写 text')
  assert.ok(yaml.includes('input: ["text", "image"]'), '看图的模型写 text 和 image')
})

test('DeepSeek 条目不进 pi-ai 路线', () => {
  const yaml = routesYaml(sampleCatalog())
  assert.ok(!yaml.includes('deepseek-official'), 'DeepSeek 走内置路线，不写进 pi-ai')
  assert.ok(!yaml.includes('api.deepseek.com'), 'DeepSeek 的地址不能出现')
})

test('名字里的冒号和 # 被引起来', () => {
  const yaml = routesYaml(sampleCatalog())
  assert.ok(yaml.includes('displayName: "Claude: 中转#2"'))
  assert.ok(yaml.includes('name: "Sonnet: 快#1"'))
})

test('输出里不含传进来的假钥匙', () => {
  const yaml = routesYaml(sampleCatalog())
  for (const fake of ['plain-fake-key-1', 'plain-fake-key-2', 'plain-fake-key-3']) {
    assert.ok(!yaml.includes(fake), '生成结果不能带钥匙值')
  }
})

test('没写容量的模型按 1M/128K 写明', () => {
  const plain = {
    version: 1,
    entries: [{
      id: 'c-plain',
      kind: 'custom',
      name: '没写容量',
      protocol: 'openai',
      baseUrl: 'https://plain.example/v1',
      models: [{ id: 'm1', name: '模型' }],
    }],
  }
  const yaml = routesYaml(plain)
  assert.ok(yaml.includes('contextWindow: 1000000'), '没写窗口的按 1M 写')
  assert.ok(yaml.includes('maxTokens: 128000'), '没写上限的按 128K 写')
  assert.ok(!yaml.includes('- id: compaction-basic'), '1M 的窗口用不着另配余量')
})

test('窗口小的线路单独给压缩留余量', () => {
  const small = {
    version: 1,
    entries: [{
      id: 'c-small',
      kind: 'custom',
      name: '小窗',
      protocol: 'openai',
      baseUrl: 'https://small.example/v1',
      models: [{ id: 'm1', name: '小模型', contextWindow: 32768, maxTokens: 4096 }],
    }],
  }
  const yaml = routesYaml(small)
  assert.ok(yaml.includes('- id: compaction-basic'), '窗口小的要另配压缩')
  assert.ok(yaml.includes('      - provider: "c-small"'))
  assert.ok(yaml.includes('        model: "m1"'))
  assert.ok(yaml.includes('        headroomTokens: 7168'), '余量按剩下的一成算')
  // 窗口大的不用另配：dsh 默认的 65536 够用
  const big = routesYaml(sampleCatalog())
  assert.ok(!big.includes('- id: compaction-basic'), '窗口够大的不用另配')
})

test('没有任何路线时写空 providers', () => {
  const onlyDeepseek = {
    version: 1,
    default: { entry: 'deepseek', model: 'deepseek-flash', effort: null },
    entries: [sampleCatalog().entries[0]],
  }
  const yaml = routesYaml(onlyDeepseek)
  assert.ok(yaml.includes('    providers: {}'))
})

test('noDeepseekYaml 给 llm-deepseek 一份手写目录', () => {
  const yaml = noDeepseekYaml()
  assert.ok(yaml.includes('- id: llm-deepseek'))
  assert.ok(yaml.includes('    models:'))
  assert.ok(yaml.includes('- id: "deepseek-v4-flash"'))
  assert.ok(!yaml.includes('http'), '这份补丁本身不写任何地址')
})

test('pickEffort 用打样真回包判断档位', () => {
  assert.equal(pickEffort(NEW_OPTIONS, 'off'), 'off')
  assert.equal(pickEffort(NEW_OPTIONS, 'low'), 'low')
  assert.equal(pickEffort(NEW_OPTIONS, 'high'), 'high')
  assert.equal(pickEffort(NEW_OPTIONS, 'max'), 'max')
  assert.equal(pickEffort(NEW_OPTIONS, 'medium'), null, '回包没有的档位是空')
  assert.equal(pickEffort(SWITCHED_OPTIONS, 'off'), null, '切到没有档位的线路后没有思考档位')
  assert.equal(pickEffort([], 'high'), null)
  assert.equal(pickEffort(undefined, 'high'), null)
})

test('hasChoice 用打样真回包找模型选项', () => {
  assert.equal(hasChoice(NEW_OPTIONS, '["c-kimi","kimi-k2"]'), true)
  assert.equal(hasChoice(NEW_OPTIONS, '["deepseek-official","deepseek-v4-pro"]'), true)
  assert.equal(hasChoice(NEW_OPTIONS, '["deepseek-official","deepseek-v4-flash"]'), true)
  assert.equal(hasChoice(NEW_OPTIONS, '["c-kimi","kimi-k3"]'), false)
  assert.equal(hasChoice(SWITCHED_OPTIONS, '["c-kimi","kimi-k2"]'), true)
  assert.equal(hasChoice(SWITCHED_OPTIONS, '["deepseek-official","deepseek-v4-flash"]'), false, '切走后当前模型不再补入')
  assert.equal(hasChoice([{ id: 'model', options: [{ value: 'x' }] }], 'x'), true, '没有分组时也认平铺选项')
})

test('推理等级的发送值和思考参数格式都写进路线', () => {
  const catalog = {
    entries: [
      {
        id: 'c-one',
        kind: 'custom',
        name: '一家',
        protocol: 'openai',
        baseUrl: 'https://api.example.com/v1',
        models: [
          {
            id: 'm1',
            name: '模型一',
            contextWindow: 128000,
            maxTokens: 4096,
            efforts: ['low', 'high'],
            effortValues: { low: 'LOW', high: 'xhigh' },
            vision: false,
            thinkingFormat: 'deepseek',
          },
        ],
      },
    ],
  }
  const yaml = routesYaml(catalog)
  assert.ok(yaml.includes('"low": "LOW"'), '每档的发送值照用户填的写')
  assert.ok(yaml.includes('"high": "xhigh"'))
  assert.ok(yaml.includes('thinkingFormat: "deepseek"'), '思考参数格式写进 compat')
  assert.ok(yaml.includes('input: ["text"]'), '默认只收文字')
})

test('通行证那条线路带设备号、电脑名、版本三个头；别的自定义线路不带', async () => {
  const { routesYaml } = await import('../../app/dsh/models.mjs')
  const { sidepassEntry } = await import('../../app/models/sidepass.mjs')
  const other = { id: 'qwen', kind: 'custom', name: 'Qwen', protocol: 'openai', baseUrl: 'https://x.example/v1', models: [{ id: 'qwen-max' }] }
  const y = routesYaml({ entries: [sidepassEntry('桌伴通行证'), other] }, { passHeaders: { 'X-Sidemate-Device': 'abc-12345', 'X-Sidemate-Computer': 'PC', 'X-Sidemate-Client': '0.4.1' } })
  const pass = y.slice(y.indexOf('sidepass:'), y.indexOf('qwen:'))
  assert.match(pass, /headers:\n {10}X-Sidemate-Device: "abc-12345"\n {10}X-Sidemate-Computer: "PC"\n {10}X-Sidemate-Client: "0.4.1"/)
  assert.doesNotMatch(y.slice(y.indexOf('qwen:')), /X-Sidemate/)
})
