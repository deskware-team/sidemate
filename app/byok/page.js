// 这一页跑在沙箱渲染进程里，引不了带 node 模块的 first.mjs；
// 「能不能点」这条小规矩在这里照 first.mjs 的 canSubmit 再写一份，主进程那边也会再拦一遍。
import { paint, t } from '../copy/copy.mjs'
import { createCodeBoxes, looksLikeCode } from '../settings/code-boxes.js'
import { renderDoc } from '../settings/doc-view.js'
import { createDemo } from './demo.js'

// 页面里写死的字换成文案表里的那一份（窗口第一次显示前调一次）
paint(document)

// 右上角的圆形关闭按钮：窗口没有系统标题栏，关窗走这里
document.getElementById('win-close').addEventListener('click', () => window.close())
function canSubmit(key, busy) {
  return busy !== true && String(key ?? '').trim() !== ''
}

const boot = await window.byok.boot()

function show(id) {
  for (const section of document.querySelectorAll('#wizard > section')) section.hidden = section.id !== id
}

// 第三步那句话：小岛冒的那一行，这里说同一句
function showHint(hint) {
  document.querySelector('#hint').textContent = hint || boot.hint
}

// 任何一种选成了：去第三页「快速使用」，小动画从第 1 步播起。小岛开场等点「开始用」再放
async function toIntro(message) {
  document.querySelector('#ok').textContent = message || ''
  show('intro')
  setStep(0)
}

// 结果行下面能展开的「详情」：服务商回的原话（英文、request_id）收在里面，第一眼只看人话那句
function showDetail(result, detail) {
  const old = result.nextElementSibling?.classList.contains('detail') ? result.nextElementSibling : null
  if (!detail) { old?.remove(); return }
  const box = old || document.createElement('details')
  box.className = 'detail'
  const head = document.createElement('summary')
  head.textContent = t('probe.detail')
  const text = document.createElement('p')
  text.textContent = detail
  box.replaceChildren(head, text)
  if (!old) result.after(box)
}

// 「测一下」「用它开始」一类按钮：能不能点照上面的 canSubmit 算，忙时不许再点；
// 不带钥匙框的按钮（如「配好了」）只看忙闲，传个非空的常量进去
function bindSubmit(button, input, result, run) {
  const current = () => (input ? input.value : t('firstRun.noKeyNeeded'))
  const refresh = () => {
    button.disabled = !canSubmit(current(), button.dataset.busy === '1')
  }
  if (input) input.addEventListener('input', refresh)
  button.addEventListener('click', async () => {
    if (!canSubmit(current(), button.dataset.busy === '1')) return
    button.dataset.busy = '1'
    refresh()
    if (result) { result.classList.remove('bad'); result.textContent = t('firstRun.testing'); showDetail(result, '') }
    try {
      await run()
    } finally {
      button.dataset.busy = ''
      refresh()
    }
  })
  refresh()
}

// 密钥获取教程小页：标题、开头、编号步骤、结尾；带链接的那步能开官方页面
async function showGuide(which, backTo) {
  const guide = await window.byok.guide(which)
  document.querySelector('#guide-title').textContent = guide.title
  document.querySelector('#guide-intro').textContent = guide.intro
  const list = document.querySelector('#guide-steps')
  list.replaceChildren()
  for (const step of guide.steps) {
    const item = document.createElement('li')
    const col = document.createElement('div')
    col.className = 'guide-col'
    const text = document.createElement('span')
    text.className = 'step-text'
    text.textContent = step.text
    col.append(text)
    if (step.url) {
      const open = document.createElement('button')
      open.className = 'link'
      open.type = 'button'
      open.textContent = t('guide.openOfficial')
      open.addEventListener('click', () => window.byok.openUrl(step.url))
      col.append(open)
    }
    item.append(col)
    list.append(item)
  }
  document.querySelector('#guide-outro').textContent = guide.outro
  document.querySelector('#guide-back').dataset.back = backTo
  show('guide')
}

