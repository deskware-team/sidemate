// 产出卡挂在做出它的那一轮：上一轮晚到的产出事件别挂到新一轮后面。
// 产出事件带着那一轮的任务号（runId），照它挂回那一轮。

import assert from 'node:assert/strict'
import test from 'node:test'
import { createTask, reduceTask, toTaskView } from '../../app/task/state.mjs'

const cardOf = (state) => toTaskView(state).blocks.find((one) => one.kind === 'card') || null

test('上一轮的产出晚到：卡还挂在做出它的那一轮', () => {
  // 第一轮：写公文
  let s = reduceTask(createTask(), { type: 'send', text: '写个公文', runId: 'r1' }).state
  s = reduceTask(s, { type: 'end', taskId: 'r1', status: 'done' }).state
  // 别的伙伴来信：开了新一轮
  const mail = reduceTask(s, { type: 'mail', text: '信里说的事', runId: 'r2' })
  assert.equal(mail.start.round, 2)
  s = mail.state
  // 第一轮做出来的公文，这时才到：还是挂在第一轮
  s = reduceTask(s, { type: 'output', taskId: 'r1', name: '公文.docx', to: 'C:/o/公文.docx' }).state
  assert.equal(s.cards.length, 1, '晚到的产出照样挂上')
  assert.equal(s.cards[0].round, 1, '挂在做出它的那一轮')
  const blocks = toTaskView(s).blocks
  const card = cardOf(s)
  assert.ok(card, '界面上有那张卡')
  assert.equal(card.round, 1)
  const cardAt = blocks.findIndex((one) => one.kind === 'card')
  const mailAt = blocks.findIndex((one) => one.kind === 'user' && one.round === 2)
  assert.ok(cardAt >= 0 && mailAt >= 0 && cardAt < mailAt, '卡在来信那一轮前面，不跟在它后面')
})

test('新一轮做出来的卡：挂在新一轮', () => {
  let s = reduceTask(createTask(), { type: 'send', text: '写个公文', runId: 'r1' }).state
  s = reduceTask(s, { type: 'end', taskId: 'r1', status: 'done' }).state
  s = reduceTask(s, { type: 'mail', text: '信里说的事', runId: 'r2' }).state
  s = reduceTask(s, { type: 'output', taskId: 'r2', name: '回信.docx', to: 'C:/o/回信.docx' }).state
  assert.equal(s.cards[0].round, 2, '新一轮的产出挂在新一轮')
  assert.equal(cardOf(s).round, 2)
})

test('不认识的轮次（别的对话）：照旧不收', () => {
  const s = reduceTask(createTask(), { type: 'send', text: '写个公文', runId: 'r1' }).state
  assert.equal(reduceTask(s, { type: 'output', taskId: '别的', name: 'a.docx', to: 'C:/o/a.docx' }).state, s)
})
