// 停工类报错的码（Si）：哪种停工是哪个码、停工那一行的样子、日志里那一行。
// 码表和停工那句在 app/copy/errors.mjs；这几条不碰网络、不起 dsh：
// 模型算不通和沙箱贴不上标签这两条最常见，各测一遍。

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { codeFor, codeLine, codeOf, dshOutcome, errorCodeLine, errorText, httpOf, isCode, looksBadImage, passStop, reasonForDsh, reasonForError, scrub, shownRaw, statusOf, stopKey, stopText } from '../../app/task/codes.mjs'
// 拼那一行、截 80 个字只写在 app/copy/line.mjs（唯一一份）
import { errorTail, errorLineText, rawText } from '../../app/copy/line.mjs'
import { createRunner } from '../../app/task/run.mjs'
import { createTask, reduceTask } from '../../app/task/state.mjs'
import { waitHead } from '../../app/task/wait.mjs'
import { t } from '../../app/copy/copy.mjs'
import { toTaskView } from '../../app/task/view.mjs'

const delay = (ms) => new Promise((done) => setTimeout(done, ms))

test('reason 换码：桌伴自己查出来的有固定的码，模型服务回的照 HTTP 码', () => {
  assert.equal(codeFor('missing'), 'Si103')
  assert.equal(codeFor('crash'), 'Si301')
  assert.equal(codeFor('toolcall'), 'Si302')
  assert.equal(codeFor('noreply'), 'Si303')
  assert.equal(codeFor('badreply'), 'Si305')
  assert.equal(codeFor('network'), 'Si601')
  // 「文件被锁定」不再有（Si803 删了）：work() 里抛 EBUSY / EPERM 也走 other
  assert.equal(codeFor('locked'), '')
  // 桌伴自己掐表停工（Si304）、盯原件变没变（Si802）都删了
  assert.equal(codeFor('stall'), '')
  assert.equal(codeFor('changed'), '')
  // 0.4.1 起没有「先同意使用须知」那一步（Si102 删了）
  assert.equal(codeFor('consent'), '')
  assert.equal(codeFor('other'), 'Si901')
  assert.equal(codeFor('没这个'), '')
  // 模型服务回的：HTTP 码在码表里就直接用
  assert.equal(codeFor('key', '401 Unauthorized: invalid api key'), 'Si401')
  assert.equal(codeFor('key', 'MISSING_CREDENTIAL for provider deepseek'), 'Si101')
  assert.equal(codeFor('quota', '402 Insufficient Balance'), 'Si402')
  assert.equal(codeFor('busy', '429 Too Many Requests'), 'Si429')
  assert.equal(codeFor('busy', 'HTTP 503 Service Unavailable'), 'Si503')
  // 不拿英文原文猜了：没有 HTTP 码就当忙（模型请求的错照 dsh 给的码，见下面那几个测试）
  assert.equal(codeFor('busy', 'overloaded_error'), 'Si429')
  assert.equal(codeFor('noreply', 'request timeout 408'), 'Si408')
  assert.equal(codeFor('other', 'status 413 request too large'), 'Si413')
  assert.equal(httpOf('no number here'), 0)
})

test('停工那一行：只有停工那句，人话原话接在后面，码和英文原文不摆', () => {
  assert.equal(errorLineText(t('stops.fail'), 'Si429', 'Rate limit reached for requests'), t('stops.fail'))
  assert.equal(errorLineText(t('stops.crash'), 'Si301'), t('stops.crash'))
  assert.equal(errorLineText(t('stops.fail'), 'Si429', '该模型当前访问量过大'), `${t('stops.fail')}：该模型当前访问量过大`)
  // 停工那几句都不再接「，已保存执行进度」
  for (const key of ['busy', 'fail', 'timeout', 'invalid']) assert.equal(t(`stops.${key}`).includes('已保存执行进度'), false, key)
  assert.equal(errorTail('Rate limit reached for requests'), '')
  assert.equal(errorTail(''), '')
  // 截了的末尾补「…」，看得出后面还有；没截的不补
  const long = 'x'.repeat(200)
  assert.equal(rawText(long), `${'x'.repeat(80)}…`)
  assert.equal(rawText('x'.repeat(80)), 'x'.repeat(80))
  assert.equal(rawText('  a\n  b  '), 'a b')
  // 服务商回的是一整段 JSON：只摆里面那句话，不摆 {"error":{"message":… 这层壳
  assert.equal(rawText('{"error":{"message":"Authentication Fails, Your api key: ****0000 is invalid","type":"authentication_error"}}'), 'Authentication Fails, Your api key: ****0000 is invalid')
  assert.equal(rawText('{"message":"Too many requests"}'), 'Too many requests')
  assert.equal(rawText('{"error":"invalid_api_key"}'), 'invalid_api_key')
  assert.equal(rawText('{"foo":1}'), '{"foo":1}', '认不出那句话就原样摆')
  assert.equal(rawText('{"error":{"message":'), '{"error":{"message":', '不是完整 JSON 就原样摆')
  assert.equal(isCode('Si101'), true)
  assert.equal(isCode('E101'), false)
  assert.equal(isCode('Si999'), false)
})

