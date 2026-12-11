// bot 这一轮做完给的「要登录」（app/task/bot-asks.mjs）和页面要的字（app/task/view.mjs 的 asks）
import assert from 'node:assert/strict'
import test from 'node:test'
import { createBotAsks, loginTools, showPageTools } from '../../app/task/bot-asks.mjs'
import { toTaskView } from '../../app/task/view.mjs'
import { createTask } from '../../app/task/state.mjs'
import { t } from '../../app/copy/copy.mjs'

test('三个工具都在：need_login、show_page、ask_user（suggest_next 12-08 去掉了）；说明是中文、讲了别自己填密码；调了没有的工具是错', async () => {
  const asks = createBotAsks()
  assert.deepEqual(asks.tools().map((one) => one.name), ['need_login', 'show_page', 'ask_user'])
  assert.equal((await asks.call('desk', 'suggest_next', { items: [] })).isError, true)
  assert.match(loginTools()[0].description, /密码/)
  assert.match(showPageTools()[0].description, /网页卡/)
})

test('need_login：记下网站（太长截断）、变了就通知；没给网站是错；清掉、点了我来、不用了', async () => {
  const changed = []
  const asks = createBotAsks({ onChange: (botId) => changed.push(botId) })
  assert.equal((await asks.call('desk', 'need_login', {})).isError, true)
  const done = await asks.call('desk', 'need_login', { site: '  政务服务网  ' })
  assert.equal(done.text, t('login.toolDone'))
  assert.deepEqual(asks.of('desk').login, { site: '政务服务网', going: false })
  assert.deepEqual(asks.of('news').login, null, '各 bot 各记各的')
  assert.deepEqual(changed, ['desk'])
  await asks.call('desk', 'need_login', { site: '一'.repeat(30) })
  assert.equal(asks.of('desk').login.site.length, 20)
  assert.equal(asks.going('desk'), true)
  assert.equal(asks.of('desk').login.going, true)
  assert.equal(asks.going('news'), false, '没在等登录的 bot：点了也不算')
  assert.ok(asks.dropLogin('desk'))
  assert.equal(asks.dropLogin('desk'), null, '收过了再收：不算')
})

test('show_page：只认 http/https 的网址；note 裁长；一轮里只留最后一次；新的一轮清掉', async () => {
  const asks = createBotAsks()
  assert.equal((await asks.call('desk', 'show_page', {})).isError, true, '没给网址')
  assert.equal((await asks.call('desk', 'show_page', { url: 'ftp://example.com/a' })).isError, true, '不是 http')
  assert.equal((await asks.call('desk', 'show_page', { url: 'file:///C:/x' })).isError, true, '不是 http')
  assert.equal((await asks.call('desk', 'show_page', { url: '不是网址' })).isError, true)
  const done = await asks.call('desk', 'show_page', { url: '  https://example.com/a  ', note: '  这是表  ' })
  assert.equal(done.text, t('showPage.toolDone'))
  assert.deepEqual(asks.takePage('desk'), { url: 'https://example.com/a', note: '这是表' })
  assert.equal(asks.takePage('desk'), null, '取走了就没有了')
  // 一轮里调多次：只留最后一次
  await asks.call('desk', 'show_page', { url: 'https://example.com/a' })
  await asks.call('desk', 'show_page', { url: 'https://example.com/b' })
  assert.equal(asks.takePage('desk').url, 'https://example.com/b')
  // note 最多 40 个字
  await asks.call('desk', 'show_page', { url: 'https://example.com/c', note: '一'.repeat(50) })
  assert.equal(asks.takePage('desk').note.length, 40)
  // 新的一轮：上一轮给的作废
  await asks.call('desk', 'show_page', { url: 'https://example.com/d' })
  asks.clear('desk')
  assert.equal(asks.takePage('desk'), null, '清掉了')
})

test('视图：干活时不摆；有登录卡给字（点没点过我来不一样）；什么都没有是 null', () => {
  const idle = createTask()
  const asks = { login: { site: '政务服务网', going: false } }
  const view = toTaskView(idle, { asks })
  assert.equal('next' in view.asks, false, '「下一步」不再摆')
  assert.equal(view.asks.login.text, t('flow.loginAsk', { site: '政务服务网' }))
  assert.equal(view.asks.login.go, t('flow.loginGo'))
  assert.equal(toTaskView(idle, { asks: { login: { site: 'x', going: true } } }).asks.login.text, t('flow.loginGoing'))
  assert.equal(toTaskView({ ...idle, phase: 'working' }, { asks }).asks, null)
  assert.equal(toTaskView(idle, { asks: { login: null } }).asks, null)
  assert.equal(toTaskView(idle, {}).asks, null)
})
