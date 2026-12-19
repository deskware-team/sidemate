// 首次运行、设置、退出问话框、卸载这四个窗：要圆角、不要窗外阴影（12-16 ）。
// 系统画的圆角会把阴影带回来（12-16 实测：DWM 圆角偏好、去描边、关非客户区渲染、hasShadow:false 都带），
// 所以窗口透明、圆角页面自己画，跟任务窗一样。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')

for (const name of ['byok', 'settings', 'confirm', 'uninstall']) {
  test(`${name}：透明窗、不要系统阴影；页面自己画 14px 圆角，底色不放 body 上`, () => {
    const shell = read(`app/${name}/shell.mjs`)
    assert.match(shell, /transparent: true,/)
    assert.match(shell, /hasShadow: false,/)
    assert.match(shell, /thickFrame: false,/)
    assert.match(shell, /backgroundColor: '#00000000',/)
    assert.doesNotMatch(shell, /backgroundColor: '#f5f1e8'/, '不透明的底色会把直角露出来')
    const css = read(`app/${name}/page.css`)
    const at = css.indexOf('窗角（12-16')
    assert.ok(at > 0, 'page.css 末尾那一段')
    const tail = css.slice(at)
    assert.match(tail, /:root \{ background: transparent; \}/)
    assert.match(tail, /body \{ min-height: 100vh; clip-path: inset\(0 round 14px\); \}/)
    assert.match(tail, /body::before \{ content: ''; position: fixed; inset: 0; z-index: -1; background: var\(--(paper|bg)\); \}/)
  })
}
