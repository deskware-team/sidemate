// 新手引导（小岛带路四步）：怎么往下走、卡上写什么、卡摆在哪；再看接线有没有接上。纯逻辑，不起窗口。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { t } from '../../app/copy/copy.mjs'
import { CARD_WIDTH, STEPS, advance, cardOf, placeCard } from '../../app/guide/steps.mjs'

const work = { x: 0, y: 0, width: 1920, height: 1040 }
const island = { x: 904, y: 0, width: 112, height: 30 }

test('往下走：点「下一步」一步步走，最后一步走完是 -1；直接点了小岛、拖了文件也算，不往回退', () => {
  assert.deepEqual(STEPS, ['here', 'click', 'drop', 'tray'])
  assert.equal(advance(0, 'next'), 1)
  assert.equal(advance(3, 'next'), -1)
  assert.equal(advance(1, 'click'), 2, '第 2 步点了小岛')
  assert.equal(advance(0, 'click'), 2, '第 1 步就点了小岛：跳到拖文件')
  assert.equal(advance(2, 'drop'), 3, '第 3 步拖了文件')
  assert.equal(advance(1, 'drop'), 3)
  assert.equal(advance(3, 'click'), 3, '已经在最后一步：点小岛不往回退')
  assert.equal(advance(2, 'other'), 2)
})

test('卡上的字：标题、说明、按钮（不写第几步）；最后一步只有「知道了」，托盘图标找不到时换一句', () => {
  const first = cardOf(0, t)
  assert.deepEqual(first, { title: t('tour.here.title'), body: t('tour.here.body'), next: t('tour.next'), skip: t('tour.skip') })
  const last = cardOf(3, t)
  assert.equal(last.next, t('tour.done'))
  assert.equal(last.skip, '', '最后一步没有「跳过」')
  assert.equal(cardOf(3, t, { trayFound: false }).body, t('tour.tray.bodyHidden'))
  for (let i = 0; i < STEPS.length; i++) assert.ok(cardOf(i, t).title, `第 ${i + 1} 步有标题`)
})

test('前三步：卡在小岛正下方，箭头朝上对着小岛正中；小岛在屏幕边上时卡收进屏幕、箭头还对着小岛', () => {
  const mid = placeCard({ index: 0, island, work, height: 120 })
  assert.equal(mid.arrow, 'up')
  assert.equal(mid.width, CARD_WIDTH)
  assert.equal(mid.y, island.y + island.height + 4)
  assert.equal(mid.x + mid.arrowAt, island.x + island.width / 2, '箭头对着小岛正中')
  const edge = placeCard({ index: 1, island: { ...island, x: 1900 - 112 }, work, height: 120 })
  assert.ok(edge.x + edge.width <= work.width, '卡没出屏幕')
  assert.ok(edge.arrowAt <= CARD_WIDTH - 24, '箭头不贴到卡的圆角上')
})

test('任务窗开着（第 2 步点了小岛）：卡挪到任务窗旁边，不盖住任务窗；右边放不下就放左边', () => {
  const task = { x: 730, y: 30, width: 460, height: 560 }
  const right = placeCard({ index: 2, island, task, work, height: 120 })
  assert.equal(right.arrow, 'left')
  assert.ok(right.x >= task.x + task.width, '在任务窗右边')
  // 箭头横着指向小岛（不是指着任务窗）：小岛贴着顶边，箭头离小岛正中不超过卡圆角让出的那点
  assert.ok(Math.abs(right.y + right.arrowAt - (island.y + island.height / 2)) <= 24, '箭头没对着小岛')
  assert.ok(right.y >= work.y, '卡没出屏幕顶')
  // 任务栏在顶上（工作区从 56 起）：卡也不跑到任务栏上
  const top = placeCard({ index: 0, island: { ...island, y: 56 }, task: { ...task, y: 86 }, work: { ...work, y: 56 }, height: 120 })
  assert.ok(top.y >= 56 && Math.abs(top.y + top.arrowAt - 71) <= 24)
  const tight = placeCard({ index: 2, island, task: { ...task, x: 1440 }, work, height: 120 })
  assert.equal(tight.arrow, 'right')
  assert.ok(tight.x + tight.width <= 1440, '在任务窗左边')
})

test('第 4 步：卡在托盘图标上方、箭头朝下指着图标；任务栏在上面就放下方；拿不到图标位置就放右下角不画箭头', () => {
  const tray = { x: 1700, y: 1048, width: 24, height: 24 }
  const above = placeCard({ index: 3, island, tray, work, height: 110 })
  assert.equal(above.arrow, 'down')
  assert.equal(above.y + above.height, tray.y - 4)
  assert.equal(above.x + above.arrowAt, tray.x + tray.width / 2)
  const top = placeCard({ index: 3, island, tray: { ...tray, y: 4 }, work: { ...work, y: 40 }, height: 110 })
  assert.equal(top.arrow, 'up')
  const lost = placeCard({ index: 3, island, tray: { x: 0, y: 0, width: 0, height: 0 }, work, height: 110 })
  assert.equal(lost.arrow, 'none')
  assert.equal(lost.x + lost.width, work.width - 8)
})

