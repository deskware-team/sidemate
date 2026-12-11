// 冒的那一行：五个状态各一行字，没干成时末尾可能有能点的「去设置」「重新登录」。
// 这一行只在鼠标停着（小岛张着）的时候出现；有事不自动冒字。
// 有新新闻（红点亮着）的时候换成新闻那句（但在等用户做事的 look / confirm 除外）。字是状态码 St7xx（app/copy/status.mjs），
// 按钮是界面文案（app/copy/ui-desk.mjs）。
// 纯函数，不碰 electron，好测。

// 干活中那行后面的秒数：1 分 20 秒
import { elapsedText } from '../task/timing.mjs'
import { workText } from '../task/status-kind.mjs'
import { secondsLeft, waitHead } from '../task/wait.mjs'
import { t } from '../copy/copy.mjs'

export { elapsedText }

export const SAY = {
  // 干活中：跟任务窗状态行、左边头像同一句（思考中 / 搜索中 / 读文件中 / 写文件中，../task/status-kind.mjs），不带计时
  //（12-10 升级测试 P3-1：小岛写「执行中 · 2 分」、状态行写「思考中」，看着像两件事；也不要「x · y」这种写法）
  work: (word) => workText(word),
  // 两个以上任务同时在跑（切走的在后台接着跑）：同时在做 N 件事
  many: (count) => t('St708', { count }),
  // 在等重试：头一截照错的种类跟任务窗那行一样（模型忙 / 模型服务出错 / 模型连接中断），
  // 后面是「N 秒后重试」，倒数到 0 是重新连接中
  wait: (left, kind = '') => `${waitHead(kind)}${left > 0 ? t('St702.after', { left }) : t('St306')}`,
  news: t('St703'),
  look: t('St704'),
  // 有任务在等确认：等你确认
  confirm: t('perm.wait'),
  done: t('St705'),
  fail: t('St706'),
  // 平时：几句轮换，每次张开换一句（页面那头换）；现在干活的模型能看图才加最后那句
  tips: [t('St707'), t('St707.click'), t('St707.right')],
  imageTip: t('St707.image'),
}

export function bubbleOf(state, now = Date.now()) {
  const mode = state?.mode || 'idle'
  // 干活中说状态行那一类；在等重试就说还有几秒；两个以上任务在跑就说几个
  if (mode === 'work') {
    const running = Number(state?.running) || 0
    if (running > 1) return { text: SAY.many(running), actions: [] }
    const wait = Number(state?.wait) || 0
    return { text: wait ? SAY.wait(secondsLeft(wait, now), state?.waitKind || '') : SAY.work(state?.message || ''), actions: [] }
  }
  // 有新新闻：停上来冒的那行换成新闻那句（点一下就开）
  // 顺序：work > confirm > look > 新闻 > done > fail > 平时那几句
  // confirm（等用户确认权限）和 look（任务在问用户问题）是在等用户做事，
  // 不能被新闻盖掉，所以这两句排在新闻前面
  if (mode === 'confirm') return { text: state?.message || SAY.confirm, actions: [] }
  if (mode === 'look') return { text: SAY.look, actions: [] }
  if (state?.news === true) return { text: SAY.news, actions: [] }
  // 回完了：有新消息，不带按钮（点小岛就开到那条对话；12-11 不要「打开文件夹」）
  if (mode === 'done') return { text: SAY.done, actions: [] }
  // 没干成：按钮跟任务窗横幅那行走（go，app/task/session.mjs 照横幅上的按钮带过来）。
  // 通行证退出了：说横幅那句（不是「出错了！」），按钮去通行证页重新登录；
  // 配置类的错（密钥不对、没配模型、模型不在了、自定义线路连不上）：「去设置」开模型页；
  // 别的（干活的程序崩了、模型忙、回的话坏了……）去设置也改不了，不给按钮，点小岛看任务窗里那行
  if (mode === 'fail' && state?.go === 'pass') return { text: state.message || SAY.fail, actions: [{ id: 'pass', label: t('pass.login') }] }
  if (mode === 'fail') return { text: SAY.fail, actions: state?.go === 'models' ? [{ id: 'settings', label: t('desk.goSettings') }] : [] }
  // 停下了不再单说一句（0.5：伙伴一直在，停了就是平时；12-08 去掉 St709）
  // 平时：新手（跟伙伴说满几轮之前）照旧轮着冒玩法提示；老用户写现在这个伙伴的名字（0.5.1：老用户也一直冒提示）
  if (state?.newbie === false && typeof state?.botName === 'string' && state.botName) {
    const who = t('St707.who', { name: state.botName })
    return { text: who, actions: [], tips: [who] }
  }
  const tips = state?.sees === true ? [...SAY.tips, SAY.imageTip] : SAY.tips.slice()
  return { text: tips[0], actions: [], tips }
}
