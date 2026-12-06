// 装好的包里 koffi 得能加载：它的 Windows 原生模块在 @koromix/koffi-win32-x64 这个平台包里，
// electron-builder 收依赖时不带 optionalDependencies，原来装好的包里一直没有（全屏收小岛、右键菜单还前台都悄悄失效，开发版正常）。
// 打包配置要把平台包拷到 resources/app/node_modules 下 koffi 找得到的位置（koffi 按 node_modules/@koromix/koffi-<平台> 找）。
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import test from 'node:test'

const require = createRequire(import.meta.url)
const config = require('../../build/builder.config.cjs')
const root = join(import.meta.dirname, '..', '..')

test('打包配置把 koffi 的 Windows 平台包拷进 app/node_modules/@koromix/koffi-win32-x64，源目录里有 koffi.node', () => {
  const one = (config.extraResources || []).find((item) => item.from === 'node_modules/@koromix/koffi-win32-x64')
  assert.ok(one, '没有拷平台包')
  assert.equal(one.to, 'app/node_modules/@koromix/koffi-win32-x64')
  assert.equal(existsSync(join(root, one.from, 'win32_x64', 'koffi.node')), true, 'npm 没装上平台包（koffi 的 optionalDependencies）')
})