test('第 4 步：任务栏竖着放（右边 / 左边）：卡放在图标旁边，箭头横着对着图标', () => {
  const narrow = { ...work, x: 0, width: work.width - 60 } // 任务栏 60 宽，竖在右边
  const tray = { x: narrow.width + 18, y: 900, width: 24, height: 24 }
  const right = placeCard({ index: 3, island, tray, work: narrow, height: 110 })
  assert.equal(right.arrow, 'right')
  assert.equal(right.x + right.width, tray.x - 4, '紧挨图标左边')
  assert.equal(right.y + right.arrowAt, tray.y + tray.height / 2, '箭头对着图标正中')
  const wide = { ...work, x: 60, width: work.width - 60 } // 竖在左边
  const left = placeCard({ index: 3, island, tray: { ...tray, x: 18 }, work: wide, height: 110 })
  assert.equal(left.arrow, 'left')
  assert.equal(left.x, 18 + 24 + 4, '紧挨图标右边')
})

test('接线：小岛因全屏程序收成小把手时引导卡藏起来，回来再露；引导的事记进 pet.log', () => {
  const main = readFileSync(new URL('../../app/main/main.mjs', import.meta.url), 'utf8')
  assert.match(main, /tucked: \(\) => pet\?\.tucked\?\.\(\) === true, log: \(event, data\) => pet\?\.log\?\.\(event, data\)/)
  const shell = readFileSync(new URL('../../app/guide/shell.mjs', import.meta.url), 'utf8')
  assert.match(shell, /if \(safe\(tucked\)\) \{\s+if \(win\.isVisible\(\)\) win\.hide\(\)\s+return\s+\}/)
  const pet = readFileSync(new URL('../../app/pet/shell.mjs', import.meta.url), 'utf8')
  assert.match(pet, /tucked: \(\) => scene === 'line', log \}/)
})

test('接线：任务窗已经开着时（关于页「再看一遍」常这样）跳过「点一下会打开任务窗」那步', () => {
  const shell = readFileSync(new URL('../../app/guide/shell.mjs', import.meta.url), 'utf8')
  assert.match(shell, /if \(STEPS\[next\] === 'click' && safe\(taskBounds\)\) next = advance\(next, 'click'\)/)
  assert.equal(advance(1, 'click'), STEPS.indexOf('drop'), '跳过以后落在「拖文件」那步')
})

test('接线：0.5 起小岛出场以后不再自己弹引导（首次运行的「快速使用」教过了，不教两遍）；关于页能再看一遍；点小岛、拖文件告诉引导', () => {
  const main = readFileSync(new URL('../../app/main/main.mjs', import.meta.url), 'utf8')
  // 出场只有一个口子：首次运行两处、配好模型后第一次出场一处都用它，里面不开引导
  const intro = main.match(/function playIntro\(\) \{[\s\S]*?\n\}/)?.[0] || ''
  assert.match(intro, /pet\?\.playIntro\?\.\(\)/)
  assert.doesNotMatch(main, /guide\?\.start\(\)|introThenTour|endIntro/, '不能再有出场后自己弹的引导')
  assert.equal((main.match(/begin\(\{ playIntro, afterIntro: \(\) => task\?\.open\(\) \}\)/g) || []).length, 2, '首次运行两处（出场放完打开任务窗，12-10 王老板）')
  assert.match(main, /void playIntro\(\)/, '配好模型后第一次出场')
  assert.doesNotMatch(readFileSync(new URL('../../app/pet/shell.mjs', import.meta.url), 'utf8'), /endIntro/, '给引导让位的「先收回小条」用不上了')
  assert.match(main, /guide\?\.saw\('click'\)/)
  assert.match(main, /guide\?\.saw\('drop'\)/)
  const preload = readFileSync(new URL('../../app/settings/preload.cjs', import.meta.url), 'utf8')
  assert.match(preload, /tourReplay: \(\) => ipcRenderer\.send\('guide:replay'\)/)
  const guide = readFileSync(new URL('../../app/guide/shell.mjs', import.meta.url), 'utf8')
  // 再看一遍放的是首次运行的「快速使用」动画（12-11），不是这四步卡
  assert.match(guide, /ipcMain\.on\('guide:replay', \(\) => replayIntro\(\)\)/)
  const byokShell = readFileSync(new URL('../../app/byok/shell.mjs', import.meta.url), 'utf8')
  assert.match(byokShell, /export function replayIntro\(\) \{\s*bind\(\)\s*open\(\{ replay: true \}\)/)
  assert.match(byokShell, /view: replay \? 'replay' : 'first'/)
  const byokPage = readFileSync(new URL('../../app/byok/page.js', import.meta.url), 'utf8')
  assert.match(byokPage, /const REPLAY = new URLSearchParams\(location\.search\)\.get\('view'\) === 'replay'/)
  // 卡上两个按钮只认自己那个窗口发来的
  assert.match(guide, /ipcMain\.on\('guide:next', \(event\) => \{ if \(mine\(event\)\) go\('next'\) \}\)/)
  assert.match(guide, /ipcMain\.on\('guide:skip', \(event\) => \{ if \(mine\(event\)\) stop\('skip'\) \}\)/)
})
