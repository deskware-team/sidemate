// 设置窗的「显示」那一页（真窗口）：没设 SIDEMATE_DISPLAY 就跳过，平时 npm test 不拉起 Electron。
// 做法照 test/byok/screen.test.mjs：用调试端口连上设置窗那一页，等页面把字填上，点开「显示」，
// 量两行档位按钮（几颗、点开区多大、选中的那颗什么颜色）、看底下没有提示行，
// 再截一张整页的图存 SIDEMATE_SHOTS（对稿用）。截完自己退出去。
// 调试端口随机挑（test/helpers/cdp.mjs），字都从 app/copy 取。
// Windows：$env:SIDEMATE_DISPLAY='1'; $env:SIDEMATE_SHOTS='C:\deskware\work\tmp\ui050\e2e'; node --test test/settings/display-screen.test.mjs

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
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

// 设置窗左边的目录（12-10）：用量、模型、能力、显示、关于，一道横线，通行证
const MENU = ['nav.usage', 'nav.models', 'nav.caps', 'nav.display', 'nav.aboutPage', 'nav.pass']

test('设置窗的「显示」页：两行档位按钮、提示行、截图', { skip: process.env.SIDEMATE_DISPLAY ? false : 'set SIDEMATE_DISPLAY=1', timeout: 120_000 }, async () => {
  const lab = mkdtempSync(path.join(tmpdir(), 'sidemate-display-'))
  const home = path.join(lab, 'home')
  mkdirSync(home)
  // 隔离的 LOCALAPPDATA：程序数据（%LOCALAPPDATA%\sidemate）跟着走，不碰真用户目录
  const local = path.join(lab, 'local')
  mkdirSync(local)
  const shots = process.env.SIDEMATE_SHOTS || path.join(lab, 'shots')
  const electron = createRequire(path.join(root, 'package.json'))('electron')
  const app = await launch({
    electron,
    args: ['.', '--no-sandbox', '--disable-gpu', `--user-data-dir=${path.join(lab, 'user')}`],
    cwd: root,
    env: { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: local, SIDEMATE_OPEN: 'settings', SIDEMATE_PET_STILL: '1' },
  })
  const sockets = []
  try {
    // 等设置窗那一页出来（目录里有 #menu 的是设置窗，首次运行那页是 #wizard）
    let settings = null
    for (let i = 0; i < 60 && !settings; i++) {
      await sleep(300)
      const list = await app.pages().catch(() => [])
      for (const target of list.filter((item) => item.url.includes('page.html'))) {
        const ws = await connect(target)
        sockets.push(ws)
        if (await evaluate(ws, `!!document.querySelector('#menu')`).catch(() => false)) {
          settings = ws
          break
        }
      }
    }
    assert.ok(settings, `没找到设置窗那一页：${app.log().slice(-2000)}`)
    // #menu 在 page.html 里一开始就有，字是 page.js 跑起来才填（paint）、档位按钮是问过主进程才摆：
    // 连上得早就会读到一排空字（12-10 22:4x 那次就挂在这）。等字和按钮都在了再量；10 秒还空着就是页面真没填上
    const painted = await until(settings, `[...document.querySelectorAll('#menu .item')].every((n) => n.textContent.trim() !== '') && document.querySelectorAll('#font-seg .seg-btn').length > 0`)
    assert.equal(painted, true, `设置窗 10 秒还没把字填上：${await evaluate(settings, `document.querySelector('#menu').outerHTML`)}`)

    // 目录：六项照这个次序，横线在「关于」和「通行证」中间；「显示」在「用量」和「关于」之间
    const menu = JSON.parse(await evaluate(settings, `JSON.stringify({
      names: [...document.querySelectorAll('#menu .item')].map((n) => n.textContent.trim()),
      pages: [...document.querySelectorAll('#menu .item')].map((n) => n.dataset.page),
      line: (() => { const hr = document.querySelector('#menu .menu-line'); return hr ? [hr.previousElementSibling.dataset.page, hr.nextElementSibling.dataset.page] : null })(),
    })`))
    assert.deepEqual(menu.names, MENU.map((key) => t(key)), menu.names.join(' '))
    assert.deepEqual(menu.pages, ['usage', 'models', 'caps', 'display', 'about', 'user'])
    assert.deepEqual(menu.line, ['about', 'user'], JSON.stringify(menu.line))

    // 点开「显示」那一页
    await evaluate(settings, `document.querySelector('[data-page="display"]').click()`)
    assert.equal(await until(settings, `!document.querySelector('#page-display').hidden`), true, '「显示」那一页没露出来')
    await sleep(300)
    const page = JSON.parse(await evaluate(settings, `JSON.stringify({
      active: [...document.querySelectorAll('#menu .item.active')].map((n) => n.dataset.page),
      others: ['usage', 'models', 'caps', 'about', 'user'].filter((name) => !document.querySelector('#page-' + name).hidden),
      title: document.querySelector('#page-display h1').textContent,
      rows: [...document.querySelectorAll('#display-card .display-title')].map((n) => n.textContent),
      font: [...document.querySelectorAll('#font-seg .seg-btn')].map((n) => n.textContent),
      island: [...document.querySelectorAll('#island-seg .seg-btn')].map((n) => n.textContent),
      hint: document.querySelector('#display-hint'),
      note: document.querySelector('.display-note'),
    })`))
    assert.deepEqual(page.active, ['display'], '目录里亮着的不是「显示」')
    assert.deepEqual(page.others, [], `别的页没藏起来：${page.others.join(' ')}`)
    assert.equal(page.title, t('nav.display'))
    assert.deepEqual(page.rows, [t('display.font'), t('display.island')])
    assert.deepEqual(page.font, [t('display.small'), t('display.standard'), t('display.large'), t('display.xlarge')])
    assert.deepEqual(page.island, [t('display.small'), t('display.standard'), t('display.large')])
    // 说明小字和快捷键提示都删了：页面上不摆
    assert.equal(page.hint, null, '没有快捷键提示那一行')
    assert.equal(page.note, null, '两行下面没有说明小字')

    // 版式：选中的那颗深底白字，其余白底灰边；点击区至少 44×28
    const look = JSON.parse(await evaluate(settings, `JSON.stringify({
      on: (() => { const n = document.querySelector('#font-seg .seg-btn.on'); const s = getComputedStyle(n); return { text: n.textContent, bg: s.backgroundColor, color: s.color, w: n.getBoundingClientRect().width, h: n.getBoundingClientRect().height } })(),
      off: (() => { const n = document.querySelector('#font-seg .seg-btn:not(.on)'); const s = getComputedStyle(n); return { bg: s.backgroundColor, border: s.borderTopWidth } })(),
    })`))
    // 新装的：字号是「标准」
    assert.equal(look.on.text, t('display.standard'), `一开始选中的是 ${look.on.text}`)
    assert.equal(look.on.bg, 'rgb(34, 32, 28)', `选中的那颗底色是 ${look.on.bg}`)
    assert.equal(look.on.color, 'rgb(255, 255, 255)', `选中的那颗字色是 ${look.on.color}`)
    assert.ok(look.on.w >= 44 && look.on.h >= 28, `点击区只有 ${look.on.w}×${look.on.h}`)
    assert.equal(look.off.bg, 'rgb(255, 255, 255)', `没选中的那颗底色是 ${look.off.bg}`)

    // 对稿：标题 18、行名 14/500、白卡边线圆角
    const spec = JSON.parse(await evaluate(settings, `JSON.stringify({
      h1: getComputedStyle(document.querySelector('#page-display h1')).fontSize,
      title: getComputedStyle(document.querySelector('.display-title')).fontSize,
      titleWeight: getComputedStyle(document.querySelector('.display-title')).fontWeight,
      cardBorder: getComputedStyle(document.querySelector('#display-card')).borderTopWidth,
      cardBorderColor: getComputedStyle(document.querySelector('#display-card')).borderTopColor,
      cardRadius: getComputedStyle(document.querySelector('#display-card')).borderTopLeftRadius,
    })`))
    assert.equal(spec.h1, '18px')
    assert.equal(spec.title, '14px')
    assert.equal(spec.titleWeight, '500')
    assert.equal(spec.cardBorder, '1px')
    assert.equal(spec.cardBorderColor, 'rgb(227, 222, 211)')
    assert.equal(spec.cardRadius, '8px')

    // 对稿（尺寸）：白卡 516 宽、两行一样高、按钮组贴卡内右边 16
    const geo = JSON.parse(await evaluate(settings, `JSON.stringify((() => {
      const card = document.querySelector('#display-card').getBoundingClientRect()
      const rows = [...document.querySelectorAll('.display-row')].map((n) => n.getBoundingClientRect().height)
      const seg = document.querySelector('#font-seg').getBoundingClientRect()
      const h1 = document.querySelector('#page-display h1').getBoundingClientRect()
      return { cardW: card.width, rows, segRight: card.right - seg.right, titleGap: card.top - h1.bottom }
    })())`))
    assert.ok(Math.abs(geo.cardW - 516) <= 1, `白卡宽 ${geo.cardW}，不是 516`)
    // 标题和白卡隔 14，跟通行证、用量、能力几页一样（12-11：原来贴着）
    assert.ok(Math.abs(geo.titleGap - 14) <= 1, `标题和白卡隔 ${geo.titleGap}，不是 14`)
    assert.ok(geo.rows.every((one) => Math.abs(one - geo.rows[0]) <= 1), `两行不一样高：${geo.rows.join('、')}`)
    assert.ok(geo.rows[0] >= 40 && geo.rows[0] <= 60, `两行高 ${geo.rows[0]}，不在 40 到 60 之间`)
    assert.ok(Math.abs(geo.segRight - 16) <= 1, `按钮组离卡右边 ${geo.segRight}，不是 16`)

    // 截一张「显示」页的图，存到工作区外（对稿用：这时候字号还是标准，窗口就是 720×560）
    mkdirSync(shots, { recursive: true })
    const file = path.join(shots, '设置-显示页.png')
    writeFileSync(file, await shoot(settings))
    assert.equal(existsSync(file), true, '截图没存下来')

    // 键盘：Tab 能到那几颗，左右方向键能切（切完档位写回设置.json）
    await evaluate(settings, `document.querySelector('#font-seg .seg-btn').focus()`)
    await evaluate(settings, `document.querySelector('#font-seg').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))`)
    await sleep(600)
    const after = JSON.parse(await evaluate(settings, `JSON.stringify({
      on: document.querySelector('#font-seg .seg-btn.on').textContent,
      focused: document.activeElement.textContent,
    })`))
    assert.equal(after.on, t('display.large'), `方向键以后选中的是 ${after.on}`)
    assert.equal(after.focused, t('display.large'), `方向键以后焦点在 ${after.focused}`)
    const saved = JSON.parse(await evaluate(settings, `window.settings.zoom().then((v) => JSON.stringify(v))`))
    assert.equal(saved.fontScale, 1.15, `设置.json 里写的字号是 ${saved.fontScale}`)
  } finally {
    for (const ws of sockets) ws.close()
    await app.stop()
    await removeDir(lab)
  }
})
