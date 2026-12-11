// read_document 工具（0.5.1）：伙伴要看 Word、PPT、Excel、PDF 里写了什么时用它，读过的同一份内容直接给存的（./doc-cache.mjs）。
// 要改文件、看排版、要图片时照旧走 office 技能。挂在信箱那个本地服务上（app/mailbox 的 addTools）。纯 node。

import { basename } from 'node:path'
import { t } from '../copy/copy.mjs'
import { readDocument } from './doc-cache.mjs'

export function readTools() {
  return [{
    name: 'read_document',
    description: t('readDoc.toolDesc'),
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: t('readDoc.pathDesc') },
        offset: { type: 'integer', minimum: 0, description: t('readDoc.offsetDesc') },
      },
      required: ['path'],
    },
  }]
}

// cacheDir：data\parsed；python：随包 python.exe；read 可换成假的（测试）
export function createReadTool({ cacheDir, python, read, log = () => {} }) {
  return {
    tools: readTools,
    async call(botId, name, args) {
      if (name !== 'read_document') return { text: t('login.noTool', { name: String(name ?? '') }), isError: true }
      const path = typeof args?.path === 'string' ? args.path.trim() : ''
      const started = Date.now()
      const got = await readDocument({ path, offset: args?.offset, cacheDir, python, ...(read ? { read } : {}) })
      log('read-document', { bot: botId, ok: got.ok, cached: got.cached === true, ms: Date.now() - started, error: got.error || '' })
      if (!got.ok) {
        const key = { badPath: 'readDoc.badPath', missing: 'readDoc.missing', unsupported: 'readDoc.unsupported', tooBig: 'readDoc.tooBig' }[got.error] || 'readDoc.failed'
        return { text: t(key, { name: basename(path) }), isError: true }
      }
      const head = t(got.cached ? 'readDoc.headCached' : 'readDoc.head', { name: basename(path), total: got.total, from: got.offset + 1, to: got.offset + got.text.length })
      const tail = got.next === null ? '' : `\n\n${t('readDoc.more', { next: got.next })}`
      return { text: `${head}\n\n${got.text || t('readDoc.empty')}${tail}` }
    },
  }
}
