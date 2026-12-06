// 本机建 Release（build/release.mjs）的正文：去掉说明的标题行和紧跟的空行；预览版头上说一句是预览版。
import assert from 'node:assert/strict'
import test from 'node:test'

import { releaseBody } from '../../build/release.mjs'

const NOTES = '# 桌伴 0.4.3\n\n## 新增功能\n\n- 一\n'

test('正式版：去掉「# 桌伴 x.y.z」那行和后面的空行，其余原样', () => {
  assert.equal(releaseBody('0.4.3', NOTES), '## 新增功能\n\n- 一\n')
  assert.equal(releaseBody('0.4.3', NOTES.replace(/\n/g, '\r\n')), '## 新增功能\n\n- 一\n')
})

test('预览版：头上加中英两句「这是预览版」，再接说明', () => {
  const body = releaseBody('0.4.3-beta.2', NOTES)
  assert.match(body, /^> 这是 0\.4\.3 的预览版（0\.4\.3-beta\.2）/)
  assert.match(body, /\n> This is a preview of 0\.4\.3 \(0\.4\.3-beta\.2\)/)
  assert.ok(body.endsWith('\n\n## 新增功能\n\n- 一\n'))
})
