// find_files 工具（0.5.1）：伙伴自己决定什么时候找、找什么（11-26 定：做成模型能调的工具，
// 用户不用每次选文件夹）。查的是 Windows 搜索索引（./find.mjs），范围 = 设置里「找文件的范围」+ 这个伙伴的参考文件夹。
// 回给模型的只有候选的路径、修改日期、大小（不打开文件），它挑前几份自己读。挂在信箱那个本地服务上（app/mailbox 的 addTools）。
// 纯 node（不引 electron）。

import { t } from '../copy/copy.mjs'
import { KINDS, findFiles } from './find.mjs'

const sizeText = (size) => (size >= 1024 * 1024 ? `${(size / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(size / 1024))} KB`)
const dayText = (at) => (typeof at === 'string' && /^\d{4}-\d{2}-\d{2}/.test(at) ? at.slice(0, 10) : '')

export function findTools() {
  return [{
    name: 'find_files',
    description: t('findFiles.toolDesc'),
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: t('findFiles.queryDesc') },
        kind: { type: 'string', enum: Object.keys(KINDS), description: t('findFiles.kindDesc') },
      },
      required: ['query'],
    },
  }]
}

// scopes(botId)：这一回在哪几个文件夹里找（设置里的范围 + 这个伙伴的参考文件夹）；
// excluded(botId)：这个伙伴撤销过的（收回名单）：范围盖着也不给找；find 可换成假的（测试）
export function createFindTool({ scopes, excluded = () => [], find = findFiles, log = () => {} }) {
  return {
    tools: findTools,
    async call(botId, name, args) {
      if (name !== 'find_files') return { text: t('login.noTool', { name: String(name ?? '') }), isError: true }
      const query = typeof args?.query === 'string' ? args.query.trim() : ''
      if (!query) return { text: t('findFiles.needQuery'), isError: true }
      const dirs = scopes(botId)
      const started = Date.now()
      const got = await find({ query, scopes: dirs, kind: typeof args?.kind === 'string' ? args.kind : '', exclude: excluded(botId) })
      log('find-files', { bot: botId, ok: got.ok, n: got.files?.length ?? 0, ms: Date.now() - started, error: got.error || '' })
      if (!got.ok) {
        if (got.error === 'noScope') return { text: t('findFiles.noScope'), isError: true }
        if (got.error === 'noWords') return { text: t('findFiles.noWords'), isError: true }
        if (got.error === 'noTerms') return { text: t('findFiles.needQuery'), isError: true }
        if (got.error === 'unsupported') return { text: t('findFiles.unsupported'), isError: true }
        if (got.error === 'syntax') return { text: t('findFiles.queryBad'), isError: true }
        if (got.error === 'timeout') return { text: t('findFiles.querySlow'), isError: true }
        return { text: t('findFiles.indexDown'), isError: true }
      }
      const where = t('findFiles.scope', { dirs: dirs.join('；') })
      if (!got.files.length) return { text: [t('findFiles.none', { query }), t('findFiles.noneHint'), where].join('\n') }
      const lines = got.files.map((one, index) => `${index + 1}. ${one.path}（${[dayText(one.at), sizeText(one.size)].filter(Boolean).join('，')}）`)
      const head = got.byName ? t('findFiles.foundByName', { count: got.files.length }) : t(got.loose ? 'findFiles.foundLoose' : 'findFiles.found', { count: got.files.length })
      return { text: [head, ...lines, where, t('findFiles.next')].join('\n') }
    },
  }
}
