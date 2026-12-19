// 退出桌伴通行证那一路：退出已经做完了，别再冒「编辑模型会中断已有会话 / 继续保存 / 取消」——
// 那时候已经退出了，点「取消」也撤不回来（report 里 P2-4）。
// 这一段在 app/settings/shell.mjs 里（主进程，引 electron，测不了），这里读源码守住这条规矩。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const SRC = readFileSync(new URL('../../app/settings/shell.mjs', import.meta.url), 'utf8')

function handler(name) {
  const at = SRC.indexOf(`ipcMain.handle('${name}'`)
  assert.ok(at > 0, `源码里找不到 ${name} 那一段`)
  const end = SRC.indexOf('ipcMain.handle(', at + 10)
  return SRC.slice(at, end > 0 ? end : SRC.length)
}

test('退出通行证：不问「编辑模型会中断已有会话」，直接停掉在跑的活、重起常驻进程', () => {
  const block = handler('settings:user-logout')
  assert.equal(block.includes('passChanged'), false, '退出这条路不再走「编辑模型会中断已有会话」那句')
  assert.equal(block.includes('planLogout'), true, '退出这一路的计划自己算：不问')
  assert.equal(block.includes('afterSave'), true, '存完照旧：停掉在跑的活、重起常驻进程')
})

test('登回通行证还是老样子：热加载没成才问一句「编辑模型会中断已有会话」', () => {
  const block = handler('settings:user-code')
  assert.equal(block.includes('passLogin'), true, '登录还是走原来那套：可能要问一句')
})