// 第一页底下的《隐私与使用声明》：在首次运行这一页里弹一个只读的框（不另开设置窗）。
// 全文跟设置里「关于」页看的是同一份（主进程那边读的 PRIVACY.md）
async function showPrivacy() {
  const text = await window.byok.openPrivacy().catch(() => '')
  const box = document.querySelector('#pv-text')
  if (text) renderDoc(box, 'PRIVACY.md', text)
  else box.textContent = t('aboutPage.docMissing')
  document.querySelector('#privacy').hidden = false
  document.querySelector('#pv-close').focus()
}

// 第一页：小岛、招呼、三句话（字在 page.html 的 data-t 里），看完点下一步
function initAbout() {
  document.querySelector('#start').addEventListener('click', () => show('model'))
  document.querySelector('#about-privacy').addEventListener('click', () => { void showPrivacy() })
  document.querySelector('#pv-close').addEventListener('click', () => { document.querySelector('#privacy').hidden = true })
  // 伙伴按内容找文件的范围（0.5.1）：只在 Windows 上摆；勾掉一个就从范围里去掉，三个都勾掉就是不找（设置「能力」里随时能改）
  const box = document.querySelector('#find-scope')
  window.byok.findScopes().then((got) => {
    if (!got?.supported) return
    for (const input of box.querySelectorAll('input[data-place]')) {
      input.checked = got.places?.[input.dataset.place] !== false
      input.addEventListener('change', () => { void window.byok.findScopeSet(input.dataset.place, input.checked) })
    }
    box.hidden = false
  }).catch(() => {})
}

// 第二页底下那句「已配好：…」和「下一步」：照 boot 里配好了没有
function markModel() {
  document.querySelector('#model-done').textContent = boot.ready === true ? boot.done || '' : ''
  document.querySelector('#model-next').disabled = boot.ready !== true
}

// 快速使用点「‹ 上一步」退回第二页：再问一遍配好了没有（刚登的通行证、测通的密钥、存好的自定义都算），
// 配好了「下一步」能点、直接回快速使用，不用重新同意须知、重新输码；上回试错留下的红字和详情清掉
async function backToModel() {
  show('model')
  const result = document.querySelector('#deepseek-result')
  result.textContent = ''
  showDetail(result, '')
  const now = await window.byok.boot().catch(() => null)
  if (now) Object.assign(boot, { ready: now.ready, done: now.done })
  markModel()
}

// 第二步：推荐一块 + 其他方式三块
function initModel() {
  const input = document.querySelector('#deepseek-key')
  const result = document.querySelector('#deepseek-result')
  bindSubmit(document.querySelector('#deepseek-test'), input, result, async () => {
    // 贴进来的是体验码：不拿去当密钥试，带去通行证（须知 → 输码那屏，码替她填好）
    if (looksLikeCode(input.value)) {
      pendingCode = input.value
      input.value = ''
      result.textContent = '' // 不是在测密钥：「测试中…」别留着，从须知页返回时第二屏是干净的
      document.querySelector('#pass-code-note').hidden = false
      await openPass()
      return
    }
    const back = await window.byok.saveDeepseek(input.value)
    if (!back.ok) {
      result.textContent = back.message
      result.classList.add('bad') // 没成：红字一句，不是灰色小字（12-10 李老师）
      showDetail(result, back.detail)
      return
    }
    input.value = ''
    await toIntro(back.message)
  })
  document.querySelector('#deepseek-guide').addEventListener('click', () => showGuide('deepseek', 'model'))
  document.querySelector('#to-pass').addEventListener('click', () => openPass())
  document.querySelector('#model-prev').addEventListener('click', () => show('about'))
  // 已经有能用的模型（升级上来的、或者快速使用退回来的）：说一句配好了哪个，「下一步」直接去第三页（顶上那句照旧留着）
  markModel()
  document.querySelector('#model-next').addEventListener('click', () => {
    if (boot.ready !== true) return
    show('intro')
    setStep(0)
  })
  // 自己配置：在这个窗口里配，不再另开窗
  document.querySelector('#to-custom').addEventListener('click', () => show('custom'))
  document.querySelector('#guide-back').addEventListener('click', (event) => {
    show(event.currentTarget.dataset.back || 'model')
  })
}

