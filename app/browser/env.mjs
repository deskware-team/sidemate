// 起浏览器宿主进程时给它的环境变量。
// 宿主是桌伴自己的第二个进程，它不需要桌伴的任何钥匙：名字里带 KEY、SECRET、TOKEN、PASSWORD 的全去掉，
// 只留下跑起来要用的普通变量（PATH 之类），再加上面板线的管道路径和口令。

const SECRET_NAME = /KEY|SECRET|TOKEN|PASSWORD/i

export function hostEnv(env, { pipe, token }) {
  const out = {}
  for (const [name, value] of Object.entries(env || {})) {
    if (SECRET_NAME.test(name)) continue
    out[name] = value
  }
  out.SIDEMATE_PANEL_PIPE = pipe
  out.SIDEMATE_PANEL_TOKEN = token
  return out
}