test('码表里没有的 HTTP 码：照样记成 Si + 那个码（只进日志），停下那句说「模型请求失败」，不落 Si901', () => {
  assert.equal(httpOf('418 I am a teapot'), 418)
  assert.equal(codeFor('other', '418 I am a teapot'), 'Si418')
  assert.equal(stopText({ reason: 'other', raw: '418 I am a teapot' }), '模型请求失败')
  assert.equal(
    errorLineText(stopText({ reason: 'other', raw: '418 I am a teapot' }), 'Si418', '418 I am a teapot'),
    '模型请求失败',
  )
  // 码表里有的照旧用码表里的那个
  assert.equal(codeFor('other', 'status 413 request too large'), 'Si413')
  assert.equal(httpOf('no number here'), 0)
})

test('停工那句：忙就是忙，事件点名了就用点名的', () => {
  assert.equal(stopText({ reason: 'busy' }), '模型忙')
  assert.equal(stopText({ reason: 'busy', biz: 1302 }), '模型忙')
  assert.equal(stopText({ reason: 'noreply' }), '模型响应超时')
  assert.equal(stopText({ reason: 'badreply' }), '模型回的内容不完整')
  // 「文件被锁定」不再有：照没归上类的说，文件名不露
  assert.equal(stopText({ reason: 'locked', name: '周报.docx' }), t('stops.other'))
  // 程序类的一律「任务进程错误」
  assert.equal(stopText({ reason: 'crash' }), '任务进程错误')
  assert.equal(stopText({ reason: 'toolcall' }), '任务进程错误')
  assert.equal(stopText({ reason: 'other' }), '任务进程错误')
  assert.equal(t('St608'), '任务进程错误')
  // 没填密钥、密钥不对：都说「密钥无效」，不带厂商名
  assert.equal(stopText({ reason: 'key', code: 'Si101', stop: 'noKey', vars: { vendor: 'DeepSeek' } }), '密钥无效')
  assert.equal(stopText({ reason: 'key', code: 'Si101', stop: 'noKeyAny' }), '密钥无效')
  assert.equal(stopText({ reason: 'key', code: 'Si101', stop: 'keyBroken' }), '密钥无效')
  assert.equal(stopText({ reason: 'key', raw: '401 Unauthorized' }), '密钥无效')
  // 事件里自带码表里的码就用它
  assert.equal(codeOf({ reason: 'other', code: 'Si902' }), 'Si902')
})