// 桌伴通行证：先看须知，全文滚到底才能勾，勾了才能「同意，继续」
let termsLoaded = false
// 第二屏密钥框里认出来的体验码（12-10 李老师 P0）：同意须知以后不走扫码，直接进输码那屏、替她填好
let pendingCode = ''
async function openPass() {
  show('pass')
  if (termsLoaded) return
  termsLoaded = true
  const text = await window.byok.passTerms()
  const box = document.querySelector('#pass-terms')
  box.replaceChildren(...String(text || '').split(/\n\s*\n/).filter((one) => one.trim()).map((one) => {
    const p = document.createElement('p')
    p.textContent = one.trim()
    return p
  }))
  checkScrolled()
}
function checkScrolled() {
  const box = document.querySelector('#pass-terms')
  if (box.scrollTop + box.clientHeight < box.scrollHeight - 4) return
  document.querySelector('#pass-agree').disabled = false
  document.querySelector('#pass-scroll-hint').hidden = true
}
function initPass() {
  const agree = document.querySelector('#pass-agree')
  const go = document.querySelector('#pass-continue')
  document.querySelector('#pass-back').addEventListener('click', () => {
    // 退回第二屏：密钥框里认出来的那个码不用了，须知页顶上那句也收掉（不然下次从「其他方式」进来还挂着）
    pendingCode = ''
    document.querySelector('#pass-code-note').hidden = true
    show('model')
  })
  document.querySelector('#pass-terms').addEventListener('scroll', checkScrolled)
  agree.addEventListener('change', () => { go.disabled = !agree.checked })
  // 同意以后：服务器开关开着先微信扫码（底下能换成输码）；关着（小程序还没发布）、问不到就直接输体验码
  go.addEventListener('click', async () => {
    if (!agree.checked) return
    go.disabled = true
    const cfg = await window.byok.passConfig().catch(() => null)
    go.disabled = !agree.checked
    if (pendingCode) {
      show('code')
      boxes.set(pendingCode)
      pendingCode = ''
      boxes.focus()
      return
    }
    if (cfg && cfg.wechatLogin === true) openWechat()
    else { show('code'); boxes.focus() }
  })
  // 体验码四个格子：四格都满了「用这个码」才亮，在格子里按回车等于点它
  const boxes = createCodeBoxes({ onEnter: () => document.querySelector('#pass-use').click() })
  document.querySelector('#pass-code').append(boxes.el)
  // 「还差几位」写在按钮下面：四格没输满时一眼看见自己少输了几位
  document.querySelector('#code .keyrow').after(boxes.hint)
  const input = boxes.asInput()
  const result = document.querySelector('#pass-result')
  document.querySelector('#code-back').addEventListener('click', () => show(wechatShown ? 'wechat' : 'pass'))
  document.querySelector('#wechat-back').addEventListener('click', () => { stopWechat(); show('pass') })
  document.querySelector('#wx-use-code').addEventListener('click', () => { stopWechat(); show('code'); boxes.focus() })
  document.querySelector('#wx-again').addEventListener('click', () => beginWechat())
  bindSubmit(document.querySelector('#pass-use'), input, result, async () => {
    const back = await window.byok.passLogin(input.value)
    if (!back.ok) {
      result.textContent = back.message
      result.classList.add('bad') // 没成：红字一句，不是灰色小字（12-10 李老师）
      return
    }
    boxes.clear()
    await toIntro(back.message)
  })
}

