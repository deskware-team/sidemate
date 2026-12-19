// 首次运行和设置窗（真窗口）。没设 SIDEMATE_BYOK 就跳过，平时 npm test 不拉起 Electron。
// 照 12-09 改过的首次运行走一遍：欢迎页（招呼、小花名册）→ 第二屏选模型（DeepSeek 密钥 / 通行证 / 自己配置）
// → 通行证须知（滚到底才能勾、勾了才能继续）→ 快速使用（一步一个小动画，看到最后一步才能「开始用」）→ 开始用（关窗、开任务窗）。
// 不连外网：DeepSeek 密钥框只贴体验码（认出来是码就带去须知，不拿去测）；须知勾完不点「同意，继续」（那一下要问桌伴服务器）；
// 走到快速使用用「自己配置」存一条指着本机关着的端口的模型（「保存」不测）。
// 设置窗跟着 SIDEMATE_OPEN=settings 自己开一个，查它在自己的窗口里。
// 调试端口随机挑（test/helpers/cdp.mjs），字都从 app/copy 取。截图存 SIDEMATE_SHOTS（没设就丢进临时目录，跑完删）。
// Windows：$env:SIDEMATE_BYOK='1'; $env:SIDEMATE_SHOTS='C:\deskware\work\tmp\ui050\e2e'; node --test test/byok/screen.test.mjs
// Linux：xvfb-run -a -s "-screen 0 1280x800x24" env SIDEMATE_BYOK=1 node --test test/byok/screen.test.mjs

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { t } from '../../app/copy/copy.mjs'
import { connect, evaluate, launch, removeDir, shoot, until } from '../helpers/cdp.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '../..')

// 界面上不出现的禁区词
const BANNED = /terminal|git|patch|mcp|token/i
// 自己配置那一条：指着本机一个关着的端口，「保存」不测，存下就往下走
const CUSTOM = { name: 'e2e-local', url: 'http://127.0.0.1:9/v1', key: 'sk-e2e-not-a-real-key', model: 'e2e-model', context: '64000', max: '4096' }
// 纸上抄来的体验码（16 位、四个一组），贴进 DeepSeek 密钥框
const CODE = 'ABCD-EFGH-JKMN-PQRS'

