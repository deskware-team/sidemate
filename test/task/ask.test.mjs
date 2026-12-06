// 「在问你」还是「做完了」（深测办公组 P2-2、流程组 #14）：
// - 这一轮交了成品：就算末尾是问号（「要不要再加一列同比？」）也算做完了；
// - 没交成品、末尾是问号：在问你；
// - 没交成品、最后一句在请用户给信息（「你说一下…」「发我」「补一下」）：模型反问时常用句号结尾，也算在问你；
// - 「需要调整的话告诉我」「有问题随时告诉我」这种做完以后顺口一句：不算。

import assert from 'node:assert/strict'
import test from 'node:test'
import { createTask, reduceTask } from '../../app/task/state.mjs'

const feed = (state, event) => reduceTask(state, event).state

function ended(text, { card = false } = {}) {
  let s = feed(createTask(), { type: 'send', text: '做个表', runId: 'r1' })
  s = feed(s, { type: 'reply', taskId: 'r1', text })
  if (card) s = feed(s, { type: 'output', taskId: 'r1', name: '对比表.xlsx', to: 'C:\\ws\\对比表.xlsx', kind: 'made' })
  return reduceTask(s, { type: 'end', taskId: 'r1', status: 'done' })
}

test('交了成品：末尾是问号也算做完了（现在就是这样，留着别回退）', () => {
  const step = ended('表做好了，放在任务文件夹里。要不要再加一列同比？', { card: true })
  assert.equal(step.state.phase, 'done')
  assert.equal(step.pet, 'done')
  assert.equal(ended('做好了。你说一下还要不要加图表。', { card: true }).state.phase, 'done')
})

test('没交成品、末尾是问号：在问你', () => {
  const step = ended('要做成 Word 还是 Excel？')
  assert.equal(step.state.phase, 'asking')
  assert.equal(step.pet, 'look')
  assert.equal(ended('需要我把这份明细做成 Excel 表格吗?').state.phase, 'asking')
})

test('没交成品、最后一句请用户给信息（句号结尾）：也算在问你', () => {
  for (const text of [
    '你把用途和列名说一下，或者直接把文件发我，我这边就把表做出来。',
    '写之前你说一下是给谁看的、大概多长，我就开始写。',
    '好的。\n\n麻烦把三个门店的数据发我一下，我再做对比。',
    '请补一下活动的时间和地点。',
    '你想要哪种格式告诉我，我就开始。',
    '**你提供一下去年的总结**，我照着那个口径写。',
  ]) {
    const step = ended(text)
    assert.equal(step.state.phase, 'asking', text)
    assert.equal(step.pet, 'look', text)
  }
})

test('做完以后顺口一句、普通的完成回话：不算在问你', () => {
  for (const text of [
    '合计 32,500 元，明细见上面。',
    '表格整理好了，需要调整的话告诉我。',
    '有问题随时告诉我。',
    '如需修改，告诉我即可。',
    '做好了。有需要再发我。',
    '最后说一下，表里的数据截至 11 月。',
    '我已经把文件发给你了。',
    '以上就是全部内容。',
    // 请用户给信息的那句不是最后一句
    '你说一下用途。\n\n先给你一个通用的版本，见上。',
  ]) {
    const step = ended(text)
    assert.equal(step.state.phase, 'done', text)
    assert.equal(step.pet, 'done', text)
  }
})