test('模型请求的错：dsh 的码和 HTTP 状态只进日志，界面上只有停下那句', () => {
  const event = { type: 'error', reason: 'busy', dshCode: 'RATE_LIMIT', status: 429, raw: 'Too Many Requests' }
  assert.equal(codeOf(event), 'RATE_LIMIT 429')
  assert.equal(stopText(event, codeOf(event)), '模型忙')
  // 横幅整行（停工那句 + 后面那截灰字）没有码，也没有英文原文
  assert.equal(`${stopText(event, codeOf(event))}${errorTail(event.raw)}`, '模型忙')
  // 没有状态：就只有码
  assert.equal(codeOf({ dshCode: 'EMPTY_RESPONSE' }), 'EMPTY_RESPONSE')
  assert.equal(stopText({ dshCode: 'EMPTY_RESPONSE' }, 'EMPTY_RESPONSE'), '模型服务暂不可用')
  // dsh 的各种码 → 停下那句
  assert.equal(stopText({ dshCode: 'AUTH', status: 401 }), '密钥无效')
  assert.equal(stopText({ dshCode: 'TRANSPORT' }), '模型服务暂不可用')
  assert.equal(stopText({ dshCode: 'TIMEOUT' }), '模型响应超时')
  assert.equal(stopText({ dshCode: 'SERVER', status: 503 }), '模型服务暂不可用')
  assert.equal(stopText({ dshCode: 'MISSING_CREDENTIAL' }), '密钥无效')
  assert.equal(stopText({ dshCode: 'QUOTA', status: 402 }), '余额不足')
  // 服务出错的几个码也说「模型服务暂不可用」
  for (const code of ['Si500', 'Si502', 'Si503', 'Si504']) assert.equal(stopText({}, code), '模型服务暂不可用', code)
  assert.equal(stopText({}, 'Si402'), '余额不足')
  assert.equal(stopText({}, 'Si101'), '密钥无效')
  assert.equal(stopText({}, 'Si401'), '密钥无效')
  assert.equal(stopText({}, 'Si901'), '任务进程错误')
  // 桌伴自己的错照旧用 Si 码
  assert.equal(codeOf({ reason: 'crash' }), 'Si301')
})

test('通行证线路的钥匙 / 额度类错：照服务器回的 error.type 挑那一句；认不出种类的 401 当体验码无效、403 当用户受限', () => {
  const body = (type) => JSON.stringify({ error: { type, message: 'x' } })
  const of = (event) => passStop({ route: 'sidepass', ...event })
  for (const type of ['invalid_code', 'code_disabled', 'code_expired', 'code_bound']) assert.equal(of({ reason: 'key', raw: `401 ${body(type)}` }), 'passInvalid', type)
  assert.equal(of({ reason: 'quota', raw: `402 ${body('quota_exhausted')}` }), 'passLimit')
  for (const type of ['no_entitlement', 'device_removed', 'device_limit', 'account_banned', 'account_disabled']) assert.equal(of({ reason: 'key', raw: `403 ${body(type)}` }), 'passBlocked', type)
  assert.equal(of({ reason: 'key', status: 401, raw: 'Unauthorized' }), 'passInvalid')
  assert.equal(of({ reason: 'key', status: 403, raw: 'Forbidden' }), 'passBlocked')
  // 不是通行证线路、不是钥匙 / 额度类的错：不管
  assert.equal(passStop({ route: 'deepseek', reason: 'key', raw: `401 ${body('invalid_code')}` }), '')
  assert.equal(of({ reason: 'network', raw: 'socket hang up' }), '')
  // 那几句
  assert.equal(stopText({ route: 'sidepass', reason: 'key', raw: `401 ${body('code_expired')}` }), '体验码无效')
  assert.equal(stopText({ route: 'sidepass', reason: 'quota', raw: `402 ${body('quota_exhausted')}` }), '已达到使用限额')
  assert.equal(stopText({ route: 'sidepass', reason: 'key', raw: `403 ${body('device_limit')}` }), '用户受限，请在小程序里查询')
})

test('横幅后面那截原话：只接 DeepSeek 的（deepseek / sidepass 线路），钥匙、通行证、余额那几句不接', () => {
  assert.equal(shownRaw({ route: 'deepseek', reason: 'other', raw: '400 Bad Request' }), '400 Bad Request')
  assert.equal(shownRaw({ route: 'sidepass', reason: 'busy', raw: '429 Too Many Requests' }), '429 Too Many Requests')
  assert.equal(shownRaw({ route: 'custom', reason: 'other', raw: '400 Bad Request' }), '')
  assert.equal(shownRaw({ reason: 'other', raw: '400 Bad Request' }), '')
  for (const key of ['keyBroken', 'noKey', 'noKeyAny', 'passInvalid', 'passLimit', 'passBlocked', 'balance']) {
    assert.equal(shownRaw({ route: 'deepseek', raw: '401 x' }, key), '', key)
  }
  assert.equal(shownRaw({ route: 'deepseek', reason: 'key', raw: '401 Unauthorized' }), '')
  assert.equal(shownRaw({ route: 'deepseek', reason: 'quota', raw: '402 Insufficient Balance' }), '')
})

