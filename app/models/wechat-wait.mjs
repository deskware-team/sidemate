// 微信扫码登录：等小程序那边绑好、取走凭据、登录上，这件事在主进程里做。
// 以前是扫码弹窗自己隔几秒问一次服务器：12-11 实机，弹窗问了一次就再没问过（手机上绑好了，
// 小程序等了 30 秒电脑没来取，电脑也没登上）。弹窗那头的计时停了、页面报了错、弹窗被关了，都会这样。
// 现在主进程拿着 poll 那把钥匙一直问到绑好或者过期，弹窗关了也照问；页面只来问「现在怎样了」。
// 同一时间只等一个码：再开一次扫码（换了码）就不等旧的了。
// 绑好那一下：onBound(key) 存凭据（首次运行、设置窗各存各的），再告诉 onDone，窗口那头据此往下走。
// 不碰 electron：start / poll / 计时都从外面给，拿假的就能测。

import { appendFileSync, mkdirSync } from 'node:fs'
import { dataPaths } from '../paths.mjs'
import { wechatPoll } from './sidepass-account.mjs'

const clampEvery = (seconds) => Math.min(10, Math.max(2, Number(seconds) || 3)) * 1000

export function createWechatWait({ poll, log = () => {}, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let run = null

  function stop(why) {
    if (!run) return
    clearTimer(run.timer)
    if (run.status === 'waiting') log('wechat-wait-stop', { why })
    run = null
  }

  function finish(one, status) {
    one.status = status
    clearTimer(one.timer)
    one.timer = null
    log('wechat-wait-end', { status, polls: one.polls })
    try { one.onDone?.(status) } catch { /* 窗口没了不误事 */ }
  }

  function schedule(one) {
    one.timer = setTimer(() => { void tick(one) }, one.every)
    one.timer?.unref?.()
  }

  async function tick(one) {
    if (run !== one || one.status !== 'waiting') return
    if (now() / 1000 > one.expiresAt) return finish(one, 'expired')
    let back = null
    try { back = await poll(one.poll) } catch (error) { back = { status: 'other', error: error?.message || '' } }
    if (run !== one || one.status !== 'waiting') return
    one.polls += 1
    const status = back?.status || 'other'
    if (status !== one.last) { log('wechat-wait-poll', { status, polls: one.polls }); one.last = status }
    if (status === 'bound' && typeof back.key === 'string' && back.key) {
      let saved = null
      try { saved = await one.onBound(back.key) } catch (error) { saved = { ok: false, error: error?.message || '' } }
      if (run !== one) return
      if (saved?.ok !== true) log('wechat-wait-save-failed', { error: String(saved?.error || saved?.kind || '') })
      return finish(one, saved?.ok === true ? 'bound' : 'other')
    }
    if (status === 'expired') return finish(one, 'expired')
    // 连不上、服务器一时出错：接着问，到过期为止
    schedule(one)
  }

  return {
    // started：wechatStart 的回包（ok、poll、expiresAt、interval）。onBound(key) 回 { ok }；onDone(status) 绑好 / 过期 / 存不上时叫一声
    watch(started, { onBound, onDone } = {}) {
      stop('replaced')
      if (!started?.ok || !started.poll || typeof onBound !== 'function') return
      run = { poll: started.poll, expiresAt: Number(started.expiresAt) || 0, every: clampEvery(started.interval), status: 'waiting', polls: 0, last: '', timer: null, onBound, onDone }
      log('wechat-wait-start', { expiresIn: Math.round(run.expiresAt - now() / 1000), every: run.every })
      schedule(run)
    },
    // 页面来问：waiting / bound / expired / other；没在等（没开过、换了窗口）回 idle
    status() { return run ? run.status : 'idle' },
    stop,
  }
}

// 主进程一份：首次运行窗和设置窗共用（同一时间只等一个码）。每一步记在 data\settings.log（不写码、不写凭据）
function logLine(event, data = {}) {
  try {
    const paths = dataPaths()
    mkdirSync(paths.dir, { recursive: true })
    appendFileSync(paths.settingsLog, `${JSON.stringify({ t: Date.now(), event, ...data })}\n`)
  } catch { /* 日志坏了不能误事 */ }
}
export const wechatWaiter = createWechatWait({ poll: (token) => wechatPoll({ poll: token }), log: logLine })
