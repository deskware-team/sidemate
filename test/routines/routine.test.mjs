// 一条例行长什么样：校验、列表那一行、到点发给 bot 的那句话。

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  HEARTBEAT_OK,
  TASK_MAX,
  assertRoutineFields,
  charLength,
  formatAt,
  makeRoutineId,
  normalizeDays,
  normalizeRoutine,
  routineFileName,
  routineFull,
  routineLetter,
  routineLine,
  routinePrompt,
  routineTitle,
} from '../../app/routines/routine.mjs'
import { t } from '../../app/copy/copy.mjs'

function routine(fields = {}) {
  return normalizeRoutine({ id: 'r_20261207_ab12', botId: 'desk', task: '起草本周周报', at: '09:00', days: [1], ...fields })
}

test('校验：合格的过', () => {
  assertRoutineFields({ task: '起草周报', at: '09:00', days: [1] })
  assertRoutineFields({ task: '看新闻', at: '08:00', days: 'daily' })
  assertRoutineFields({ task: '看新闻', at: '08:00', days: 'weekdays' })
  // days 缺省按每天
  assertRoutineFields({ task: '看新闻', at: '08:00', days: '' })
})

test('校验：at 写法不对，抛给模型看的中文', () => {
  for (const bad of ['25:00', '九点', '09:60', '', undefined, null]) {
    assert.throws(() => assertRoutineFields({ task: '做事', at: bad, days: 'daily' }), /时间/)
  }
})

test('校验：days 取值不对', () => {
  for (const bad of ['monday', '每周一', [], [8], [-1], ['1'], 1]) {
    assert.throws(() => assertRoutineFields({ task: '做事', at: '09:00', days: bad }), /days/)
  }
})

test('星期写 7 也当周日（模型很自然会写 1–7，12-10 r8）', () => {
  assert.doesNotThrow(() => assertRoutineFields({ task: '做事', at: '09:00', days: [1, 2, 3, 4, 5, 6, 7] }))
  assert.deepEqual(normalizeDays([7, 1]), [0, 1])
  // 七天全有写成每天、周一到周五写成工作日
  assert.equal(normalizeDays([1, 2, 3, 4, 5, 6, 7]), 'daily')
  assert.equal(normalizeDays([5, 4, 3, 2, 1]), 'weekdays')
})

test('校验：task 空了或太长', () => {
  assert.throws(() => assertRoutineFields({ task: '', at: '09:00', days: 'daily' }), /task/)
  assert.throws(() => assertRoutineFields({ task: '   ', at: '09:00', days: 'daily' }), /task/)
  assert.throws(() => assertRoutineFields({ task: '字'.repeat(TASK_MAX + 1), at: '09:00', days: 'daily' }), /task/)
  assert.doesNotThrow(() => assertRoutineFields({ task: '字'.repeat(TASK_MAX), at: '09:00', days: 'daily' }))
})

test('校验：update 只查给了的项', () => {
  assert.doesNotThrow(() => assertRoutineFields({ enabled: false }, { partial: true }))
  assert.throws(() => assertRoutineFields({ at: '25:00' }, { partial: true }), /时间/)
  assert.throws(() => assertRoutineFields({ days: '哪天' }, { partial: true }), /days/)
})

test('at 归一成 HH:MM；写坏的留着不发明', () => {
  assert.equal(formatAt('9:00'), '09:00')
  assert.equal(formatAt('09:00'), '09:00')
  assert.equal(formatAt('23:05'), '23:05')
  assert.equal(formatAt('几点'), '几点')
})

test('days 归一：星期数组去重排序，缺省每天', () => {
  assert.equal(normalizeDays(undefined), 'daily')
  assert.equal(normalizeDays('weekdays'), 'weekdays')
  assert.deepEqual(normalizeDays([3, 1, 1]), [1, 3])
  // 坏值在归一时剔掉，校验拦的是原始输入
  assert.deepEqual(normalizeDays([3, 'x']), [3])
})

test('补齐缺省字段', () => {
  const one = normalizeRoutine({ id: 'r_x', botId: 'desk', task: '做事' })
  assert.equal(one.at, '')
  assert.equal(one.days, 'daily')
  assert.equal(one.enabled, true)
  assert.equal(one.catchUp, true)
  assert.equal(one.notify, true)
  assert.ok(one.createdAt)
  assert.ok(one.updatedAt)
})