test('连不上：哪条线路都说「模型服务暂不可用」，不照线路猜原因（12-15 断网实测：通行证线路断网被说成「通行证已退出」）', () => {
  const say = '模型服务暂不可用'
  assert.equal(stopText({ reason: 'network', route: 'sidepass', raw: 'socket hang up' }), say)
  assert.equal(stopText({ reason: 'network', route: 'sidepass', dshCode: 'TRANSPORT', raw: 'getaddrinfo ENOTFOUND api.deskware.cn' }), say)
  assert.equal(stopText({ reason: 'network', route: 'custom', raw: 'getaddrinfo ENOTFOUND api.example.invalid' }), say)
  assert.equal(stopText({ reason: 'network', route: 'custom', raw: 'connect ECONNREFUSED 127.0.0.1:9' }), say)
  assert.equal(stopText({ reason: 'network', route: 'deepseek', raw: 'socket hang up' }), say)
  assert.equal(stopText({ reason: 'network' }), say)
  assert.equal(stopText({ dshCode: 'TRANSPORT' }), say)
  // 通行证断网：不说「已退出」，也不接「（这一轮用的是 X）」
  assert.equal(stopText({ reason: 'network', route: 'sidepass', modelName: '桌伴通行证' }), '模型服务暂不可用')
  // 自定义线路：服务那边真回了 404（没这个地址）才说地址
  assert.equal(stopText({ reason: 'other', route: 'custom', raw: '404 Not Found' }), '连不上这个模型的地址，去设置 › 模型看看地址对不对')
})

test('模型请求的错：横幅数据里带着 dsh 的码（只进日志），横幅上没有码', () => {
  let state = createTask()
  state = { ...state, runId: 'r1', phase: 'working', round: 1 }
  const step = reduceTask(state, { type: 'error', reason: 'busy', dshCode: 'RATE_LIMIT', status: 429, raw: 'Too Many Requests', taskId: 'r1' })
  const item = step.state.flow.find((one) => one.kind === 'error')
  assert.ok(item, '没有报错那一行')
  assert.equal(item.text, '模型忙')
  assert.equal(item.code, 'RATE_LIMIT 429')
  const block = toTaskView(step.state, { root: '' }).banner
  assert.equal(block.code, 'RATE_LIMIT 429')
  assert.equal(errorTail(block.raw), '')
  assert.ok(!/[A-Z_]{4,}( \d{3})?/.test(block.text + errorTail(block.raw)), '横幅上还有 dsh 码')
  // 日志里那一行：码、HTTP 状态、原文
  const line = errorCodeLine({ reason: 'busy', dshCode: 'RATE_LIMIT', status: 429, raw: 'Too Many Requests' })
  assert.equal(line.code, 'RATE_LIMIT 429')
  assert.equal(line.http, 429)
})

test('日志那一行：码 + 哪一步 + 细节，HTTP 码、原文全文都记，钥匙不写进去', () => {
  const one = codeLine('Si301', 'crash', 'dsh exit 5: access denied', { exitCode: 5 })
  assert.equal(one.code, 'Si301')
  assert.equal(one.step, 'crash')
  assert.match(one.detail, /exit 5/)
  assert.equal(one.exitCode, 5)
  const key = scrub('sk-abcdef1234567890 贴错了')
  assert.ok(!key.includes('abcdef1234567890'), '钥匙漏进日志了')
  assert.match(key, /\*\*\*/)
  const raw = `429 Too Many Requests {"error":{"code":1302,"message":"${'并发'.repeat(100)}"}}`
  const line = errorCodeLine({ reason: 'busy', raw })
  assert.equal(line.code, 'Si429')
  assert.equal(line.http, 429)
  assert.ok(line.raw.length > 200, '原文全文记进日志')
})

