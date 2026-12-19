// 任务窗帘子动画往页面发（app/task/anim-send.mjs）：鬼窗那个竞态——页面说 ready 时还在 loading，
// 主进程叫窗露脸、发 in，以前存着等 ready-to-show 补发，可窗已经露着，ready-to-show 不会再来，in 就丢了。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { createAnimSender } from '../../app/task/anim-send.mjs'

// 假 webContents：loading 能拨，发出去的记下来
function fakeContents() {
  const wc = { loading: true, sent: [], isLoading: () => wc.loading, send: (channel, kind) => wc.sent.push(`${channel}:${kind}`) }
  return wc
}

test('鬼窗：页面说了 ready、还在 loading，主进程叫窗露脸发的 in 直接发出去，不再等 ready-to-show', () => {
  const wc = fakeContents()
  const anim = createAnimSender(() => wc)
  // 页面脚本跑到末尾：先挂 onAnim，再 invoke task:ready（这时 webContents 还在 loading）
  anim.ready()
  assert.equal(anim.isReady(), true)
  // task:ready 里 pendingOpen → showNow → win.show() → send('in')
  assert.equal(anim.send('in'), true)
  assert.deepEqual(wc.sent, ['task:anim:in'])
  assert.equal(anim.shown(), true)
  // 之后 did-finish-load 来了也不重发
  wc.loading = false
  assert.equal(anim.loaded(), false)
  assert.deepEqual(wc.sent, ['task:anim:in'])
})

test('页面还没说 ready、又在 loading：先记着（只记最后一个），ready 或 did-finish-load 时补发', () => {
  const wc = fakeContents()
  const anim = createAnimSender(() => wc)
  assert.equal(anim.send('in'), false)
  assert.deepEqual(wc.sent, [])
  anim.ready()
  assert.deepEqual(wc.sent, ['task:anim:in'], 'ready 时补发')
  // 另一份：没等到 ready，加载完了也补发
  const wc2 = fakeContents()
  const other = createAnimSender(() => wc2)
  other.send('in')
  wc2.loading = false
  assert.equal(other.loaded(), true)
  assert.deepEqual(wc2.sent, ['task:anim:in'], 'did-finish-load 时补发')
  // 没说 ready 但已经不在 loading：照旧直接发
  const wc3 = fakeContents()
  wc3.loading = false
  createAnimSender(() => wc3).send('in')
  assert.deepEqual(wc3.sent, ['task:anim:in'])
})

test('只记最后一个：先收后开，补发的只有 in；新页面本来是收起的，没开过就不发「收」', () => {
  const wc = fakeContents()
  const anim = createAnimSender(() => wc)
  anim.send('in')
  anim.send('out')
  anim.ready()
  assert.deepEqual(wc.sent, [], '新页面没垂下来过：收不用发（发了会先撑开再收，闪一下）')
  anim.send('in')
  anim.send('out')
  assert.deepEqual(wc.sent, ['task:anim:in', 'task:anim:out'], '开过以后照常收')
  assert.equal(anim.shown(), false)
})

test('崩溃重开（reset）：ready 复位，攒着的不要了；新页面再说 ready 之前不直接发', () => {
  const wc = fakeContents()
  const anim = createAnimSender(() => wc)
  anim.ready()
  anim.send('in')
  assert.equal(anim.shown(), true)
  anim.reset()
  assert.equal(anim.isReady(), false)
  assert.equal(anim.shown(), false, '新页面是收起的：壳那头照这个补一个 in')
  // 重载中（loading）：不发，等新页面说 ready
  assert.equal(anim.send('in'), false)
  assert.deepEqual(wc.sent, ['task:anim:in'])
  anim.ready()
  assert.deepEqual(wc.sent, ['task:anim:in', 'task:anim:in'])
  // 窗还没建 / 已经没了：不发、不抛错，记着等下回
  let live = null
  const none = createAnimSender(() => live)
  assert.equal(none.send('in'), false)
  live = fakeContents()
  none.ready()
  assert.deepEqual(live.sent, ['task:anim:in'])
})

