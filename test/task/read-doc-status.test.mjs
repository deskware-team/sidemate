// read_document 读文档（Word、PPT、Excel、PDF）：状态行照「读文件中」说。
// dsh 那边只会报「用别的工具」，桌伴知道调的是 read_document 就照读说（app/task/status-kind.mjs 的 toolStep）。

import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRunner } from '../../app/task/run.mjs'
import { t } from '../../app/copy/copy.mjs'

const delay = (ms) => new Promise((done) => setTimeout(done, ms))

test('read_document：状态行说「读文件中」', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-readdoc-'))
  const ws = join(root, '工作区')
  mkdirSync(ws, { recursive: true })
  let onEvent = null
  let finish = null
  const runner = createRunner({
    root: () => join(root, '桌伴'),
    model: () => ({ ok: true, apiKey: 'k', env: {}, patchTexts: [], model: { value: 'x/y', effort: null }, vendor: '测试', free: false }),
    extensions: ['.md'],
    log: () => {},
    prepareTask: () => ({ kind: 'files', workspace: ws, copied: [], skipped: [], snapshot: [] }),
    runTask: (options) => {
      onEvent = options.onEvent
      return { sessionId: 's1', cancel() {}, done: new Promise((done) => { finish = () => done({ type: 'end', taskId: options.taskId, status: 'done' }) }) }
    },
    finishTask: () => ({ snapshot: [], outputs: [] }),
    deliverOutput: (input) => ({ to: join(root, '产出', input.name), name: input.name, locked: false }),
    clearWorkspace: () => {},
    snapshotWorkspace: () => [],
  })
  try {
    runner.act({ type: 'send', text: '读一下这个 PDF' })
    for (let i = 0; i < 400 && !onEvent; i += 1) await delay(5)
    assert.ok(onEvent, '这一轮应当起了')
    const row = () => runner.view().blocks.find((one) => one.kind === 'working')
    // 状态行换话不闪：上一句没站够 1.5 秒就不换（开工那一下是「思考中」）
    await delay(1_600)
    // dsh 报的这步是「用别的工具」：桌伴知道调的是 read_document，就照读说
    onEvent({ type: 'tool-call', name: 'mcp__sidemate__read_document' })
    onEvent({ type: 'progress', text: 'tool 周报.pdf' })
    assert.equal(row().text, t('St209'), '读文档：读文件中')
    // 别的工具照旧：处理中（归到思考中）
    await delay(1_600)
    onEvent({ type: 'tool-call', name: 'mcp__sidemate-tools__fetch_blocked_page' })
    onEvent({ type: 'progress', text: 'tool 别的' })
    assert.equal(row().text, t('St102'), '别的工具：思考中')
    // 读文档以后别的过程话照旧：不会一直说在读
    await delay(1_600)
    onEvent({ type: 'progress', text: 'search' })
    assert.equal(row().text, t('St204'), '读完文档以后：搜索中')
    finish()
    await delay(20)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