// 界面那一行：停工那句，码和原文在后面那截灰字
test('报错那行：只有停工那句，码不进横幅', () => {
  let state = createTask()
  state = { ...state, runId: 'r1', phase: 'working', round: 1 }
  const step = reduceTask(state, { type: 'error', reason: 'key', raw: '401 Unauthorized: Authentication Fails', taskId: 'r1' })
  const item = step.state.flow.find((one) => one.kind === 'error')
  assert.ok(item, '没有报错那一行')
  // Si401 说「密钥无效」（errors.mjs 码表，跟设置里测试同一句），不再笼统说模型请求失败
  assert.equal(item.text, '密钥无效')
  assert.equal(item.code, 'Si401')
  // 钥匙类的错有专门那一句：服务商原话不摆在横幅上（哪条线路都一样）；那一行里原话整段留着（给会话判断用）
  assert.equal(item.raw, '401 Unauthorized: Authentication Fails')
  assert.equal(item.hideRaw, true)
  const ds = reduceTask(state, { type: 'error', reason: 'key', route: 'deepseek', raw: '401 Unauthorized: Authentication Fails', taskId: 'r1' })
  assert.equal(toTaskView(ds.state, { root: '' }).banner.raw, '')
  // 页面不在对话流里画它，画成输入框上方的红色横幅（报错级）
  const view = toTaskView(step.state, { root: '' })
  assert.equal(view.blocks.some((one) => one.kind === 'error'), false)
  const block = view.banner
  assert.equal(block.level, 'block')
  assert.equal(block.code, 'Si401')
  // 横幅整行（停工那句 + 后面那截灰字）没有码，英文原文也不摆
  assert.equal(block.text + errorTail(block.raw), '密钥无效')
})

// 总的一条：几种典型停工，界面上（横幅整行）两种码都不许出现，日志那行照旧带着码
test('界面上不出现码：只说人话；errorCodeLine 写日志的那行还带着码', () => {
  const cases = [
    ['忙（Si429）', { type: 'error', reason: 'busy', taskId: 'r1' }],
    ['密钥（Si401，英文原文）', { type: 'error', reason: 'key', raw: '401 Unauthorized: Authentication Fails', taskId: 'r1' }],
    ['没归上类（Si901）', { type: 'error', reason: 'other', taskId: 'r1' }],
    ['带中文原文的 429（Si429）', { type: 'error', reason: 'busy', raw: '{"error":{"message":"该模型当前访问量过大"}}', taskId: 'r1' }],
    ['带英文原文的 500（Si500）', { type: 'error', reason: 'server', raw: '500 Internal Server Error', taskId: 'r1' }],
    ['dsh 的码（RATE_LIMIT 429）', { type: 'error', reason: 'busy', dshCode: 'RATE_LIMIT', status: 429, raw: 'Too Many Requests', taskId: 'r1' }],
  ]
  for (const [name, event] of cases) {
    let state = createTask()
    state = { ...state, runId: 'r1', phase: 'working', round: 1 }
    const step = reduceTask(state, event)
    const block = toTaskView(step.state, { root: '' }).banner
    assert.ok(block, `${name}：没有横幅`)
    // 横幅整行：停工那句 + 后面那截灰字
    const line = block.text + errorTail(block.raw)
    assert.ok(!/Si\d{3}/.test(line), `${name}：界面上还有 Si 码（${line}）`)
    assert.ok(!/[A-Z_]{4,}( \d{3})?/.test(line), `${name}：界面上还有 dsh 码（${line}）`)
    // 日志里那一行照旧带着码
    const log = errorCodeLine(event)
    assert.ok(log, `${name}：日志里没有 error-code 那一行`)
    assert.match(log.code, /^(Si\d{3}|[A-Z][A-Z0-9_]*( \d{3})?)$/, `${name}：日志那行没有码`)
  }
})

// 一份最简的壳：只够走到开工前那几步（模型算不通、任务文件夹建不起来）
function harness(over = {}) {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-code-'))
  const seen = { log: [] }
  const runner = createRunner({
    root: () => join(root, '桌伴'),
    model: () => (over.model ? over.model() : { ok: true, apiKey: 'k', env: {}, patchTexts: [], model: { value: 'm' }, vendor: 'v' }),
    log: (event, data) => seen.log.push([event, data]),
    prepareTask: over.prepareTask || (() => {
      const workspace = join(root, 'ws')
      mkdirSync(workspace, { recursive: true })
      return { kind: 'files', workspace, outputDir: join(root, 'out'), copied: [], skipped: [], snapshot: [] }
    }),
    snapshotWorkspace: () => [],
    runTask: (options) => ({ sessionId: 's1', cancel() {}, done: Promise.resolve({ type: 'end', taskId: options.taskId, status: 'done' }) }),
  })
  return { runner, seen, root }
}

