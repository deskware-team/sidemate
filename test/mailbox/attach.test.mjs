// 伙伴之间转交文件（0.5.1）：send_to_bot 带 files，信箱请主进程复制进对方的资料，信里写对方那边的路径。
// 真起信箱的本地服务、真走 HTTP 调工具（跟 ./mailbox.test.mjs 一样），复制用真的 copyMaterials。
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createMailbox } from '../../app/mailbox/index.mjs'
import { BASE_TOOLS } from '../../app/mailbox/tools.mjs'
import { copyMaterials } from '../../app/workspace/index.mjs'
import { t } from '../../app/copy/copy.mjs'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function callTool(mailbox, botId, name, args) {
  const server = mailbox.mcpServersFor(botId)[0]
  const res = await fetch(server.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: server.headers[0].value },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  })
  return (await res.json()).result
}

test('send_to_bot 带 files：复制进对方的 received\\，信里写对方那边的路径；读不了的说一声', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-attach-'))
  const minutes = join(root, 'minutes', 'files')
  mkdirSync(minutes, { recursive: true })
  const src = join(root, 'desk-files', 'received')
  mkdirSync(src, { recursive: true })
  writeFileSync(join(src, '周一例会记录.docx'), 'x')
  const seen = []
  let mailbox
  const deliver = async (botId, text) => {
    seen.push({ botId, text })
    if (botId === 'desk' && seen.length === 1) {
      const result = await callTool(mailbox, 'desk', 'send_to_bot', { to: 'minutes', message: '把这份整理成纪要', files: [join(src, '周一例会记录.docx'), join(src, '没有这份.docx')] })
      assert.match(result.content[0].text, /已投递/)
      assert.ok(result.content[0].text.includes(t('mail.filesSkipped', { list: join(src, '没有这份.docx') })), result.content[0].text)
    }
    return { text: '好的', stopReason: 'end_turn' }
  }
  try {
    mailbox = createMailbox({
      deliver,
      dir: join(root, 'mail'),
      attach: (_from, to, paths) => {
        assert.equal(to, 'minutes')
        const got = copyMaterials({ workspace: minutes, paths: paths.filter((one) => existsSync(one)) })
        return { copied: got.copied.map((one) => one.to), skipped: paths.filter((one) => !existsSync(one)) }
      },
    })
    mailbox.setBots([{ id: 'desk', name: '桌伴', description: '总助手' }, { id: 'minutes', name: '会议纪要', description: '整理纪要' }])
    await mailbox.listen()
    await mailbox.userSays('desk', '交给会议纪要')
    for (let i = 0; i < 300 && !seen.some((one) => one.botId === 'minutes'); i++) await sleep(10)
    const letter = seen.find((one) => one.botId === 'minutes')
    assert.ok(letter, '会议纪要收到信')
    const copied = join(minutes, 'received', '周一例会记录.docx')
    assert.equal(readFileSync(copied, 'utf8'), 'x', '文件在对方的资料里')
    assert.ok(letter.text.includes(t('mail.filesAttached', { list: copied })), letter.text)
  } finally {
    await mailbox?.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('send_to_bot 的参数表里有 files，说明写了别只在信里写路径', () => {
  const send = BASE_TOOLS.find((one) => one.name === 'send_to_bot')
  assert.equal(send.inputSchema.properties.files.type, 'array')
  assert.deepEqual(send.inputSchema.required, ['to', 'message'])
  assert.ok(send.description.includes('files'))
})
