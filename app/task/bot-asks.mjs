// bot 这一轮做完以后要摆给用户的三样（0.5 起）：
//   要登录：模型在内置浏览器里碰到要登录的网站，调 need_login，对话里出一张卡（「我来登录」「不用了」）；
//   网页卡：模型调 show_page 给的那一页，做完以后在那一轮后面挂一张卡（点了在内置浏览器里看那一页）；
//   提问卡：模型调 ask_user 给的一个问题和几个选项，做完以后挂在那一轮最后（12-10，./ask-card.mjs、./ask-flow.mjs）。
// （输入框上面那排「下一步」小胶囊和它的 suggest_next 工具 12-08 去掉了）
// 三个工具都挂在信箱那个本地服务上（app/mailbox 的 addTools）。只给主进程用，不引 electron。

import { t } from '../copy/copy.mjs'
import { count } from '../usage/counts.mjs'
import { checkAsk } from './ask-card.mjs'

// 网站名字最多 20 个字（卡片上一行放得下）
const SITE_MAX = 20
// show_page 的 note 最多 40 个字、网址最长 2000 个字
const NOTE_MAX = 40
const URL_MAX = 2000

export function loginTools() {
  return [{
    name: 'need_login',
    description: t('login.toolDesc'),
    inputSchema: {
      type: 'object',
      properties: { site: { type: 'string', description: t('login.siteDesc') } },
      required: ['site'],
    },
  }]
}

// show_page 工具：想让用户看某一页的时候，模型主动把那一页摆到对话里
export function showPageTools() {
  return [{
    name: 'show_page',
    description: t('showPage.toolDesc'),
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: t('showPage.urlDesc') },
        note: { type: 'string', description: t('showPage.noteDesc') },
      },
      required: ['url'],
    },
  }]
}

// ask_user 工具：要用户在几个具体选项里挑一个的时候，模型摆一张提问卡（参数怎么核在 ./ask-card.mjs 的 checkAsk）
export function askTools() {
  return [{
    name: 'ask_user',
    description: t('askUser.toolDesc'),
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: t('askUser.questionDesc') },
        options: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 4, description: t('askUser.optionsDesc') },
      },
      required: ['question', 'options'],
    },
  }]
}

// onChange(botId)：某个 bot 的要登录变了（界面重画）
export function createBotAsks({ onChange = () => {} } = {}) {
  const logins = new Map() // botId → { site, going }
  const pages = new Map() // botId → { url, note }（模型叫 show_page 的那一页，一轮里只留最后一次）
  const questions = new Map() // botId → { question, options }（模型叫 ask_user 的那张卡，一轮只摆一张，再调就拒）

  // 模型叫 ask_user：核过的记下，这一轮收场时挂卡；不对的回 isError，说清哪儿不对
  // 一轮只摆一张：这一轮已经摆过了就回 isError，叫它别再调、也别再说话（12-10 r9：连调三次，撞上重复提醒以后又补一句）
  function askUser(botId, args) {
    if (questions.has(botId)) return { text: t('askUser.once'), isError: true }
    const got = checkAsk(args)
    if (!got.card) return { text: got.error, isError: true }
    questions.set(botId, got.card)
    return { text: t('askUser.toolDone') }
  }

  // 模型叫 show_page：记下要摆给用户看的那一页。网址只认 http/https；note 最多 40 个字
  function showPage(botId, args) {
    const url = typeof args?.url === 'string' ? args.url.trim() : ''
    if (!url) return { text: t('showPage.needUrl'), isError: true }
    let parsed
    try {
      parsed = new URL(url)
    } catch {
      return { text: t('showPage.badUrl'), isError: true }
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return { text: t('showPage.badUrl'), isError: true }
    const note = typeof args?.note === 'string' ? [...args.note.trim()].slice(0, NOTE_MAX).join('') : ''
    pages.set(botId, { url: url.slice(0, URL_MAX), note })
    return { text: t('showPage.toolDone') }
  }

  async function call(botId, name, args) {
    if (name === 'show_page') return showPage(botId, args)
    if (name === 'ask_user') return askUser(botId, args)
    if (name !== 'need_login') return { text: t('login.noTool', { name: String(name ?? '') }), isError: true }
    const site = typeof args?.site === 'string' ? args.site.trim() : ''
    if (!site) return { text: t('login.needSite'), isError: true }
    logins.set(botId, { site: [...site].slice(0, SITE_MAX).join(''), going: false })
    count('feature.login') // 只数次数，不记哪个网站
    onChange(botId)
    return { text: t('login.toolDone') }
  }

  return {
    tools: () => [...loginTools(), ...showPageTools(), ...askTools()],
    call,
    // 界面要的：这个 bot 的要登录（没有是 null）
    of: (botId) => ({ login: logins.has(botId) ? { ...logins.get(botId) } : null }),
    // 这一轮模型叫 show_page 的那一页：取走（这一轮做完时挂卡用；一轮里调多次只留最后一次）
    takePage(botId) {
      const one = pages.get(botId) || null
      if (one) pages.delete(botId)
      return one
    },
    // 这一轮模型叫 ask_user 的那张卡：取走（这一轮收场时挂卡用，./ask-flow.mjs）
    takeAsk(botId) {
      const one = questions.get(botId) || null
      if (one) questions.delete(botId)
      return one
    },
    // 这个 bot 开了新的一轮（用户说了话、来了信、清空对话）：上一轮给的都作废
    clear(botId) {
      const had = logins.has(botId)
      logins.delete(botId)
      pages.delete(botId)
      questions.delete(botId)
      if (had) onChange(botId)
    },
    // 用户点了「我来登录」：卡片改说「登好了点交还」
    going(botId) {
      const one = logins.get(botId)
      if (!one) return false
      logins.set(botId, { ...one, going: true })
      onChange(botId)
      return true
    },
    // 「不用了」、登好了交还：卡片收掉。返回之前是不是在等登录
    dropLogin(botId) {
      const one = logins.get(botId) || null
      if (one) { logins.delete(botId); onChange(botId) }
      return one
    },
  }
}
