// 这一轮错在哪、会话还能不能接着用（./state.mjs、./view.mjs、./session.mjs 共用这一份判法）。
//
// 用户那句已经进了会话、再发一遍还是一样的错：这一句太长、那张图不行（服务端拒了它）。
// 那种会话废了：接着原会话发下一句，永远还是那个错，下一句得开新的，而且旧材料别再发（发过去照样错）。
// 会话本身没了（工具调用对不上、dsh 说会话不存在）：那个会话接不下去了，开新的，材料全部重发。
// 别的错（网络、密钥、额度、忙、程序重启）跟用户那句无关：会话还在，下一句接着原来的会话。

import { relative, resolve } from 'node:path'
import { t } from '../copy/copy.mjs'

// 用户那句本身有问题：再发一遍还是错
const POISON = new Set(['tooLong', 'badImage'])

// dsh 说会话没了/坏了/不存在
const GONE = /session[^.]{0,40}(not found|unknown|gone|missing|corrupt|broken|not exist|does not exist|expired|invalid|不存在|没了|坏了)|invalid session/i

// 这一轮最后那条错：''（会话还在）| 'tooLong' | 'badImage' | 'session'（会话废了）
export function brokenReason(one) {
  if (!one) return ''
  if (POISON.has(one.reason)) return one.reason
  if (one.reason === 'toolcall') return 'session'
  return GONE.test(String(one.raw || '')) ? 'session' : ''
}

// 是不是「用户那句进会话了、再发也错」
export const poisoned = (reason) => POISON.has(reason)

// 会话废了、另开一段对话：给模型的话前面加一句，指它去读对话记录（前面约好的规矩在里面）。
// workspace：模型干活的地方；home：伙伴自己的文件夹（它的对话记录在 home\.sidemate 里，读得到）；
// place：干活的地方（用户拖进来的文件夹那种，伙伴读不到那份记录，就不加）
// files：上一轮带的那几份（工作区里的相对路径）。图不行那种重来时点名是哪几份，不然模型拿对话里以前的图来答（12-15 x8e P1）
export function recoverPrompt(reason, prompt, { workspace = '', home = '', place = null, files = [] } = {}) {
  const folder = place && place.kind === 'folder' ? place.dir : workspace
  const file = resolve(home || folder || workspace, '.sidemate', 'conversation.json')
  const rel = relative(workspace, file)
  const list = (Array.isArray(files) ? files : []).filter(Boolean)
  const which = reason === 'badImage' && list.length ? `${t('deskHint')}${t('newTalkFiles', { list: list.join('、') })}\n` : ''
  if (rel.startsWith('..') && !home) return `${which}${prompt}`
  return `${t('deskHint')}${t('newTalk', { why: t(`newTalkWhy.${reason}`), file: rel })}\n${which}${prompt}`
}
