// 测试里等一个条件成立。
//
// 为什么不用「起任务以后固定等几十毫秒」：机器忙的时候（别的重活一起跑）那几十毫秒里
// 假 runTask 还没被调到，断言就偶发失败（记号没写、开工数是 0）。
// 改成每 10ms 看一次，等到最多几秒；等不到就把现场（条件名、超时时间）写进报错里。

const delay = (ms) => new Promise((done) => setTimeout(done, ms))

// what：等的是哪件事（写进报错里）；check：每轮看一眼，成立就返回真的（返回值即结果）
export async function waitFor(what, check, { timeout = 5000, step = 10 } = {}) {
  const limit = Date.now() + timeout
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() >= limit) throw new Error(`等到「${typeof what === 'function' ? what() : what}」超时：${timeout}ms 内没成立`)
    await delay(step)
  }
}
