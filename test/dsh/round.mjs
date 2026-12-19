// 真 dsh + 本机假模型服务那组测试的共用小工具（0.5.2）。
//
// 假服务是本机上一个 http 服务：并发跑整套测试的时候（几十个 dsh 进程一起问模型），
// 偶尔有一轮连不上假服务——连接在客户端那头就断了（dsh 报 TRANSPORT「DeepSeek Messages transport failed」），
// 假服务那边根本没收到这个请求。这跟这一轮要验的事没关系，是环境抖了一下。
//
// 所以：断连的那一轮再问一遍（最多两遍）。第二遍还是断，那才是真出问题。

// 断连的标志：这一轮报了「连不上模型服务」（reason network / dsh 的码 TRANSPORT）
export function brokeConnection(events) {
  return (events || []).some((event) => event.type === 'error' && (event.reason === 'network' || event.dshCode === 'TRANSPORT'))
}

// 跑一轮，断连了再跑一遍。run(attempt) 要回 { events, ... }。
export async function runRound(run, { attempts = 2 } = {}) {
  let last = null
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    last = await run(attempt)
    if (!last || !brokeConnection(last.events)) break
  }
  return last
}