test('列表那一行：每天、工作日、每周一、每周一和周三', () => {
  assert.equal(routineLine(routine({ days: 'daily', at: '08:00', task: '看 AI 行业新闻' })), '每天 08:00 · 看 AI 行业新闻')
  assert.equal(routineLine(routine({ days: 'weekdays', at: '18:00', task: '写日报' })), '工作日 18:00 · 写日报')
  assert.equal(routineLine(routine({ days: [1], at: '09:00', task: '起草本周周报' })), '每周一 09:00 · 起草本周周报')
  assert.equal(routineLine(routine({ days: [1, 3], at: '09:00', task: '盘点' })), '每周一、周三 09:00 · 盘点')
})

test('列表那一行：task 截到 20 个字加「…」', () => {
  const short = '字'.repeat(20)
  assert.equal(routineLine(routine({ task: short })), `每周一 09:00 · ${short}`)
  const long = '字'.repeat(21)
  assert.equal(routineLine(routine({ task: long })), `每周一 09:00 · ${'字'.repeat(20)}…`)
})

test('卡上的标题（12-09 u3 P1-3）：有短名字写短名字；没有截 task，换行先压成空格；悬停看的全文也压成一行', () => {
  const named = routine({ name: '  周报\n提醒  ', task: '每周五 17:00 提醒用户写周报。\n\n要附上本周数据' })
  assert.equal(named.name, '周报 提醒')
  assert.equal(routineTitle(named), '周报 提醒')
  assert.equal(routineFull(named), '周报 提醒')
  assert.equal(routineLine(named), '每周一 09:00 · 周报 提醒', '列表那一行也用短名字')
  const plain = routine({ task: '每周五 17:00 提醒用户写周报。\n\n要附上本周数据和下周计划' })
  assert.equal(routineTitle(plain), '每周五 17:00 提醒用户写周报。 要…')
  assert.equal(routineFull(plain), '每周五 17:00 提醒用户写周报。 要附上本周数据和下周计划')
  assert.equal(routineFull(routine({ task: '字'.repeat(400) })), `${'字'.repeat(300)}…`)
  assert.equal(normalizeRoutine({ id: 'r', task: 'x', name: 42 }).name, '', '不是字当没给')
  assert.equal(normalizeRoutine({ id: 'r', task: 'x', name: '字'.repeat(30) }).name, '字'.repeat(20))
})

test('这一期的文件名：定时任务名 + 日期；名字里 Windows 不许的字符去掉', () => {
  assert.equal(routineFileName(routine({ name: 'AI行业新动向' }), '2026-12-13'), 'AI行业新动向 2026-12-13.md')
  assert.equal(routineFileName(routine({ name: 'AI:行业?新*动向' }), '2026-12-13'), 'AI行业新动向 2026-12-13.md')
  assert.equal(routineFileName(routine({ name: 'a/b\\c:d*e?f"g<h>i|j' }), '2026-12-13'), 'abcdefghij 2026-12-13.md')
  assert.equal(routineFileName(routine({ name: '字'.repeat(60) }), '2026-12-13'), `${'字'.repeat(20)} 2026-12-13.md`)
  // 没有短名字：拿 task 前 20 个字
  assert.equal(routineFileName(routine({ task: '起草本周周报' }), '2026-12-13'), '起草本周周报 2026-12-13.md')
})

