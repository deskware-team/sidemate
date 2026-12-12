// 信箱给模型看的三个工具：名字和说明照先验原型（原型里跑通过）。
// 模型那边看到的名字带前缀 mcp__sidemate__…，前缀是 dsh 按服务名加的，这里只管工具本名。
// 说明里写清楚「异步默认」「同步会等」，免得模型一上来就同步问、把对方堵住。

import { t } from '../copy/copy.mjs'

export const BASE_TOOLS = [
  {
    name: 'list_bots',
    description: t('mail.listBotsDescription'),
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'send_to_bot',
    description: t('mail.sendDescription'),
    inputSchema: {
      type: 'object',
      properties: {
        to: { type: 'string', description: t('mail.botIdParam') },
        message: { type: 'string', description: t('mail.sendMessageParam') },
        expect_reply: { type: 'boolean', description: t('mail.expectReplyParam') },
        files: { type: 'array', items: { type: 'string' }, maxItems: 20, description: t('mail.filesParam') },
      },
      required: ['to', 'message'],
      additionalProperties: false,
    },
  },
  {
    name: 'ask_bot',
    description: t('mail.askDescription'),
    inputSchema: {
      type: 'object',
      properties: {
        to: { type: 'string', description: t('mail.botIdParam') },
        message: { type: 'string', description: t('mail.askMessageParam') },
      },
      required: ['to', 'message'],
      additionalProperties: false,
    },
  },
]
