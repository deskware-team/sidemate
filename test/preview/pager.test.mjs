// 分页文档后面的页一批一批往后要（app/preview/model.mjs 的 createPager）：
// 换一份看的时候，上一份还在路上的批次作废，也不占着「正在要」——新那份马上从自己的第一批要起。
// 原来的毛病：30 页的文档还在要 2–20 页时点到另一份分页文档，新那份一直停在第 1 页。

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createPager } from '../../app/preview/model.mjs'

const PAGE = readFileSync(fileURLToPath(new URL('../../app/preview/page.js', import.meta.url)), 'utf8')

// 假的 preview.pages：每次调用记下来，回包由测试自己决定什么时候给
function fakeFetch() {
  const calls = []
  const fetchPages = (path, pages) => new Promise((resolve, reject) => { calls.push({ path, pages, resolve, reject }) })
  return { calls, fetchPages }
}
const images = (pages) => ({ ok: true, images: pages.map((page) => ({ page })) })
const tick = () => new Promise((resolve) => setImmediate(resolve))

test('一份文档：一批一批按顺序要，要到了按顺序交出去', async () => {
  const { calls, fetchPages } = fakeFetch()
  const got = []
  const pager = createPager(fetchPages)
  void pager.start('C:/t/甲.pdf', [[2, 3], [4, 5]], (list) => got.push(...list.map((one) => one.page)))
  assert.equal(calls.length, 1)
  assert.equal(calls[0].path, 'C:/t/甲.pdf')
  assert.deepEqual(calls[0].pages, [2, 3])
  calls[0].resolve(images([2, 3]))
  await tick()
  // 同一时间只要一批：第一批回来了才要第二批
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[1].pages, [4, 5])
  calls[1].resolve(images([4, 5]))
  await tick()
  assert.deepEqual(got, [2, 3, 4, 5])
  assert.equal(calls.length, 2)
})

test('甲还在要 2–20 页时换到乙：乙马上要自己的页，甲的批次回来了也不要', async () => {
  const { calls, fetchPages } = fakeFetch()
  const got = []
  const pager = createPager(fetchPages)
  void pager.start('C:/t/甲.pdf', [[2, 3], [4, 5]], (list) => got.push(...list.map((one) => `甲${one.page}`)))
  assert.equal(calls.length, 1)
  // 换一份：页面 select() 先 stop，等主进程回了第 1 页再 start
  pager.stop()
  void pager.start('C:/t/乙.pdf', [[2, 3], [4, 5]], (list) => got.push(...list.map((one) => `乙${one.page}`)))
  // 乙不用等甲那一批回来
  assert.equal(calls.length, 2)
  assert.equal(calls[1].path, 'C:/t/乙.pdf')
  assert.deepEqual(calls[1].pages, [2, 3])
  // 甲那一批这时才回来：扔掉，也不去要甲剩下的、不多要乙的
  calls[0].resolve(images([2, 3]))
  await tick()
  assert.equal(calls.length, 2)
  calls[1].resolve(images([2, 3]))
  await tick()
  assert.equal(calls.length, 3)
  assert.equal(calls[2].path, 'C:/t/乙.pdf')
  assert.deepEqual(calls[2].pages, [4, 5])
  calls[2].resolve(images([4, 5]))
  await tick()
  assert.deepEqual(got, ['乙2', '乙3', '乙4', '乙5'])
})

test('换走以后、新那份还没开始要之前，上一份的批次回来了：扔掉，什么都不再要', async () => {
  const { calls, fetchPages } = fakeFetch()
  const got = []
  const pager = createPager(fetchPages)
  void pager.start('C:/t/甲.pdf', [[2, 3], [4, 5]], (list) => got.push(...list))
  pager.stop()
  calls[0].resolve(images([2, 3]))
  await tick()
  assert.equal(calls.length, 1)
  assert.deepEqual(got, [])
  // 新那份照常要
  void pager.start('C:/t/乙.pdf', [[2]], (list) => got.push(...list.map((one) => one.page)))
  assert.equal(calls.length, 2)
  calls[1].resolve(images([2]))
  await tick()
  assert.deepEqual(got, [2])
})

test('要页失败（回包不对、或者直接抛错）：这一份后面的不要了，下一份照常', async () => {
  const { calls, fetchPages } = fakeFetch()
  const pager = createPager(fetchPages)
  void pager.start('C:/t/甲.pdf', [[2], [3]], () => {})
  calls[0].resolve({ ok: false, code: 'failed' })
  await tick()
  assert.equal(calls.length, 1)
  void pager.start('C:/t/乙.pdf', [[2], [3]], () => {})
  calls[1].reject(new Error('窗口关了'))
  await tick()
  assert.equal(calls.length, 2)
  // 抛过错也不会一直占着「正在要」
  void pager.start('C:/t/丙.pdf', [[2]], () => {})
  assert.equal(calls.length, 3)
  assert.equal(calls[2].path, 'C:/t/丙.pdf')
})

test('页面：换一份看和收摆设时都 stop，分页文档用 pager.start 往后要', () => {
  const select = PAGE.slice(PAGE.indexOf('async function select('), PAGE.indexOf('async function init('))
  assert.match(select, /token \+= 1\s*\n[\s\S]{0,200}?\s*pager\.stop\(\)\s*\n\s*sheetPager\.stop\(\)/)
  const reset = PAGE.slice(PAGE.indexOf('function resetView('), PAGE.indexOf('function render('))
  assert.match(reset, /pager\.stop\(\)/)
  assert.match(reset, /sheetPager\.stop\(\)/)
  assert.match(PAGE, /pager\.start\(current\.path, pageBatches\(total\)\.slice\(1\)/)
  // 老的那套（一个全局的 loadingBatch，过期的回包直接 return）不留
  assert.equal(/loadingBatch/.test(PAGE), false)
})

test('批次也可以是一段一段的东西（Excel 大表的 { sheet, range }）：原样交给 fetch', async () => {
  const { calls, fetchPages } = fakeFetch()
  const got = []
  const pager = createPager(fetchPages)
  void pager.start('C:/t/大表.xlsx', [{ sheet: '明细', range: 'A196:F780' }, { sheet: '明细', range: 'A781:F1365' }], (list) => got.push(...list))
  assert.deepEqual(calls[0].pages, { sheet: '明细', range: 'A196:F780' })
  calls[0].resolve({ ok: true, images: [{ page: 0 }] })
  await tick()
  assert.deepEqual(calls[1].pages, { sheet: '明细', range: 'A781:F1365' })
})