// 微信扫码：要一个设备码，每 3 秒问一次小程序那边绑好没有；10 分钟过期就让换一个。
// 绑好了跟输码成功一样往下走（toIntro）
let wechatShown = false
let wechatTimer = null
let wechatRun = 0
// 正在等的那一轮（拿到设备码以后才有）：主进程说登录上了，只认这一轮
let wechatWaiting = -1
function stopWechat() { clearTimeout(wechatTimer); wechatTimer = null; wechatRun++ }
// 主进程那头等到绑好、凭据已经存好（byok:wechat-done）：不管这边还在不在问，往下走
window.byok.onWechatDone(() => {
  if (wechatWaiting !== wechatRun) return
  stopWechat()
  void toIntro('')
})
// 等小程序码图加载好（data: 图一般马上就好）；最多等 5 秒，加载不出来也往下走
function imageReady(img, src) {
  return new Promise((resolve) => {
    const done = () => { clearTimeout(cap); img.onload = null; img.onerror = null; resolve() }
    const cap = setTimeout(done, 5000)
    img.onload = done
    img.onerror = done
    if (src) img.src = src
    else done()
  })
}
function openWechat() {
  wechatShown = true
  show('wechat')
  beginWechat()
}
async function beginWechat() {
  stopWechat()
  const run = wechatRun
  const status = document.querySelector('#wx-status')
  const again = document.querySelector('#wx-again')
  const steps = document.querySelector('#wx-steps')
  const wrap = document.querySelector('#wechat .wx-wrap')
  const qr = document.querySelector('#wx-qr')
  // 码要几秒才拿得到：拿到之前码那块和右边几行是扫光的灰条，小程序码图和设备码都好了再一起出来
  const loading = (on) => { wrap.classList.toggle('loading', on); wrap.setAttribute('aria-busy', on ? 'true' : 'false') }
  again.hidden = true
  status.textContent = ''
  document.querySelector('#wx-code').textContent = ''
  qr.removeAttribute('src')
  loading(true)
  const s = await window.byok.wechatStart().catch(() => null)
  if (run !== wechatRun) return
  if (!s || !s.ok) {
    loading(false)
    status.textContent = t(s?.kind === 'busy' ? 'firstRun.wxBusy' : 'firstRun.wxError')
    again.hidden = false
    return
  }
  await imageReady(qr, s.qr || s.fallbackQr || '')
  if (run !== wechatRun) return
  loading(false)
  const items = s.qr ? ['firstRun.wxStepScan'] : ['firstRun.wxStep1', 'firstRun.wxStep2']
  steps.replaceChildren(...items.map((key) => { const li = document.createElement('li'); li.textContent = t(key); return li }))
  document.querySelector('#wx-code').textContent = s.code
  status.textContent = t('firstRun.wxWaiting')
  wechatWaiting = run
  const every = Math.min(10, Math.max(2, s.interval || 3)) * 1000
  const tick = async () => {
    if (run !== wechatRun) return
    if (Date.now() / 1000 > (s.expiresAt || 0)) { status.textContent = t('firstRun.wxExpired'); again.hidden = false; return }
    const r = await window.byok.wechatPoll(s.poll).catch(() => null)
    if (run !== wechatRun) return
    if (r?.status === 'bound') { stopWechat(); await toIntro(''); return }
    if (r?.status === 'expired') { status.textContent = t('firstRun.wxExpired'); again.hidden = false; return }
    wechatTimer = setTimeout(tick, every)
  }
  wechatTimer = setTimeout(tick, every)
}