test('first run: welcome, pick a model, pass terms, quick start, begin; settings live in their own window', { skip: process.env.SIDEMATE_BYOK ? false : 'set SIDEMATE_BYOK=1', timeout: 90_000 }, async () => {
  const lab = mkdtempSync(path.join(tmpdir(), 'sidemate-byok-screen-'))
  const home = path.join(lab, 'home')
  mkdirSync(home)
  // 隔离的 LOCALAPPDATA：程序数据（%LOCALAPPDATA%\sidemate）跟着走，不碰真用户目录
  const local = path.join(lab, 'local')
  mkdirSync(local)
  const shots = process.env.SIDEMATE_SHOTS || path.join(lab, 'shots')
  mkdirSync(shots, { recursive: true })
  const electron = createRequire(path.join(root, 'package.json'))('electron')
  const app = await launch({
    electron,
    args: ['.', '--no-sandbox', '--disable-gpu', `--user-data-dir=${path.join(lab, 'user')}`],
    cwd: root,
    env: { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: local, SIDEMATE_OPEN: 'settings', SIDEMATE_PET_STILL: '1' },
  })
  // 桌伴起来一分钟后会去桌伴服务器做每天一次的同步：50 秒还没跑完就先收掉，别替这台临时装的桌伴连出去
  const guard = setTimeout(() => void app.stop(), 50_000)
  const sockets = []
  const js = (ws, source) => evaluate(ws, source)
  const json = async (ws, source) => JSON.parse(await evaluate(ws, `JSON.stringify(${source})`))
  const shown = (ws) => json(ws, `[...document.querySelectorAll('#wizard > section')].filter((one) => !one.hidden).map((one) => one.id)`)
  const snap = async (ws, name) => writeFileSync(path.join(shots, `首次运行-${name}.png`), await shoot(ws))
  const banned = async (ws, where) => {
    const body = await js(ws, 'document.body.innerText')
    assert.equal(BANNED.test(body), false, `${where}露了禁区词：${body.match(BANNED)}`)
  }
  try {
    // 两个窗：首次运行（#wizard）、设置（#menu）。都等 page.js 跑完（字填上了、按钮的监听挂上了）再看
    let wizard
    let settings
    let urls = []
    for (let i = 0; i < 60 && !(wizard && settings); i++) {
      await sleep(300)
      const list = await app.pages().catch(() => [])
      urls = list.map((item) => item.url)
      for (const target of list.filter((item) => item.url.includes('page.html'))) {
        if ((wizard && target.url.includes('/byok/')) || (settings && target.url.includes('/settings/'))) continue
        const ws = await connect(target)
        sockets.push(ws)
        const kind = await js(ws, `document.querySelector('#wizard') ? 'wizard' : (document.querySelector('#menu') ? 'settings' : '')`).catch(() => '')
        if (kind === 'wizard') wizard = ws
        if (kind === 'settings') settings = ws
      }
    }
    assert.ok(wizard, `no first-run page: ${urls.join(' ')}\n${app.log().slice(-2000)}`)
    assert.ok(settings, `no settings page: ${urls.join(' ')}`)
    // 首次运行还没走完：不开任务窗
    assert.equal(urls.some((url) => url.includes('task.html')), false, urls.join(' '))
    // 第三屏的小圆点是 page.js 问过主进程（boot）以后才摆的：它们在了，各屏的按钮都接上了
    assert.equal(await until(wizard, `document.querySelectorAll('#dots button').length > 0 && document.querySelector('#about > h1').textContent !== ''`), true, '首次运行那页 10 秒还没准备好')
    assert.equal(await until(settings, `[...document.querySelectorAll('#menu .item')].every((n) => n.textContent.trim() !== '')`), true, '设置窗 10 秒还没把字填上')

    // ── 第一屏：欢迎页。招呼、一句能做什么、小花名册（桌伴、新闻、虚线空位）、一句伙伴各有擅长；底下隐私声明和「下一步」
    assert.deepEqual(await shown(wizard), ['about'])
    const about = await json(wizard, `{
      title: document.querySelector('#about > h1').textContent,
      leads: [...document.querySelectorAll('#about .lead')].map((one) => one.textContent),
      names: [...document.querySelectorAll('#roster .rtext b')].map((one) => one.textContent),
      notes: [...document.querySelectorAll('#roster .rtext span')].map((one) => one.textContent),
      avas: [...document.querySelectorAll('#roster .ava')].map((one) => one.className),
      agree: document.querySelector('#about .footrow .fine').textContent,
      start: document.querySelector('#start').textContent,
    }`)
    assert.equal(about.title, t('firstRun.aboutTitle'))
    assert.deepEqual(about.leads, [t('firstRun.about1'), t('firstRun.about2')])
    assert.deepEqual(about.names, [t('bots.desk.name'), t('bots.news.name'), t('firstRun.rosterAdd')])
    assert.deepEqual(about.notes, [t('firstRun.rosterDesk'), t('firstRun.rosterNews'), t('firstRun.rosterAddNote')])
    assert.deepEqual(about.avas, ['ava desk', 'ava news', 'ava slot'])
    assert.equal(about.agree, t('firstRun.aboutAgree') + t('firstRun.aboutAgreeLink'))
    assert.equal(about.start, t('firstRun.start'))
    // 「下一步」在右下角：右边跟花名册对齐，整个在窗口里
    const align = await json(wizard, `{
      start: document.querySelector('#start').getBoundingClientRect().right,
      bottom: document.querySelector('#start').getBoundingClientRect().bottom,
      roster: document.querySelector('#roster').getBoundingClientRect().right,
      height: innerHeight,
    }`)
    assert.ok(Math.abs(align.start - align.roster) <= 1, JSON.stringify(align))
    assert.ok(align.bottom <= align.height, `「下一步」掉出窗口了：${JSON.stringify(align)}`)
    await banned(wizard, '欢迎页')
    await snap(wizard, '1-欢迎页')
    await js(wizard, `document.querySelector('#start').click()`)

    // ── 第二屏：选模型。隐私告知一句、推荐 DeepSeek 密钥一块、其他方式两块（通行证、自己配置）
    assert.deepEqual(await shown(wizard), ['model'])
    const model = await json(wizard, `{
      title: document.querySelector('#model > h1').textContent,
      privacy: document.querySelector('#model-privacy').textContent,
      rec: document.querySelector('#recommend h2').textContent,
      badge: document.querySelector('#recommend-badge').textContent,
      desc: document.querySelector('#recommend .fine').textContent,
      placeholder: document.querySelector('#deepseek-key').placeholder,
      test: document.querySelector('#deepseek-test').textContent,
      testOff: document.querySelector('#deepseek-test').disabled,
      guide: document.querySelector('#deepseek-guide').textContent,
      other: document.querySelector('#model h2.minor').textContent,
      others: [...document.querySelectorAll('#others .other')].map((item) => item.textContent),
      prev: document.querySelector('#model-prev').textContent,
      next: document.querySelector('#model-next').textContent,
      nextOff: document.querySelector('#model-next').disabled,
      done: document.querySelector('#model-done').textContent,
    }`)
    assert.equal(model.title, t('firstRun.modelTitle'))
    assert.equal(model.privacy, t('firstRun.modelPrivacy'))
    assert.equal(model.rec, t('firstRun.deepseekTitle'))
    assert.equal(model.badge, t('firstRun.recommend'))
    assert.equal(model.desc, t('firstRun.deepseekDesc'))
    assert.equal(model.placeholder, t('firstRun.deepseekPlaceholder'))
    assert.equal(model.test, t('firstRun.test'))
    assert.equal(model.guide, t('firstRun.guide'))
    assert.equal(model.other, t('firstRun.otherTitle'))
    assert.deepEqual(model.others, [`${t('firstRun.passTitle')}›`, `${t('firstRun.customTitle')}›`])
    assert.equal(model.prev, t('firstRun.prev'))
    assert.equal(model.next, t('firstRun.next'))
    // 钥匙空着：测不了；还没配过模型：「下一步」点不了、旁边不说「已配好」，也不进第三屏
    assert.equal(model.testOff, true)
    assert.equal(model.nextOff, true)
    assert.equal(model.done, '')
    assert.equal(await js(wizard, `document.querySelector('#intro').hidden`), true)
    // 贴上点什么才能测，清空了又点不了
    const typeKey = (value) => js(wizard, `(() => { const box = document.querySelector('#deepseek-key'); box.value = ${JSON.stringify(value)}; box.dispatchEvent(new Event('input', { bubbles: true })); return document.querySelector('#deepseek-test').disabled })()`)
    assert.equal(await typeKey('sk-'), false)
    assert.equal(await typeKey(''), true)
    // 版式：字号、底色、边线、圆角
    const look = await json(wizard, `{
      h1: getComputedStyle(document.querySelector('#model > h1')).fontSize,
      badge: getComputedStyle(document.querySelector('#recommend-badge')).color,
      card: getComputedStyle(document.querySelector('#recommend')).borderRadius,
      cardBorder: getComputedStyle(document.querySelector('#recommend')).borderTopWidth,
      cardBg: getComputedStyle(document.querySelector('#recommend')).backgroundColor,
      tile: getComputedStyle(document.querySelector('#others .other')).height,
      tileRadius: getComputedStyle(document.querySelector('#others .other')).borderRadius,
    }`)
    assert.equal(look.h1, '22px')
    assert.equal(look.badge, 'rgb(197, 58, 34)')
    assert.equal(look.card, '10px')
    assert.equal(look.cardBorder, '1.5px')
    assert.equal(look.cardBg, 'rgb(255, 255, 255)')
    assert.equal(look.tile, '52px')
    assert.equal(look.tileRadius, '8px')
    await banned(wizard, '选模型那屏')
    await snap(wizard, '2-选模型')

    // 教程小页：DeepSeek 那篇，编号步骤，带链接的那步能开官方页面；左上角「‹ 返回」回第二屏
    await js(wizard, `document.querySelector('#deepseek-guide').click()`)
    assert.equal(await until(wizard, `document.querySelector('#guide-title').textContent === ${JSON.stringify(t('guide.deepseekTitle'))}`), true, '教程小页没出来')
    assert.deepEqual(await shown(wizard), ['guide'])
    const guide = await json(wizard, `{
      intro: document.querySelector('#guide-intro').textContent,
      steps: [...document.querySelectorAll('#guide-steps .step-text')].map((one) => one.textContent),
      links: [...document.querySelectorAll('#guide-steps .link')].map((one) => one.textContent),
      outro: document.querySelector('#guide-outro').textContent,
      back: document.querySelector('#guide-back').textContent,
    }`)
    assert.equal(guide.intro, t('guide.deepseekIntro'))
    assert.deepEqual(guide.steps, [1, 2, 3, 4, 5].map((n) => t(`guide.deepseekStep${n}`)))
    assert.ok(guide.links.length > 0 && guide.links.every((one) => one === t('guide.openOfficial')), JSON.stringify(guide.links))
    assert.equal(guide.outro, t('guide.deepseekOutro'))
    assert.equal(guide.back, t('firstRun.back'))
    // 编号圆点 20 见方，返回行旁边不摆小字
    assert.equal(await js(wizard, `getComputedStyle(document.querySelector('#guide-steps li'), '::before').width`), '20px')
    assert.equal(await js(wizard, `document.querySelector('#guide .back-hint') === null`), true)
    await js(wizard, `document.querySelector('#guide-back').click()`)
    assert.deepEqual(await shown(wizard), ['model'])

    // ── 通行证须知：标题、六条要点、全文框（滚到底才能勾）、勾了才能「同意，继续」
    await js(wizard, `document.querySelector('#to-pass').click()`)
    assert.deepEqual(await shown(wizard), ['pass'])
    assert.equal(await until(wizard, `document.querySelectorAll('#pass-terms p').length > 0`), true, '须知全文没读出来')
    const pass = await json(wizard, `{
      title: document.querySelector('#pass > h1').textContent,
      intro: document.querySelector('#pass > p.fine').textContent,
      points: [...document.querySelectorAll('#pass-points p')].map((one) => one.textContent),
      codeNote: document.querySelector('#pass-code-note').hidden,
      scrolls: (() => { const box = document.querySelector('#pass-terms'); return box.scrollHeight > box.clientHeight })(),
      hint: document.querySelector('#pass-scroll-hint').hidden ? '' : document.querySelector('#pass-scroll-hint').textContent,
      agreeText: document.querySelector('.agreerow .checkrow').textContent,
      agreeOff: document.querySelector('#pass-agree').disabled,
      go: document.querySelector('#pass-continue').textContent,
      goOff: document.querySelector('#pass-continue').disabled,
      back: document.querySelector('#pass-back').textContent,
      rowBottom: document.querySelector('.agreerow').getBoundingClientRect().bottom,
      height: innerHeight,
    }`)
    assert.equal(pass.title, t('firstRun.passTitle'))
    assert.equal(pass.intro, t('firstRun.passIntro'))
    assert.deepEqual(pass.points, [1, 2, 3, 4, 5, 6].map((n) => t(`firstRun.passPoint${n}`)))
    assert.equal(pass.codeNote, true, '从「其他方式」进来，顶上不该挂「你输入的是体验码」')
    assert.equal(pass.scrolls, true, '须知全文框不用滚：「滚到底才能勾」这条测不到')
    assert.equal(pass.hint, t('firstRun.passScrollHint'))
    assert.equal(pass.agreeText, t('firstRun.passAgree'))
    assert.equal(pass.go, t('firstRun.passContinue'))
    assert.equal(pass.back, t('firstRun.back'))
    assert.equal(pass.agreeOff, true, '没滚到底就能勾了')
    assert.equal(pass.goOff, true, '没勾就能继续了')
    // 勾选那一行贴在窗口底下，一直看得到
    assert.ok(pass.rowBottom <= pass.height + 1, `勾选那一行掉出窗口了：${pass.rowBottom} > ${pass.height}`)
    await banned(wizard, '须知那屏')
    await snap(wizard, '3-须知')
    // 滚到底：能勾了、提示收掉；勾上：「同意，继续」能点了。
    // 不点它：点了要问桌伴服务器开没开微信登录（再往下是扫码或者输码登录），那是连外网的事，这里不做
    await js(wizard, `(() => { const box = document.querySelector('#pass-terms'); box.scrollTop = box.scrollHeight; box.dispatchEvent(new Event('scroll')); return true })()`)
    assert.equal(await until(wizard, `!document.querySelector('#pass-agree').disabled`), true, '滚到底了还是勾不了')
    assert.equal(await js(wizard, `document.querySelector('#pass-scroll-hint').hidden`), true)
    assert.equal(await js(wizard, `document.querySelector('#pass-continue').disabled`), true)
    await js(wizard, `document.querySelector('#pass-agree').click()`)
    assert.equal(await js(wizard, `document.querySelector('#pass-continue').disabled`), false, '勾上了还是不能继续')
    await js(wizard, `document.querySelector('#pass-agree').click()`)
    assert.equal(await js(wizard, `document.querySelector('#pass-continue').disabled`), true, '去掉勾还能继续')
    await js(wizard, `document.querySelector('#pass-back').click()`)
    assert.deepEqual(await shown(wizard), ['model'])

    // ── DeepSeek 密钥框里贴的是体验码：不拿去当密钥测，带去须知，顶上说一句；框和结果行都清掉
    await typeKey(CODE)
    await js(wizard, `document.querySelector('#deepseek-test').click()`)
    assert.equal(await until(wizard, `!document.querySelector('#pass').hidden`), true, '贴了体验码没带去须知')
    const coded = await json(wizard, `{
      note: document.querySelector('#pass-code-note').hidden ? '' : document.querySelector('#pass-code-note').textContent,
      key: document.querySelector('#deepseek-key').value,
      result: document.querySelector('#deepseek-result').textContent,
    }`)
    assert.equal(coded.note, t('firstRun.codeInKeyBox'))
    assert.equal(coded.key, '')
    assert.equal(coded.result, '')
    // 退回第二屏：那句收掉
    await js(wizard, `document.querySelector('#pass-back').click()`)
    assert.deepEqual(await shown(wizard), ['model'])
    assert.equal(await js(wizard, `document.querySelector('#pass-code-note').hidden`), true)

    // ── 自己配置：表单就在这一页，「保存」不测、存下就去快速使用
    await js(wizard, `document.querySelector('#to-custom').click()`)
    assert.deepEqual(await shown(wizard), ['custom'])
    const custom = await json(wizard, `{
      title: document.querySelector('#custom > h1').textContent,
      hint: document.querySelector('#custom > p.fine').textContent,
      formats: [...document.querySelectorAll('#c-protocol button')].map((one) => one.textContent),
      test: document.querySelector('#custom-test').textContent,
      save: document.querySelector('#custom-save').textContent,
      back: document.querySelector('#custom-back').textContent,
    }`)
    assert.equal(custom.title, t('firstRun.customTitle'))
    assert.equal(custom.hint, t('firstRun.customHint'))
    assert.deepEqual(custom.formats, ['OpenAI', 'Anthropic'])
    assert.equal(custom.test, t('custom.test'))
    assert.equal(custom.save, t('common.save'))
    assert.equal(custom.back, t('firstRun.back'))
    await banned(wizard, '自己配置那屏')
    await js(wizard, `(() => {
      const fill = (id, value) => { const box = document.querySelector(id); box.value = value; box.dispatchEvent(new Event('input', { bubbles: true })) }
      fill('#c-name', ${JSON.stringify(CUSTOM.name)})
      fill('#c-url', ${JSON.stringify(CUSTOM.url)})
      fill('#c-key', ${JSON.stringify(CUSTOM.key)})
      fill('#c-model', ${JSON.stringify(CUSTOM.model)})
      fill('#c-context', ${JSON.stringify(CUSTOM.context)})
      fill('#c-max', ${JSON.stringify(CUSTOM.max)})
      document.querySelector('#custom-save').click()
      return true
    })()`)
    const reached = await until(wizard, `!document.querySelector('#intro').hidden`)
    assert.equal(reached, true, `存了没去快速使用：${await js(wizard, `document.querySelector('#custom-result').textContent`)}`)
    // 存下的钥匙不留在框里
    assert.equal(await js(wizard, `document.querySelector('#c-key').value`), '')

    // ── 快速使用：标题、小动画、这一步那句、一排小圆点（一步一个）、「下一步」；底下 上一步 · 跳过 · 开始用（看完才能点）
    const STEPS = [1, 2, 3, 4, 5, 6].map((n) => t(`firstRun.howStep${n}`))
    const intro = async () => json(wizard, `{
      line: document.querySelector('#step-line').textContent,
      current: [...document.querySelectorAll('#dots button')].findIndex((one) => one.getAttribute('aria-current') === 'step'),
      next: document.querySelector('#step-next').hidden ? null : document.querySelector('#step-next').textContent,
      done: document.querySelector('#done').disabled,
    }`)
    assert.deepEqual(await shown(wizard), ['intro'])
    const how = await json(wizard, `{
      title: document.querySelector('#intro > h1').textContent,
      demo: (() => { const r = document.querySelector('#demo').getBoundingClientRect(); return r.width > 0 && r.height > 0 })(),
      dots: [...document.querySelectorAll('#dots button')].map((one) => one.getAttribute('aria-label')),
      prev: document.querySelector('#intro-prev').textContent,
      skip: document.querySelector('#skip').textContent,
      begin: document.querySelector('#done').textContent,
      beginBottom: document.querySelector('#done').getBoundingClientRect().bottom,
      height: innerHeight,
    }`)
    assert.equal(how.title, t('firstRun.howTitle'))
    assert.equal(how.demo, true, '小动画那块没摆出来')
    assert.deepEqual(how.dots, STEPS.map((_, i) => t('firstRun.howDot', { n: i + 1 })))
    assert.equal(how.prev, t('firstRun.prev'))
    assert.equal(how.skip, t('firstRun.skip'))
    assert.equal(how.begin, t('firstRun.begin'))
    assert.ok(how.beginBottom <= how.height, `「开始用」掉出窗口了：${how.beginBottom} > ${how.height}`)
    assert.deepEqual(await intro(), { line: STEPS[0], current: 0, next: t('firstRun.start'), done: true })
    await banned(wizard, '快速使用那屏')
    await snap(wizard, '4-快速使用')
    // 一步一步点「下一步」：那句话、亮的小圆点跟着走；没到最后一步「开始用」点不了，到了「下一步」收掉、「开始用」能点
    for (let g = 1; g < STEPS.length; g++) {
      await js(wizard, `document.querySelector('#step-next').click()`)
      const last = g === STEPS.length - 1
      assert.deepEqual(await intro(), { line: STEPS[g], current: g, next: last ? null : t('firstRun.start'), done: !last }, `第 ${g + 1} 步`)
    }
    await snap(wizard, '5-最后一步')

    // 「‹ 上一步」退回第二屏：模型配好了，说一句配好了哪个，「下一步」直接回快速使用（从第 1 步看起）
    await js(wizard, `document.querySelector('#intro-prev').click()`)
    assert.equal(await until(wizard, `!document.querySelector('#model').hidden && !document.querySelector('#model-next').disabled`), true, '退回第二屏「下一步」还点不了')
    assert.equal(await js(wizard, `document.querySelector('#model-done').textContent`), t('firstRun.modelDone', { name: CUSTOM.name }))
    await js(wizard, `document.querySelector('#model-next').click()`)
    assert.deepEqual(await shown(wizard), ['intro'])
    assert.equal((await intro()).line, STEPS[0])
    // 小圆点能跳：点最后一颗
    await js(wizard, `[...document.querySelectorAll('#dots button')].at(-1).click()`)
    assert.deepEqual(await intro(), { line: STEPS.at(-1), current: STEPS.length - 1, next: null, done: false })

    // ── 设置在自己的窗口里，不挂在首次运行窗上
    assert.equal(await js(wizard, `document.querySelector('#settings') === null`), true)
    const settingsBody = await js(settings, 'document.body.innerText')
    assert.equal(settingsBody.includes(t('nav.models')), true, settingsBody.slice(0, 300))
    // 设置窗归别的卡管，它的「能力」那一页本来就摆着 MCP 的字样，
    // 本卡只查其余几个禁区词。
    assert.equal(/terminal|git|patch|token/i.test(settingsBody), false, settingsBody.match(/terminal|git|patch|token/i)?.[0])

    // ── 开始用：首次运行窗关掉，小岛出场放完开任务窗（12-10 王老板 P1-1）
    await js(wizard, `document.querySelector('#done').click()`)
    let after = []
    for (let i = 0; i < 100; i++) {
      await sleep(200)
      after = (await app.pages().catch(() => [])).map((item) => item.url)
      if (!after.some((url) => url.includes('/byok/')) && after.some((url) => url.includes('task.html'))) break
    }
    assert.equal(after.some((url) => url.includes('/byok/')), false, `点了「开始用」首次运行窗没关：${after.join(' ')}`)
    assert.equal(after.some((url) => url.includes('task.html')), true, `开始用以后没开任务窗：${after.join(' ')}`)
    assert.equal(after.some((url) => url.includes('/settings/')), true, `设置窗跟着关了：${after.join(' ')}`)
    if (app.log().includes('Error')) console.log(app.log().slice(-2000))
  } finally {
    clearTimeout(guard)
    for (const ws of sockets) ws.close()
    await app.stop()
    await removeDir(lab)
  }
})
