// 桌伴在本机开的小服务（信箱、识别扫描件那几个工具）给 dsh 连：端口让系统随机给。
// 可是 dsh 连 MCP 用的是 Node 自带的 fetch（undici），它照 Fetch 标准有一张「坏端口」名单，名单上的口连都不连，
// 直接报 fetch failed（cause 是 bad port）。端口在整个进程里不变，碰上了这个进程里每一轮都连不上
// （12-10 r6、r8：信箱拿到 3659、4190，伙伴的定时任务、传话这些工具整段丢了）。
// Windows 默认的随机端口在 49152–65535，名单上一个都没有；动态端口范围被调低过的电脑（比如 1024–15000）会随机碰上。
// 所以开出来的口在名单上就关掉重开，换一个。
// 名单照 https://fetch.spec.whatwg.org/#port-blocking（2026-12 的版本）抄的。

export const BAD_PORTS = new Set([
  0, 1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111,
  113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548,
  554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566,
  6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
])

// 最多换这么多次（名单上的口一共几十个，连着撞上几次几乎不可能）
const TRIES = 20

// 在 127.0.0.1 上开一个随机口，避开坏端口。server 是 node:http 的 Server（还没 listen 过）；回开好的端口。
// 开不起来（不是撞上坏端口）照常抛出去
export async function listenLocal(server, { host = '127.0.0.1', bad = BAD_PORTS } = {}) {
  for (let i = 0; i < TRIES; i += 1) {
    const port = await new Promise((resolve, reject) => {
      const fail = (error) => { server.off('error', fail); reject(error) }
      server.on('error', fail)
      server.listen(0, host, () => { server.off('error', fail); resolve(server.address().port) })
    })
    if (!bad.has(port)) return port
    await new Promise((resolve) => server.close(() => resolve()))
  }
  throw new Error('no usable local port')
}