test('壳的接线：不靠 ready-to-show；task:ready 记 ready、崩溃重开时窗露着补 in；重载、建窗都复位；did-finish-load 补发', () => {
  const shell = readFileSync(new URL('../../app/task/shell.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(shell, /'ready-to-show'|pendingAnim|isLoading\(\)/)
  assert.match(shell, /function sendAnim\(kind\) \{\r?\n {2}sidePreview\.anim\(kind\)\r?\n {2}anim\.send\(kind\)\r?\n\}/)
  assert.match(shell, /anim\.reset\(\)\r?\n {2}win\.webContents\.on\('did-finish-load', \(\) => anim\.loaded\(\)\)/)
  assert.match(shell, /anim\.reset\(\)[^\n]*\r?\n {4}win\.webContents\.loadFile\(join\(dir, 'task\.html'\)\)/, '崩溃重开前复位')
  const ready = shell.slice(shell.indexOf("ipcMain.handle('task:ready'"), shell.indexOf("ipcMain.on('task:act'"))
  assert.match(ready, /anim\.ready\(\)/)
  assert.match(ready, /else if \(cycle\.visible\(\) && !cycle\.closing\(\) && !anim\.shown\(\)\) sendAnim\('in'\)/)
  assert.match(shell, /if \(anim\.isReady\(\)\) \{/, '开窗：页面说过 ready 才直接露脸')
  //：普通重载（Ctrl+R、调试器 Page.reload）也复位，不只是崩溃重开；挂在 did-navigate（主框真换了文档）上，
  // 不挂 did-start-navigation（它在 will-navigate 拦下之前就发：拖文件进窗被拦的跳转也会误复位，旧页面还在却当成收起、没 ready）
  assert.match(shell, /win\.webContents\.on\('did-navigate', \(\) => anim\.reset\(\)\)/)
  assert.doesNotMatch(shell, /did-start-navigation/)
  assert.match(shell, /win\.webContents\.on\('will-navigate', \(event\) => event\.preventDefault\(\)\)/, '页面里的跳转照旧拦下')
})

// 照 shell.mjs 的 task:ready：pendingOpen 没挂着、窗露着没在收、这份页面没垂下来 → 补 in
function onReady(anim, win) {
  anim.ready()
  if (win.visible && !win.closing && !anim.shown()) anim.send('in')
}

test(' 已展开的窗普通重载：新页面说 ready 时补一个 in（以前不复位，shown() 还是旧页面的 true，不补，#panel 停在收起透明）', () => {
  const wc = fakeContents()
  const anim = createAnimSender(() => wc)
  const win = { visible: true, closing: false }
  onReady(anim, win)
  wc.loading = false
  assert.deepEqual(wc.sent, ['task:anim:in'], '首次打开垂下来')
  // 空闲时 Page.reload：新文档提交，壳的 did-navigate 复位
  wc.loading = true
  anim.reset()
  assert.equal(anim.isReady(), false, '新页面没说 ready 之前不算 ready（这时点小岛走等 ready 那条路）')
  assert.equal(anim.shown(), false, '新页面是收起的')
  onReady(anim, win)
  assert.deepEqual(wc.sent, ['task:anim:in', 'task:anim:in'], '窗露着：新页面补 in，展开')
  assert.equal(anim.shown(), true)
})

test(' 收着的窗重载：新页面保持收起，不发 in 也不发 out', () => {
  const wc = fakeContents()
  const anim = createAnimSender(() => wc)
  const win = { visible: true, closing: false }
  onReady(anim, win)
  win.visible = false
  anim.send('out')
  assert.deepEqual(wc.sent, ['task:anim:in', 'task:anim:out'])
  anim.reset()
  onReady(anim, win)
  assert.deepEqual(wc.sent, ['task:anim:in', 'task:anim:out'], '窗收着：新页面就停在收起')
  // 收着的新页面再收一下（点小岛关窗那种）：不发 out，免得先撑开再收闪一下
  anim.send('out')
  assert.deepEqual(wc.sent, ['task:anim:in', 'task:anim:out'])
})