test('这一期送进对话的那封信：信头带定时任务的名字，来源也带名字；这一期的回答就是正文，伙伴不用再复述', () => {
  const event = { routine: routine({ name: 'AI行业新动向' }), run: { text: '今天三条', day: '2026-12-13' } }
  const letter = routineLetter(event, [])
  assert.equal(letter.from, '定时任务 AI行业新动向', '来源带那条定时任务的名字，不带引号（外面那层「来自「…」的信」再包一次）')
  assert.ok(!t('flow.mailFrom', { name: letter.from }).includes('「定时任务「'), '信头只套一层引号')
  assert.ok(letter.text.includes('AI行业新动向'), '信头里有那条定时任务的名字')
  assert.ok(letter.text.includes('今天三条'), '这一期的回答就是信的内容')
  assert.equal(letter.said, '今天三条')
  assert.ok(!letter.text.includes('告诉用户做了什么'), '不叫伙伴再复述一遍')
  // 做出了文件：信里说一句文件已经挂成卡了
  const withFiles = routineLetter(event, ['C:\\ws\\AI行业新动向 2026-12-13.md'])
  assert.ok(withFiles.text.includes('AI行业新动向 2026-12-13.md'))
  // 回答正好是 HEARTBEAT_OK：正文是空的
  const quiet = routineLetter({ routine: event.routine, run: { text: HEARTBEAT_OK, day: '2026-12-13' } }, [])
  assert.equal(quiet.said, '')
})

// 12-17 用户：原来正文后面再挂一句固定的「有一步要你允许，回对话里说一声我就去做」，伙伴回信又说一遍，
// 三段话讲一件事，还要用户回一句「可以」。现在气泡上只有正文；被拒的那一步只写给模型，叫它直接去做（要权限就弹卡）
test('卡住那一期：气泡上只有正文；被拒的那一步只告诉模型、叫它直接去做，不叫用户「回一句」（正文空时气泡写那一句）', () => {
  const tell = t('routines.permDeniedTell.deleteIn', { folder: 'ws' })
  const withBody = routineLetter({ routine: routine({ name: '清理旧文件' }), run: { text: '没能把旧文件删掉', tell, day: '2026-12-13' } }, [])
  assert.equal(withBody.said, '没能把旧文件删掉', '气泡上只有正文')
  assert.ok(withBody.text.includes(t('bots.wire.routineDenied', { tell })), '给模型的信里说了被拒的那一步，叫它直接去做')
  assert.doesNotMatch(withBody.text + withBody.said, /回对话里说一声|回一句「可以」我就/, '不再叫用户回一句')
  const onlyTell = routineLetter({ routine: routine({ name: '清理旧文件' }), run: { text: '', tell, day: '2026-12-13' } }, [])
  assert.equal(onlyTell.said, tell, '正文空时气泡写那一句（不然用户什么都看不到）')
})

test('id：引擎发，撞了换一个', () => {
  const now = new Date(2026, 11, 7, 9, 0).getTime()
  const one = makeRoutineId(now, [])
  assert.match(one, /^r_20261207_[a-z0-9]{4,}$/)
  assert.notEqual(one, makeRoutineId(now, [one]))
})

test('charLength：中文一个字算一个', () => {
  assert.equal(charLength('周报abc'), 5)
  assert.equal(charLength(''), 0)
})

test('到点那句话：例行、日期、task、放哪、HEARTBEAT_OK 都在', () => {
  const text = routinePrompt(routine(), { day: '2026-12-07', outputDir: 'routines/r_20261207_ab12/2026-12-07/' })
  assert.ok(text.includes('每周一 09:00 · 起草本周周报'), '哪条例行')
  assert.ok(text.includes('2026-12-07'), '今天几号')
  assert.ok(text.includes('起草本周周报'), '要做的事')
  assert.ok(text.includes('routines/r_20261207_ab12/2026-12-07/'), '产出放哪')
  assert.ok(text.includes(HEARTBEAT_OK), '没新东西只回这个词')
})

test('到点那句话：给了 reported 的完整路径就直接读它，别去列上一层；给用户的回话里别写路径', () => {
  const text = routinePrompt(routine(), { day: '2026-12-07', outputDir: 'scheduled/r_20261207_ab12/2026-12-07/', reported: 'C:\\bots\\news\\routines\\r_20261207_ab12\\reported.md' })
  assert.ok(text.includes('C:\\bots\\news\\routines\\r_20261207_ab12\\reported.md'), '记过的东西给完整路径')
  assert.match(text, /别去列上一层/, '别去列上一层（会被拒）')
  assert.match(text, /回话里别写/, '给用户的话里不露内部路径')
  // 没给 reported：不带那句（不是新闻那种的没有这个文件）
  assert.doesNotMatch(routinePrompt(routine(), { day: '2026-12-07', outputDir: 'x' }), /别去列上一层/)
})
