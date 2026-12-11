// 设置 · 能力 · 权限（12-10，照 Grok Bot 的权限页）：伙伴放行过的（始终允许）、点过「允许一次」的。
// 原来还列了「始终停下并询问」的那几类，12-11 说不用列了（规矩照旧：删文件进回收站每次问、碰桌伴记录直接拦）。放行清单记在每个伙伴自己的目录（app/task/grants.mjs）：这里只读、收回、
// 改成始终允许、删记录，规矩还是那一套。任务窗侧栏「放行过的」每次画都现读同一份文件，两边对得上。
// 不引 electron：node --test 直接测。

import { botDir, listBots } from '../bots/index.mjs'
import { forgetOnce, grantWhat, grantsChanged, keepOnce, readGrants, readOnce, revokeGrant } from '../task/grants.mjs'
import { t } from '../copy/copy.mjs'
import { dayText } from './day.mjs'

// 「12 月 10 日 14:05」：日子跟设置窗别处一样写（day.mjs），后面接几点几分
function whenText(at, now) {
  const day = dayText(at, { now })
  if (!day) return ''
  const d = new Date(at)
  const two = (n) => String(n).padStart(2, '0')
  return `${day} ${two(d.getHours())}:${two(d.getMinutes())}`
}

// 一行：哪个伙伴（名字右边的小标）、做什么事（权限卡那句，悬停看全路径）
function row(bot, one) {
  return { bot: bot.id, id: one.id, name: grantWhat(one), title: one.folder || one.program || '', badges: [{ text: bot.name, kind: 'bg' }], at: one.at }
}

// 整块的数据：keep 始终允许、once 允许过一次的（都是新的在前，所有伙伴放在一起）
export function permissionsView(root, { now = Date.now() } = {}) {
  let bots = []
  try { bots = listBots(root) } catch { bots = [] }
  const keep = []
  const once = []
  for (const bot of bots) {
    for (const one of readGrants(bot.dir)) keep.push({ ...row(bot, one), note: t('perm.uses', { count: one.uses }) })
    for (const one of readOnce(bot.dir)) once.push({ ...row(bot, one), note: t('permPage.onceNote', { count: one.count, when: whenText(one.at, now) }) })
  }
  const newest = (a, b) => b.at - a.at
  return {
    keep: keep.sort(newest),
    once: once.sort(newest),
  }
}

// 点了一行上的按钮：revoke 收回、keep 改成始终允许、forget 删除记录。伙伴编号不对、条目没了都当没成，回 false。
// 收回、改成始终允许以后叫一声任务窗（侧栏开着就重画）
export function permissionAct(root, kind, bot, id, { now = Date.now(), log = () => {} } = {}) {
  let dir = ''
  try { dir = botDir(root, String(bot ?? '')) } catch { return false }
  const key = String(id ?? '')
  let done = false
  if (kind === 'revoke') done = revokeGrant(dir, key, { log })
  else if (kind === 'keep') done = Boolean(keepOnce(dir, key, { root }, { now, log }))
  else if (kind === 'forget') done = forgetOnce(dir, key, { log })
  if (done && kind !== 'forget') grantsChanged()
  return done
}
