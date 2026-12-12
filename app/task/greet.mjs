// 伙伴先开口（12-10，照 Grok Bot）：「＋」里建好、切过去以后，桌伴替它开第一轮——
// 发一句不显示在对话里、也不进对话记录的话（harness 的 greet，./state.mjs 的 hidden），
// 它回的那段照常是它的气泡，接着用 ask_user 摆一张提问卡。
// 这一轮跟普通一轮一样：算用量、能停下、能插话，状态行和左边头像照常。
// 新建的伙伴：只在新建那一次（./run.mjs 的 newBot 调），问分工。
// 桌伴、新闻（12-11）：对话还空着、第一次给用户看到时（./run.mjs 的 introduce），自我介绍，选项是空对话那几个例子。
// 隔一小会儿再开口（先让人看清切过来了）；这期间用户先开口了（发了话、挂了文件），就不打招呼，直接回他。
// 没配好模型也不打：不然一建好就是一条报错横幅，等用户自己开口时照常提示。只给主进程用，不引 electron。

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { t } from '../copy/copy.mjs'
import { examplesOf } from './view.mjs'
import { BOOTSTRAP_FILE } from '../bots/index.mjs'

// 建好、切过去以后隔多久开口
export const GREET_MS = 400

// 默认的两个伙伴（照 id 认）：对话还空着、第一次给用户看到时也先开口自我介绍（12-11：空对话该是伙伴先说话，
// 照 Grok Bot / OpenClaw 第一次见面的做法）。新建的伙伴走 greet.prompt（问分工），这两个各有一段
export const INTRO_BOTS = new Set(['desk', 'news'])

// 这一轮替它发的那句（不显示、不进对话记录）：桌伴、新闻自我介绍，选项就是空对话那几个例子；别的伙伴问分工
// 桌伴新装好、文件夹里带着 BOOTSTRAP.md（0.5.1）：开场照它第 1 步走，后面几步它照 BOOTSTRAP.md 自己带
const hasBootstrap = (bot) => typeof bot?.dir === 'string' && bot.dir !== '' && existsSync(join(bot.dir, BOOTSTRAP_FILE))

export function greetPrompt(bot, name) {
  const options = examplesOf(bot).map((text) => t('greet.option', { text })).join(t('greet.optionSep'))
  if (bot.id === 'desk' && hasBootstrap(bot)) return t('greet.deskBootstrap', { name })
  if (bot.id === 'desk') return t('greet.desk', { options, name })
  if (bot.id === 'news') return t('greet.news', { name, options })
  return t('greet.prompt', { name })
}

// find(botId)：对话表里这个伙伴的那段对话（没有是 null）；newRunId：新一轮的编号
export function createGreeter({ deps = {}, find, newRunId, log = () => {}, wait = GREET_MS } = {}) {
  const timers = new Set()

  function now(bot) {
    const one = find(bot.id)
    // 伙伴已经删了（或者数据目录没了）：不打
    let alive = null
    try { alive = deps.bots?.get?.(bot.id) || null } catch { alive = null }
    if (!one || !alive) return
    // 用户先开口了（发了话、挂了文件、点了例子发出去）：直接回他，不打招呼
    const state = one.state()
    if (state.phase !== 'empty' || state.flow.length || state.files.length) return log('greet-skip', { bot: bot.id, why: 'spoke' })
    let picked = null
    try { picked = deps.model?.(state.model ?? null) || null } catch { picked = null }
    if (!picked?.ok) return log('greet-skip', { bot: bot.id, why: 'model' })
    log('greet', { bot: bot.id })
    one.feed({ type: 'send', text: `${t('deskHint')}${greetPrompt({ ...bot, dir: alive.dir }, alive.name || bot.name)}`, runId: newRunId(), hidden: true, utterance: t('usage.greetTask') })
  }

  return {
    // 设置 › 关于「再认识一次桌伴」：对话不空也照样替它开这一轮（BOOTSTRAP.md 已经放回去了，开场照它第 1 步走）；
    // 正在干活、没配模型就不开，回 false
    again(bot) {
      const one = find(bot?.id)
      let alive = null
      try { alive = deps.bots?.get?.(bot?.id) || null } catch { alive = null }
      if (!one || !alive || one.running()) return false
      let picked = null
      try { picked = deps.model?.(one.state().model ?? null) || null } catch { picked = null }
      if (!picked?.ok) return false
      log('greet-again', { bot: bot.id })
      one.feed({ type: 'send', text: `${t('deskHint')}${greetPrompt({ ...bot, dir: alive.dir }, alive.name || bot.name)}`, runId: newRunId(), hidden: true, utterance: t('usage.greetTask') })
      return true
    },
    // 新建的这个伙伴：隔一小会儿替它开第一轮
    later(bot) {
      if (!bot?.id) return
      const timer = setTimeout(() => {
        timers.delete(timer)
        now(bot)
      }, wait)
      timer.unref?.()
      timers.add(timer)
    },
    // 关桌伴：还没开口的不开了
    stop() {
      for (const timer of timers) clearTimeout(timer)
      timers.clear()
    },
  }
}
