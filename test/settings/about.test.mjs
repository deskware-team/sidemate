// 「关于」页的纯函数和模型文件路径。about.mjs、files.mjs 都不碰 electron，node --test 直接测。
import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { DOCS, MAIL, SITE_URL, SOURCE_URL, docPath, isSourceUrl } from '../../app/settings/about.mjs'
import { modelFiles } from '../../app/models/files.mjs'
import { appRoot } from '../../app/paths.mjs'

const ROOT = 'C:\\repo'
const APP_PATH = 'C:\\用户\\me\\AppData\\Local\\Programs\\sidemate\\resources\\app'
const EXEC_PATH = 'C:\\用户\\me\\AppData\\Local\\Programs\\sidemate\\sidemate.exe'

test('开发时：四份文档都从仓库根找', () => {
  const dev = { packaged: false, appPath: ROOT, execPath: EXEC_PATH }
  assert.equal(docPath('PRIVACY.md', dev), join(ROOT, 'PRIVACY.md'))
  assert.equal(docPath('LICENSE', dev), join(ROOT, 'LICENSE'))
  assert.equal(docPath('THIRD-PARTY-NOTICES.txt', dev), join(ROOT, 'THIRD-PARTY-NOTICES.txt'))
  // 0.4.1：桌伴通行证使用须知跟着 app/legal 走，开发和打包同一条路
  assert.equal(docPath('sidepass-terms.md', dev), join(ROOT, 'app', 'legal', 'sidepass-terms.md'))
})

test('打包后：隐私和许可在应用目录，第三方声明在 exe 旁边', () => {
  const packaged = { packaged: true, appPath: APP_PATH, execPath: EXEC_PATH }
  assert.equal(docPath('PRIVACY.md', packaged), join(APP_PATH, 'PRIVACY.md'))
  assert.equal(docPath('LICENSE', packaged), join(APP_PATH, 'LICENSE'))
  assert.equal(docPath('THIRD-PARTY-NOTICES.txt', packaged), join(dirname(EXEC_PATH), 'THIRD-PARTY-NOTICES.txt'))
  assert.equal(docPath('sidepass-terms.md', packaged), join(APP_PATH, 'app', 'legal', 'sidepass-terms.md'))
})

test('modelFiles：清单、能力、工具服务都在程序数据根目录下', () => {
  const files = modelFiles('C:\\桌伴根')
  assert.equal(files.catalog, join('C:\\桌伴根', 'model.json'))
  assert.equal(files.ability, join('C:\\桌伴根', 'ability.json'))
  assert.equal(files.mcp, join('C:\\桌伴根', 'mcp.json'))
  // 同意记录那一项跟着下线的那条线路没了
  assert.deepEqual(Object.keys(files).sort(), ['ability', 'catalog', 'mcp'])
  const here = modelFiles()
  assert.equal(here.catalog, join(appRoot(), 'model.json'))
})

test('外链只放行源码仓库这一个地址；官网、联系邮箱写死（11-28）', () => {
  assert.equal(SOURCE_URL, 'https://github.com/deskware-team/sidemate')
  assert.equal(isSourceUrl(SOURCE_URL), true)
  assert.equal(isSourceUrl('https://github.com/deskware-team/sidemate/x'), false)
  assert.equal(isSourceUrl('https://github.com/deskware-team/other'), false)
  assert.equal(isSourceUrl('https://evil.example'), false)
  assert.equal(isSourceUrl(''), false)
  assert.equal(SITE_URL, 'https://deskware.cn/sidemate')
  assert.equal(MAIL, 'hello@deskware.cn')
  assert.equal(DOCS.length, 4)
  assert.deepEqual(DOCS.map((doc) => doc.title), ['隐私与使用声明', '桌伴通行证使用须知', '第三方组件许可', '开源许可（MIT）'])
})
