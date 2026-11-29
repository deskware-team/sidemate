import test from 'node:test'
import assert from 'node:assert/strict'
import { notifyModels, refreshConfig, setRestartHandlers } from '../../app/models/restart-service.mjs'

test('：模型变了就告诉任务窗；任务窗不在也不出错', () => {
  let told = 0
  setRestartHandlers({ modelsChanged: () => { told += 1 } })
  notifyModels()
  assert.equal(told, 1)
  setRestartHandlers({ modelsChanged: () => { throw new Error('window gone') } })
  assert.doesNotThrow(() => notifyModels())
})

test('：重写全局配置走主进程接进来的 refresh（主进程在那里顺手推模型小签）', () => {
  let refreshed = 0
  setRestartHandlers({ refresh: () => { refreshed += 1; return { changed: true } } })
  assert.deepEqual(refreshConfig(), { changed: true })
  assert.equal(refreshed, 1)
})