async function until(predicate) {
  for (let i = 0; i < 400 && !predicate(); i += 1) await delay(5)
  assert.ok(predicate(), '没等到')
}

test('模型算不通：界面有码，task.log 里有一行码和细节', async () => {
  const h = harness({ model: () => ({ ok: false, reason: 'key', code: 'Si101', stop: 'noKey', vars: { vendor: 'DeepSeek' }, message: '还没填 DeepSeek 的密钥' }) })
  h.runner.feed({ type: 'send', text: '写个周报', runId: 'r1' })
  await until(() => h.runner.view().phase === 'error')
  const block = h.runner.view().banner
  assert.equal(block.code, 'Si101')
  // 没填密钥也说「密钥无效」，不带厂商名，只给「设置」
  assert.equal(block.text, '密钥无效')
  assert.deepEqual(block.buttons, [{ action: 'settings', label: t('desk.goSettings') }])
  assert.equal(block.raw, '', '桌伴自己的错没有原文')
  const line = h.seen.log.find(([event]) => event === 'error-code')
  assert.ok(line, '日志里没有 error-code 那一行')
  assert.equal(line[1].code, 'Si101')
  assert.match(line[1].detail, /密钥/)
})

test('不能在原件所在的文件夹里干活：真走到了算没归上类的（Si901），不再有自己的码', async () => {
  const h = harness({
    prepareTask: () => { throw new Error('cannot work in the folder of the originals') },
  })
  h.runner.feed({ type: 'send', text: '写个周报', runId: 'r9' })
  await until(() => h.runner.view().phase === 'error')
  const block = h.runner.view().banner
  assert.equal(block.code, 'Si901')
  assert.equal(block.text, t('stops.other'))
  assert.equal(block.text, '任务进程错误')
  assert.equal(isCode('Si205'), false)
  const line = h.seen.log.find(([event]) => event === 'error-code')
  assert.ok(line, '日志里没有 error-code 那一行')
  assert.equal(line[1].code, 'Si901')
  assert.match(line[1].detail, /folder of the originals/)
})

test('界面上显示的报错只有那句：打开对话、装能力（粘贴不再提示）', () => {
  // 停下那句照码表查；码不进这一行
  assert.equal(errorText('Si902'), '对话打开失败')
  assert.equal(errorText('Si906'), '安装失败')
  // 有人话原话的接在后面（装能力失败的原因也当原话）
  assert.equal(errorText('Si906', 'GitHub 连接失败'), '安装失败：GitHub 连接失败')
  // 码表里没有的码：停下那句说「模型请求失败」
  assert.equal(errorText('Si418'), '模型请求失败')
  assert.equal(errorText(''), '')
  // 「图片格式不支持」「粘贴失败」那两句没了
  assert.throws(() => t('stops.pasteType'), /没有/)
  assert.throws(() => t('stops.pasteNone'), /没有/)
})

test('码表：删掉的码不在了', () => {
  for (const code of ['Si902', 'Si906']) {
    assert.equal(isCode(code), true, `${code} 不在码表里`)
  }
  // 并进别的码、或者整条删掉的（Si201–Si203：桌伴不再自己降权限，只靠 dsh 的沙箱；
  // Si702 / Si704 贴图不再提示，Si803 文件被锁定不再单说：12-15）
  for (const code of ['Si102', 'Si201', 'Si202', 'Si203', 'Si204', 'Si205', 'Si304', 'Si802', 'Si804', 'Si905', 'Si703', 'Si903', 'Si904', 'Si702', 'Si704', 'Si803']) assert.equal(isCode(code), false, code)
  // 对话记录不存在、任务文件夹不存在：状态码 St802 / St803
  assert.equal(t('St802'), '对话记录不存在')
  assert.equal(t('St803'), '任务文件夹不存在')
})
test('输入框上方那一条：报错和提示都有时只给报错；提示点 × 或发下一句就收起', () => {
  let state = reduceTask(createTask(), { type: 'send', text: '写周报', runId: 'n1' }).state
  // 贴的图格式不对、什么都没贴上：12-15 起不再出提示
  const pasted = reduceTask(state, { type: 'paste', files: [], code: 'Si702' })
  assert.equal(pasted.state, state)
  assert.equal(toTaskView(pasted.state).banner, null)
  // 壳插的一行提示（notice 事件）：提示级，灰色一行
  state = reduceTask(state, { type: 'notice', taskId: 'n1', text: '一行提示' }).state
  assert.deepEqual(toTaskView(state).banner, { level: 'notice', text: '一行提示', code: '', raw: '', buttons: [] })
  // 这一轮又停了：只给报错
  const stopped = reduceTask(state, { type: 'error', reason: 'crash', taskId: 'n1' }).state
  const banner = toTaskView(stopped).banner
  assert.deepEqual([banner.level, banner.text, banner.code], ['block', '任务进程错误', 'Si301'])
  // 点重来：横幅和提示都收起
  const again = reduceTask(stopped, { type: 'retry', runId: 'n2' }).state
  assert.equal(toTaskView(again).banner, null)
  // 提示点 × 收起
  const done = reduceTask(reduceTask(state, { type: 'end', taskId: 'n1', status: 'done' }).state, { type: 'dismiss' }).state
  assert.equal(toTaskView(done).banner, null)
})

