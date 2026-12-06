// 报错那一行第一眼只摆人话：服务商说中文的照摆，英文技术原文和 request_id 不摆，
// 原文本身调用方照旧留着（日志、诊断、设置里的「详情」）。
import assert from 'node:assert/strict'
import test from 'node:test'
import { codeTail, errorLineText, humanRaw, rawText } from '../../app/copy/line.mjs'

test('humanRaw：带汉字的原话照摆、去掉 request_id；纯英文回空串', () => {
  assert.equal(humanRaw('该模型当前访问量过大 (request_id: 0b909ecd-30aa)'), '该模型当前访问量过大')
  assert.equal(humanRaw('{"error":{"message":"本周额度用完了，周一 0 点恢复"}}'), '本周额度用完了，周一 0 点恢复')
  assert.equal(humanRaw('Authentication Fails, Your api key: ****4567 is invalid (request_id: 0b909ecd-30…'), '')
  assert.equal(humanRaw('Connection error.: bad port'), '')
  assert.equal(humanRaw(''), '')
})

test('任务窗横幅后面那截灰字：英文原文不摆，中文原话照摆', () => {
  assert.equal(codeTail('AUTH 401', 'Authentication Fails, Your api key: ****4567 is invalid (request_id: 0b909ecd-30aa)'), '· AUTH 401')
  assert.equal(codeTail('TRANSPORT', 'Connection error.: bad port'), '· TRANSPORT')
  assert.equal(codeTail('Si401', '401 Unauthorized: Authentication Fails'), '· Si401 错误')
  assert.equal(codeTail('QUOTA 403', '本周额度用完了，周一 0 点恢复'), '· QUOTA 403，本周额度用完了，周一 0 点恢复')
  // 拼整行、截 80 个字的那两份不变（新闻页、日志照旧带原文）
  assert.equal(errorLineText('模型忙', 'Si429', 'Rate limit reached'), '模型忙 · Si429 错误，Rate limit reached')
  assert.equal(rawText('a'.repeat(90)).length, 81)
})
