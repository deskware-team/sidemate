// 任务窗右边那块侧栏（0.5，12-08 照 Grok Bot 的侧栏定稿）的视图：两个页签（动态、资料）、定时任务、资料，界面上每个字都从这里出。
// 输入是主进程读好的原样（app/bots/materials.mjs、例行引擎），这里只排、只翻成字。纯函数，node --test 直接测。
// 「动态」：定时任务（做什么、什么时候做、开关、×）、放行过的（12-10 起，能收回）和它用过的工具（浏览器，页面照 top.browser 画）；
// 「资料」：搜文件名、筛（全部 / 它做的 / 你给它的 / 以前的新闻）、按「今天」「更早」分组。
// 齿轮小框最下面的「删除这个伙伴」（12-09 u4 P1-4）：能不能删、在不在干活也从这里出（remove）。

import { t } from '../copy/copy.mjs'
import { COLORS } from '../bots/colors.mjs'
import { grantWhat } from './grants.mjs'

export const SIDE_TABS = Object.freeze(['activity', 'files'])

const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()

// 资料里的一行：名字、类型小方块上的字、哪一种（筛选用）、今天的不是（分组用）、路径（点了预览；路径只认这一份里的）
function fileRow(one, kind, now) {
  return { name: one.name, letter: one.letter || '', path: one.path, kind, today: sameDay(new Date(Number(one.at) || 0), new Date(now)), at: Number(one.at) || 0 }
}

// 定时任务那一行：上面做什么（full 是悬停看的全文），下面什么时候做；关着的时间留着、后面写「已暂停」（12-09 u3 P1-3）
export function routineRow(one) {
  const on = one.enabled !== false
  const when = one.when || ''
  // 没写什么时候做的（来了新文件就做的那种）：开着就不写第二行，关着只写「已暂停」
  const off = when ? t('side.routineOff', { when }) : t('side.routineOff', { when: '' }).replace(/^\s*·\s*/, '')
  return { id: one.id, title: one.title || '', full: one.full || one.title || '', when: on ? when : off, on }
}

// 「放行过的」那一行（./grants.mjs）：做什么 + 哪个文件夹 / 程序（短名，悬停看全路径），下面「用过 N 次」
export function grantRow(one) {
  return { id: one.id, what: grantWhat(one), full: one.folder || one.program || '', uses: t('perm.uses', { count: Number(one.uses) || 0 }) }
}

// 齿轮里色块读屏念的名字：色值（大写）→ 名字
const COLOR_NAMES = Object.fromEntries(Object.entries(COLORS).map(([key, hex]) => [hex.toUpperCase(), t(`top.colors.${key}`)]))

// side：{ open, tab, preview, made, given, old, routines: [{ id, title, full, when, enabled }], name, removable, busy }（主进程给的原样）；
// 没开就是 null。old 是「以前的新闻」（只有新闻伙伴有）：0.4 生成的老新闻，只列在原地、能点开预览
export function sideView(side, now = Date.now()) {
  if (!side || side.open !== true) return null
  const tab = SIDE_TABS.includes(side.tab) ? side.tab : 'activity'
  const old = (side.old || []).map((one) => fileRow(one, 'old', now))
  const files = [
    ...(side.made || []).map((one) => fileRow(one, 'made', now)),
    ...(side.given || []).map((one) => fileRow(one, 'given', now)),
    ...old,
  ].sort((a, b) => b.at - a.at)
  const name = typeof side.name === 'string' ? side.name : ''
  return {
    tab,
    tabs: SIDE_TABS.map((id) => ({ id, label: t(`side.${id}`), on: id === tab })),
    // 在预览哪一份（侧栏那个位置换成预览：主进程贴一块视图上去，页面只空出地方）
    preview: typeof side.preview === 'string' ? side.preview : '',
    routines: (side.routines || []).map(routineRow),
    // 放行过的：没有就是空的，页面不画这一节
    grants: (side.grants || []).map(grantRow),
    files,
    // 用户给它选的文件夹（只读，app/bots/folders.mjs）：资料页顶上一块，名字 + 悬停看全路径 + ×
    folders: (side.folders || []).filter((one) => one && typeof one.path === 'string').map((one) => ({ path: one.path, name: one.name || one.path })),
    // 资料的筛选：「以前的新闻」只有新闻伙伴、有老新闻的时候才有
    filters: [['all', 'side.all'], ['made', 'side.made'], ['given', 'side.given'], ...(old.length ? [['old', 'side.oldNews']] : [])].map(([id, key]) => ({ id, label: t(key) })),
    // 齿轮里「删除这个伙伴」：桌伴没有（null）；在干活时灰着（busy）
    remove: side.removable === true ? { busy: side.busy === true } : null,
    labels: {
      close: t('side.close'), settings: t('top.editBot'), routines: t('side.routines'), noRoutines: t('side.noRoutines'), delete: t('side.delete'),
      routinesHint: t('side.routinesHint'), routineAsk: t('side.routineAsk'), cancel: t('side.cancel'),
      removeBot: t('side.removeBot'), removeAsk: t('side.removeAsk', { name }), removeBusy: t('side.removeBusy'),
      tools: t('side.tools'), browser: t('side.browser'),
      granted: t('perm.granted'), revoke: t('perm.revoke'), revokeAsk: t('perm.revokeAsk'),
      searchHint: t('side.searchHint'), today: t('side.today'), earlier: t('side.earlier'), unfold: t('side.unfold'),
      noFiles: t('side.noFiles'), noMatch: t('side.noMatch'),
      folders: t('side.folders'), addFolder: t('side.addFolder'), removeFolder: t('side.removeFolder'),
      colors: COLOR_NAMES,
    },
    // 侧栏现在是哪个伙伴的
    bot: typeof side.bot === 'string' ? side.bot : '',
  }
}
