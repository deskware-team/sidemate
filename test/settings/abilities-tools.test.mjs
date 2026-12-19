// 能力页「联网」卡里的识别扫描件那一行：没有开关，右边写由谁提供；
// 默认模型不是通行证或 DeepSeek 时灰着写怎样才能用（跟联网搜索不同，不换别的密钥）。
// 「读取打不开的网页」12-11 起并进「联网搜索和读网页」那一行，不再单列。
import assert from 'node:assert/strict'
import test from 'node:test'
import { t } from '../../app/copy/copy.mjs'
import { toolRows } from '../../app/settings/abilities.mjs'

const pick = (rows) => rows.filter((row) => row.id === 'ocr' || row.id === 'blocked')

test('识别扫描件在联网卡里，没有开关；读打不开的网页不再单列一行', () => {
  const rows = pick(toolRows({}, { toolsRoute: 'sidepass' }))
  assert.deepEqual(rows.map((row) => [row.id, row.name, row.toggle]), [['ocr', t('abilities.ocr'), false]])
})

// 由谁提供跟联网那行一样，写一次就够（12-04 简化）：能用时右边不写
test('能用时右边不写（跟联网那行重复）；都不是就灰着写怎样才能用', () => {
  assert.deepEqual(pick(toolRows({}, { toolsRoute: 'sidepass' })).map((row) => [row.status, row.statusMuted]), [['', false]])
  assert.equal(pick(toolRows({}, { toolsRoute: 'deepseek' }))[0].status, '')
  const none = pick(toolRows({}, { toolsRoute: null }))
  assert.deepEqual(none.map((row) => [row.status, row.statusMuted]), [[t('abilities.toolsNeedSetup'), true]])
})

// 「检索电脑里的文件」那一行：第二行写现在在哪几个地方找；一个都没有就说找不了
test('检索电脑里的文件那一行：第二行写现在在哪几个地方找', () => {
  const find = (scopes) => toolRows({}, { findScopes: scopes, platform: 'win32' }).filter((row) => row.id === 'find')
  const one = (name) => ({ path: `C:\\${name}`, name })
  assert.deepEqual(find([one('文档'), one('桌面'), one('下载')]).map((row) => row.note), [t('abilities.findWhere', { list: '文档、桌面、下载' })])
  assert.deepEqual(find([one('文档'), one('桌面'), one('下载'), one('材料')]).map((row) => row.note), [t('abilities.findWhereMore', { first: '文档、桌面', count: 4 })])
  assert.deepEqual(find([]).map((row) => row.note), [t('abilities.findNoScope')])
  // 不是 Windows 上没有这一行
  assert.equal(toolRows({}, { findScopes: [one('文档')], platform: 'darwin' }).some((row) => row.id === 'find'), false)
})
