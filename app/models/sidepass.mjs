// 桌伴通行证：sidemate 服务器上的 DeepSeek Flash 线路，码就是这条线路的钥匙。
//
// 清单里它就是一条固定 id 的自定义条目（Anthropic 格式、地址和模型写死），所以线路、钥匙、
// dsh 的配置都照自定义模型那一套走，不另起一种。界面上认 pass: true，显示成「桌伴通行证」那一块，
// 只能退出、不能删、不能改地址。
// 联网搜索：用户自己没有 DeepSeek 钥匙时，搜索也走 sidemate 服务器（POST {地址}/v1/tools/search，
// 服务器上的插件原样转给 DeepSeek，按次从码的额度里扣），见 ./global.mjs。

import { envName } from './keys.mjs'
import { sidepassModels } from './sidepass-model.mjs'
import { t } from '../copy/copy.mjs'
import { dayText } from '../settings/day.mjs'

export const SIDEPASS_ENTRY_ID = 'sidepass'
export const SIDEPASS_BASE_URL = 'https://api.deskware.cn'
export const SIDEPASS_MODEL_ID = 'deepseek-flash'
export const SIDEPASS_SEARCH_BASE_URL = `${SIDEPASS_BASE_URL}/v1/tools`
// 同时最多几个请求：固定 10、不给改（服务器那边每人也是 10）
export const SIDEPASS_CONCURRENCY = 10

// 清单里那条条目：名字由界面那头给（文案在 copy 里），这里不引文案，主进程和测试都能用
export function sidepassEntry(name = 'sidepass') {
  return {
    id: SIDEPASS_ENTRY_ID,
    kind: 'custom',
    pass: true,
    name,
    protocol: 'anthropic',
    baseUrl: SIDEPASS_BASE_URL,
    concurrency: SIDEPASS_CONCURRENCY,
    models: sidepassModels(),
  }
}

export function isSidepass(entry) {
  return Boolean(entry && entry.id === SIDEPASS_ENTRY_ID && entry.pass === true)
}

// 退出了通行证：清单里没有这条了，dsh 的配置里还留一个空壳（app/dsh/models.mjs 的 ghosts）。
// 以前用通行证说过话的伙伴，接着说时 dsh 要先找回那条线路，找不到就报 Internal error
// 壳的地址指到本机一个不通的端口：接上会话马上就切走，万一真往壳上发了请求，也不会不带凭据去打服务器
export function sidepassGhosts(catalog) {
  const entries = Array.isArray(catalog?.entries) ? catalog.entries : []
  return entries.some((one) => one && one.id === SIDEPASS_ENTRY_ID) ? [] : [{ ...sidepassEntry(), baseUrl: 'http://127.0.0.1:9' }]
}

// 权益到期日（秒），首次运行和通行证页都用这一个。码第一次用以前，服务器给的 until 是「最晚哪天开始用」
// （sidemate-server 的 scripts/codes.mjs：开始用了才改成「从那天起 N 周」），不是到期日：回 0，宁可不写。
// 微信账号那份顶层的 activated 写死 true，要看在用那一份的
export function passUntil(quota) {
  if (!quota || quota.activated === false || quota.current?.activated === false) return 0
  const until = Number(quota.until)
  return Number.isFinite(until) && until > 0 ? until : 0
}

// 首次运行登好了那一句：quota 是登好以后马上问的额度（问不到给 null）。
// 有到期日写到期日；码还没开始用说「从第一次用起算」；别的（问不到、不过期）不写日期
export function passDoneText(quota) {
  const until = passUntil(quota)
  if (until > 0) return t('firstRun.passDone', { date: dayText(until * 1000, { bj: true }) })
  if (quota && (quota.activated === false || quota.current?.activated === false)) return t('firstRun.passDoneLater')
  return t('firstRun.passDoneBare')
}

// 通行证额度的一句话：本周已用 X% · 有效期到 X 月 X 日（0.4.2 起模型页不写额度，只在「通行证」页）。
// quota 是上一次问到的（app/models/sidepass-account.mjs 的 lastQuota），还没问到就空着
// 服务器说本周用完了、到期了（quota.state）：换成那一句；任务窗里（withUntil 是 false）用短的
// 按月的码（服务器回 period=month）用「本月」那一套字
export function passNote(quota, { withUntil = true } = {}) {
  if (!quota || typeof quota.usedPercent !== 'number') return ''
  const month = quota.period === 'month'
  if (quota.state === 'expired') return t(withUntil ? 'userPage.expired' : 'userPage.expiredShort')
  if (quota.state === 'exhausted' && withUntil) return t(month ? 'userPage.exhaustedMonth' : 'userPage.exhausted')
  if (quota.state === 'exhausted') return t(month ? 'userPage.exhaustedShortMonth' : 'userPage.exhaustedShort')
  const parts = [t(month ? 'userPage.usedShortMonth' : 'userPage.usedShort', { percent: Math.round(quota.usedPercent) })]
  if (withUntil && passUntil(quota) > 0) parts.push(t('userPage.until', { date: dayText(passUntil(quota) * 1000, { bj: true }) }))
  return parts.join(' · ')
}

// 联网搜索走哪家：跟着默认模型走。
//   默认模型是桌伴通行证（登着）→ 'sidepass'：走 sidemate 服务器，钥匙用通行证那一把；
//   默认模型是 DeepSeek → 'deepseek'：dsh 拿用户自己的 DeepSeek 密钥去官方；
//   默认是自定义：有 DeepSeek 密钥走 DeepSeek，没有、登了通行证走通行证；
//   都没有 → null，没有搜索（dsh 自己会把搜索撤掉）。
// 这是全局的一行配置：任务窗里临时换模型，搜索还是跟默认模型。
export function searchRoute({ catalog, hasKey }) {
  const has = typeof hasKey === 'function' ? hasKey : () => false
  const pass = (catalog?.entries || []).some(isSidepass) && has(SIDEPASS_ENTRY_ID)
  if (catalog?.default?.entry === SIDEPASS_ENTRY_ID && pass) return 'sidepass'
  if (has('deepseek')) return 'deepseek'
  return pass ? 'sidepass' : null
}

// 走通行证时要写进全局配置的那一行：地址和用哪把钥匙；走 DeepSeek 或没有搜索就不写
// device：这台电脑的设备号。搜索是 dsh 的搜索插件发的，配置里加不了请求头，设备号就写进地址
// （…/v1/tools/d/<设备号>，插件在后面接 /search），服务器才知道是哪台电脑搜的；格式不对就不写
export function sidepassSearch({ catalog, hasKey, device = '' }) {
  if (searchRoute({ catalog, hasKey }) !== 'sidepass') return null
  const tag = /^[A-Za-z0-9-]{8,64}$/.test(String(device)) ? `/d/${device}` : ''
  return { baseUrl: `${SIDEPASS_SEARCH_BASE_URL}${tag}`, apiKeyEnv: envName(SIDEPASS_ENTRY_ID) }
}

// 码长什么样：16 位大写字母加数字，印出来四个一组、空格隔开（ABCD EFGH JKMN PQRS），桌伴里是四个格子。
// 去掉空格、横线一律大写，正好 16 位才算码，发给服务器的就是这 16 位；别的（包括原来 sk- 开头的老码）回空串，当码不对
export function normalizeCode(text) {
  const code = String(text ?? '').replace(/[\s-]/g, '').toUpperCase()
  return /^[A-Z0-9]{16}$/.test(code) ? code : ''
}