// 「自己配置」：格式、地址、密钥、模型 ID 都在这一页填。
// 「测试」只测不存；「保存」测没测通都存下、设为默认，跟以前测通了一样接着往下走
// （最后一次测试没通、那几格也没改过，第三页上写一句「没测通，先存下了」）
function initCustom() {
  const result = document.querySelector('#custom-result')
  const seg = document.querySelector('#c-protocol')
  seg.addEventListener('click', (event) => {
    const b = event.target.closest('button[data-v]')
    if (!b) return
    for (const one of seg.querySelectorAll('button')) one.classList.toggle('on', one === b)
  })
  document.querySelector('#custom-back').addEventListener('click', () => show('model'))
  const value = (id) => document.querySelector(id).value
  const input = () => ({
    name: value('#c-name'),
    protocol: seg.querySelector('button.on')?.dataset.v || 'openai',
    baseUrl: value('#c-url'),
    key: value('#c-key'),
    modelId: value('#c-model'),
    contextWindow: value('#c-context'),
    maxOutput: value('#c-max'),
  })
  // 最后一次测试测的是哪份、通没通
  let last = null
  bindSubmit(document.querySelector('#custom-test'), null, result, async () => {
    const sent = input()
    const back = await window.byok.probeCustom(sent)
    last = { mark: JSON.stringify(sent), ok: back?.ok === true }
    result.textContent = (back && back.message) || t('probe.failFirst')
    result.classList.add('bad') // 没成：红字一句，不是灰色小字（12-10 李老师）
    showDetail(result, back?.ok === true ? '' : back?.detail)
  })
  // 保存不测，结果行上不写「测试中…」
  bindSubmit(document.querySelector('#custom-save'), null, null, async () => {
    result.textContent = ''
    showDetail(result, '')
    const sent = input()
    const tested = last && last.mark === JSON.stringify(sent) ? (last.ok ? 'ok' : 'failed') : ''
    const back = await window.byok.saveCustom(sent, tested)
    if (!back || !back.ok) {
      result.textContent = (back && back.message) || t('common.saveFailed')
      result.classList.add('bad') // 没成：红字一句，不是灰色小字（12-10 李老师）
      return
    }
    document.querySelector('#c-key').value = ''
    await toIntro(back.message || '')
  })
}

// 第三页「快速使用」：一步一个小动画，一句话、一排小圆点。点「下一步」往后看，小圆点能跳；
// 看到最后一步「开始用」才能点。「跳过」跟「开始用」一样：放小岛开场（滑下来冒「你好，我是桌伴」），关窗
const STEP_LINES = ['firstRun.howStep1', 'firstRun.howStep2', 'firstRun.howStep3', 'firstRun.howStep4', 'firstRun.howStep5', 'firstRun.howStep6']
let demo = null
let seen = 0
function setStep(g) {
  if (!demo) return
  seen = Math.max(seen, g)
  document.querySelector('#step-line').textContent = t(STEP_LINES[g] || STEP_LINES[0])
  for (const dot of document.querySelectorAll('#dots button')) {
    if (Number(dot.dataset.g) === g) dot.setAttribute('aria-current', 'step')
    else dot.removeAttribute('aria-current')
  }
  const last = demo.groups - 1
  const next = document.querySelector('#step-next')
  next.hidden = g >= last
  next.dataset.g = String(g + 1)
  if (seen >= last) document.querySelector('#done').disabled = false
  demo.play(g)
}
function initIntro() {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  demo = createDemo(document.querySelector('#demo'), { reduced })
  const dots = document.querySelector('#dots')
  for (let g = 0; g < demo.groups; g++) {
    const dot = document.createElement('button')
    dot.type = 'button'
    dot.dataset.g = String(g)
    dot.setAttribute('aria-label', t('firstRun.howDot', { n: g + 1 }))
    dot.addEventListener('click', () => setStep(g))
    dots.append(dot)
  }
  document.querySelector('#step-next').addEventListener('click', (event) => setStep(Number(event.currentTarget.dataset.g) || 0))
  document.querySelector('#intro-prev').addEventListener('click', () => { demo.stop(); void backToModel() })
  const done = document.querySelector('#done')
  const skip = document.querySelector('#skip')
  const begin = async () => {
    done.disabled = true
    skip.disabled = true
    demo.stop()
    try { showHint(await window.byok.playIntro()) } finally { window.byok.close() }
  }
  done.addEventListener('click', begin)
  skip.addEventListener('click', begin)
}

initAbout()
initModel()
initPass()
initCustom()
initIntro()
if (boot.step === 'intro') { show('intro'); setStep(0) }