test('dsh 给了失败那一行：HTTP 状态只信它给的，没有就是 0（端口不当状态）', () => {
  // dsh 给了码、没给状态（TRANSPORT 本来就没有 HTTP 响应）：原文里的端口不当状态
  const failure = { code: 'TRANSPORT', status: 0, message: 'connect ECONNREFUSED 1.2.3.4:443' }
  const event = { reason: 'network', dshCode: failure.code, status: statusOf(failure, ''), raw: failure.message }
  assert.equal(event.status, 0)
  assert.equal(codeOf(event), 'TRANSPORT')
  assert.equal(stopText(event), '模型服务暂不可用')
  const line = errorCodeLine(event)
  assert.equal(line.code, 'TRANSPORT')
  assert.equal(line.http, undefined, '没有 HTTP 状态就不写')
  // dsh 给了状态就照它的
  assert.equal(statusOf({ code: 'RATE_LIMIT', status: 429, message: 'Too Many Requests' }, ''), 429)
  // dsh 没给失败那一行（桌伴自己的错）：还是从原文里取
  assert.equal(statusOf(null, '418 I am a teapot'), 418)
})

test('AUTH 401 不分线路（通行证线路除外）：都说「密钥无效」，横幅只给「设置」', () => {
  const reason = reasonForDsh('AUTH')
  assert.equal(reason, 'key')
  let state = createTask()
  state = { ...state, runId: 'r1', phase: 'working', round: 1 }
  const step = reduceTask(state, { type: 'error', reason, dshCode: 'AUTH', status: 401, route: 'c-zhipu', raw: '401 Unauthorized', taskId: 'r1' })
  const item = step.state.flow.find((one) => one.kind === 'error')
  assert.ok(item, '没有报错那一行')
  assert.equal(item.text, '密钥无效')
  assert.deepEqual(item.buttons.map((one) => one.action), ['settings'])
  const block = toTaskView(step.state, { root: '' }).banner
  assert.deepEqual(block.buttons, [{ action: 'settings', label: '设置' }])
})

