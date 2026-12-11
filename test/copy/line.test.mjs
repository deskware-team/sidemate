// 报错那一行只说人话：服务商说中文的照摆，英文技术原文和 request_id 不摆，码不进界面
// （码只进日志、统计和诊断）；原文本身调用方照旧留着（日志、诊断、设置里的「详情」）。
import assert from 'node:assert/strict'
import test from 'node:test'
import { errorTail, errorLineText, humanRaw, rawText } from '../../app/copy/line.mjs'

test('humanRaw：带汉字的原话照摆、去掉 request_id；纯英文回空串', () => {
  assert.equal(humanRaw('该模型当前访问量过大 (request_id: 0b909ecd-30aa)'), '该模型当前访问量过大')
  assert.equal(humanRaw('{"error":{"message":"本周额度用完了，周一 0 点恢复"}}'), '本周额度用完了，周一 0 点恢复')
  assert.equal(humanRaw('Authentication Fails, Your api key: ****4567 is invalid (request_id: 0b909ecd-30…'), '')
  assert.equal(humanRaw('Connection error.: bad port'), '')
  assert.equal(humanRaw(''), '')
})

test('报错那一行：停工那句，人话原话接在后面；码和英文原文不摆', () => {
  assert.equal(errorLineText('模型忙', 'Si429', 'Rate limit reached'), '模型忙')
  assert.equal(errorLineText('模型忙', 'Si429', '该模型当前访问量过大'), '模型忙：该模型当前访问量过大')
  assert.equal(errorLineText('干活的程序没起来', 'Si301'), '干活的程序没起来')
  // dsh 的码（RATE_LIMIT 429）也不进这一行
  assert.equal(errorLineText('模型忙', 'RATE_LIMIT 429', 'Too Many Requests'), '模型忙')
  // 拼整行、截 80 个字的那份不变（日志、诊断、「详情」照旧带原文）
  assert.equal(rawText('a'.repeat(90)).length, 81)
})

test('任务窗横幅后面那截灰字：只有人话原话（带汉字）才挂，英文原文和码不挂', () => {
  assert.equal(errorTail('Authentication Fails, Your api key: ****4567 is invalid (request_id: 0b909ecd-30aa)'), '')
  assert.equal(errorTail('Connection error.: bad port'), '')
  assert.equal(errorTail('401 Unauthorized: Authentication Fails'), '')
  assert.equal(errorTail('本周额度用完了，周一 0 点恢复'), '本周额度用完了，周一 0 点恢复')
  assert.equal(errorTail(''), '')
})
