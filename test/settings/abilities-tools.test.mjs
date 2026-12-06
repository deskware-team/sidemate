// 能力页「联网」卡里的识别扫描件、读打不开的网页两行：没有开关，右边写由谁提供；
// 默认模型不是通行证或 DeepSeek 时灰着写怎样才能用（跟联网搜索不同，不换别的密钥）。
import assert from 'node:assert/strict'
import test from 'node:test'
import { t } from '../../app/copy/copy.mjs'
import { toolRows } from '../../app/settings/abilities.mjs'

const pick = (rows) => rows.filter((row) => row.id === 'ocr' || row.id === 'blocked')

test('识别扫描件、读打不开的网页：两行都在联网卡里，没有开关', () => {
  const rows = pick(toolRows({}, { toolsRoute: 'sidepass' }))
  assert.deepEqual(rows.map((row) => [row.id, row.name, row.toggle]), [['ocr', t('abilities.ocr'), false], ['blocked', t('abilities.blocked'), false]])
})

// 由谁提供跟联网搜索那行一样，写一次就够（12-04 简化）：能用时右边不写
test('能用时右边不写（跟联网搜索那行重复）；都不是就灰着写怎样才能用', () => {
  assert.deepEqual(pick(toolRows({}, { toolsRoute: 'sidepass' })).map((row) => [row.status, row.statusMuted]), [['', false], ['', false]])
  assert.equal(pick(toolRows({}, { toolsRoute: 'deepseek' }))[0].status, '')
  const none = pick(toolRows({}, { toolsRoute: null }))
  assert.deepEqual(none.map((row) => [row.status, row.statusMuted]), [[t('abilities.toolsNeedSetup'), true], [t('abilities.toolsNeedSetup'), true]])
})