test('图不行：原文里说图太大、打不开就是图的事（不再单说，照「模型请求失败」）；普通 400 照旧', () => {
  // 认得出是图的事
  assert.equal(looksBadImage('image too large'), true)
  assert.equal(looksBadImage('Could not process image'), true)
  assert.equal(looksBadImage('413 Payload Too Large (image)'), true)
  assert.equal(looksBadImage('解码失败：这张图打不开'), true)
  // 跟图没关系
  assert.equal(looksBadImage('400 Bad Request'), false)
  assert.equal(looksBadImage('invalid request: image parameter missing'), false)
  // 归类：图的事归图，不归「这一句太长」
  assert.equal(reasonForError({ reason: 'other', raw: 'image too large' }), 'badImage')
  assert.equal(reasonForError({ reason: 'other', raw: 'Could not process image' }), 'badImage')
  assert.equal(reasonForError({ reason: 'other', raw: '413 request too large image' }), 'badImage')
  assert.equal(reasonForError({ reason: 'other', raw: '400 Bad Request' }), 'other')
  assert.equal(reasonForError({ reason: 'other', raw: 'context length exceeded' }), 'tooLong')
  // 服务只说了超了多少（没说是哪一句太长）：也算这一句太长
  assert.equal(reasonForError({ reason: 'other', raw: '67185 tokens exceeds max 32768' }), 'tooLong')
  assert.equal(reasonForError({ reason: 'other', raw: 'user input too long, 72699 tokens exceeds max 32768' }), 'tooLong')
  // 码：请求太大
  assert.equal(codeFor('other', 'image too large'), 'Si413')
  assert.equal(codeFor('other', '400 Bad Request image'), 'Si400')
  // 图的事不再单说（不带名字、不说「去掉它再试」）：会话那头先悄悄重来一次，重来还不行才说「模型请求失败」
  assert.equal(stopText({ reason: 'other', raw: 'image too large: photo.png' }), '模型请求失败')
  assert.equal(stopText({ reason: 'other', raw: 'image too large' }), '模型请求失败')
  // 这一句太长也一样
  assert.equal(stopText({ reason: 'tooLong' }), '模型请求失败')
  assert.equal(stopKey('Si413', { reason: 'other', raw: 'context length exceeded' }), 'fail')
})

test('服务说图坏了（malformed image）：认得出是图的事，不当「服务出错」停在这儿；不再单说「这张图打不开」', () => {
  const raw = 'Invalid params: Unsupported or malformed image data.'
  // 认得出是图的事（dsh 只给了「服务出错」，也得看原文）
  assert.equal(looksBadImage(raw), true)
  assert.equal(reasonForError({ reason: 'server', raw }), 'badImage')
  assert.equal(reasonForError({ reason: 'other', raw }), 'badImage')
  // 图太大、图打不开：都是那一句「模型请求失败」
  assert.equal(stopKey('Si500', { reason: 'server', raw }), 'fail')
  assert.equal(stopKey('Si500', { reason: 'server', raw: 'image too large' }), 'fail')
  assert.equal(stopText({ reason: 'server', raw, name: '坏图.jpg' }), '模型请求失败')
  assert.equal(stopText({ reason: 'server', raw }), '模型请求失败')
  let state = createTask()
  state = { ...state, runId: 'r1', phase: 'working', round: 1 }
  // 第一次（会话那头带 recovering）：不出横幅、不通知，等着悄悄重来
  const quiet = reduceTask(state, { type: 'error', reason: 'server', dshCode: 'SERVER', status: 500, raw, name: '坏图.jpg', taskId: 'r1', recovering: true })
  assert.equal(quiet.state.phase, 'error')
  assert.equal(quiet.pet, null)
  assert.equal(quiet.notify, '')
  // 重来还不行：「模型请求失败」+「重试」，不说是哪张图
  const step = reduceTask(state, { type: 'error', reason: 'server', dshCode: 'SERVER', status: 500, raw, name: '坏图.jpg', taskId: 'r1' })
  assert.equal(step.state.phase, 'error', '不当服务出错停在这儿')
  const item = step.state.flow.find((one) => one.kind === 'error')
  assert.ok(item, '没有报错那一行')
  assert.equal(item.text, '模型请求失败')
  assert.deepEqual(item.buttons.map((one) => one.action), ['retry'])
})

test('EMPTY_RESPONSE：等待行和停下时说的是一回事（跟连不上同一句「模型服务暂不可用」）', () => {
  const outcome = dshOutcome('EMPTY_RESPONSE')
  assert.equal(outcome.reason, 'server')
  assert.equal(outcome.stop, 'broken')
  // 等待行那行、停下那句都说「模型服务暂不可用」
  assert.equal(waitHead(outcome.reason), '模型服务暂不可用，')
  assert.equal(waitHead('network'), '模型服务暂不可用，')
  assert.equal(stopText({ dshCode: 'EMPTY_RESPONSE' }), '模型服务暂不可用')
  assert.equal(stopText({ dshCode: 'EMPTY_RESPONSE' }), stopText({ dshCode: 'SERVER' }))
  assert.equal(stopText({ dshCode: 'EMPTY_RESPONSE' }), stopText({ dshCode: 'TRANSPORT' }))
})
