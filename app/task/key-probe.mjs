// DeepSeek 官方线路说「连不上」（dsh 报 TRANSPORT）时核一下钥匙（12-16 x9z 诊断）：
// 钥匙错了、请求又大（历史超过 15 万字节上下），DeepSeek 不回 401、直接掐连接，dsh 只报 TRANSPORT，
// 桌伴就照网络问题说「模型服务暂不可用」，用户一直点重试。拿这把钥匙发一个最小的请求（设置里「测试」那个），
// 回 401 就照钥匙不对说（「密钥无效」+「设置」）；核不出来（超时、真断网）照旧。
// failure：这一轮的报错；picked：算模型的结果；probeKey(key)：设置里「测试」那个（app/models/probe.mjs 的 probeDeepseek）
export async function keyChecked(failure, picked, probeKey, waitMs = 6000) {
  // dsh 的码在 dshCode 里（app/dsh/index.mjs 的 failureOf）；code 是后来补的桌伴码，两处都看（12-16 x9c：原来只看 code，真程序一次都没核）
  if (!failure || String(failure.dshCode || failure.code || '') !== 'TRANSPORT' || picked?.route !== 'deepseek' || !picked?.apiKey || typeof probeKey !== 'function') return failure
  let timer = null
  const late = new Promise((done) => { timer = setTimeout(done, waitMs, null) })
  const probe = await Promise.race([Promise.resolve().then(() => probeKey(picked.apiKey)).catch(() => null), late])
  clearTimeout(timer)
  if (!probe || probe.ok !== false || probe.kind !== 'key') return failure
  return { ...failure, dshCode: 'AUTH', code: 'AUTH', reason: 'key', step: 'key', status: Number(probe.status) || 401, raw: String(probe.raw || ''), detail: 'TRANSPORT; probe 401' }
}
