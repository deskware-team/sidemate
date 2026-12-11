// 全屏程序（放 PPT、看视频）会盖住顶边，这时小岛收成 64×4 的细线，鼠标碰一下变回来。
// 前台窗口的矩形和类名直接问 Windows：主进程里用 koffi 调 user32 的
// GetForegroundWindow / GetWindowRect / GetClassName，不起任何子进程。
// 不借 PowerShell 问：-EncodedCommand 加 -ExecutionPolicy Bypass
// 会被火绒 / 360 当可疑脚本拦掉，桌伴那个小功能就废了。
// 类名用来分出桌面（Progman/WorkerW）：桌面虽然也盖满整块屏，但它不算全屏程序。

// 桌面和任务栏自己也是「盖满整块屏」，但它们不算全屏程序
export const DESKTOP_CLASSES = ['Progman', 'WorkerW', 'Shell_TrayWnd']

export function isDesktopClass(name) {
  return DESKTOP_CLASSES.includes(String(name || '').trim())
}

// Windows 自己临时盖满整屏的界面：截图工具的取景层、开始菜单和搜索、Alt+Tab、任务视图。也不算全屏程序，
// 小岛别收（12-10：截个图小岛就成了一条细线、两个不动的点，看着像坏了）。只收真全屏的：放 PPT、看视频、F11、游戏
export const SYSTEM_OVERLAY_CLASSES = ['XamlWindow', 'Windows.UI.Core.CoreWindow', 'XamlExplorerHostIslandWindow', 'MultitaskingViewFrame', 'TaskSwitcherWnd', 'TaskSwitcherOverlayWnd', 'ForegroundStaging', 'Shell_SecondaryTrayWnd']

export function isSystemOverlayClass(name) {
  return SYSTEM_OVERLAY_CLASSES.includes(String(name || '').trim())
}

// 前台窗口把整块屏都盖住了（放 PPT、看视频那种）
export function coversDisplay(rect, display, tolerance = 2) {
  if (!rect || !display) return false
  // 点一下桌面时前台窗口就是桌面本身，它的矩形正好是整块屏，不算全屏
  if (isDesktopClass(rect.className)) return false
  if (isSystemOverlayClass(rect.className)) return false
  // 最大化的普通窗口不算：任务栏设成自动隐藏、或者在没有任务栏的副屏上，最大化的浏览器、Word 也铺满整块屏
  //（自动隐藏时 Windows 只在任务栏那边留 1–2 像素，落在上面的误差里），原来会被当成全屏、小岛收成细线。
  // 放 PPT、全屏视频、浏览器按 F11 的窗口是普通状态铺满整屏，照旧算
  if (rect.zoomed) return false
  return rect.x <= display.x + tolerance
    && rect.y <= display.y + tolerance
    && rect.x + rect.width >= display.x + display.width - tolerance
    && rect.y + rect.height >= display.y + display.height - tolerance
}

// user32 的一层薄壳：拿前台窗口的矩形和类名。
// koffi 是唯一一处外部依赖：装不上就返回 null，全屏检测整个关掉（小岛照常显示）。
let structSeq = 0

export function createUser32(koffi) {
  const user32 = koffi.load('user32.dll')
  // 结构的名字要每次都不一样：koffi 里同一个名字只能登记一次
  const rectStruct = koffi.struct(`SidemateForegroundRect${++structSeq}`, {
    Left: 'int32', Top: 'int32', Right: 'int32', Bottom: 'int32',
  })
  const getForegroundWindow = user32.func('void* GetForegroundWindow()')
  const getWindowRect = user32.func(`int GetWindowRect(void* hwnd, _Out_ ${rectStruct.name}* rect)`)
  const getClassName = user32.func('int GetClassNameW(void* hwnd, void* buf, int max)')
  const isZoomed = user32.func('int IsZoomed(void* hwnd)')
  const setForegroundWindow = user32.func('int SetForegroundWindow(void* hwnd)')
  const isWindowVisible = user32.func('int IsWindowVisible(void* hwnd)')
  const getWindowLong = user32.func('int GetWindowLongW(void* hwnd, int index)')
  const getDpiForWindow = user32.func('uint GetDpiForWindow(void* hwnd)')
  const getAsyncKeyState = user32.func('short GetAsyncKeyState(int key)')
  // 桌伴这个进程是按显示器缩放着的（Electron 那样），GetWindowRect 给的是物理像素；
  // 桌伴比的是逻辑坐标（跟缩放无关）。临时把这个线程改成「不感知缩放」，
  // 拿回来的就是逻辑坐标——跟从前用 PowerShell 问（它也不感知缩放）一个样。
  // 系统太老没有这个函数就退回到按窗口自己的缩放比例除。
  let setThreadDpi = null
  try {
    setThreadDpi = user32.func('void* SetThreadDpiAwarenessContext(void* ctx)')
  } catch {
    setThreadDpi = null
  }
  const unaware = -1n
  const classBuffer = koffi.alloc('char16_t', 256)
  return {
    getForegroundWindow() {
      return getForegroundWindow()
    },
    getWindowRect(handle) {
      const rect = { Left: 0, Top: 0, Right: 0, Bottom: 0 }
      if (setThreadDpi) {
        const previous = setThreadDpi(unaware)
        try {
          if (!getWindowRect(handle, rect)) return null
        } finally {
          setThreadDpi(previous)
        }
        return rect
      }
      if (!getWindowRect(handle, rect)) return null
      const dpi = Number(getDpiForWindow(handle)) || 96
      const scale = dpi > 96 ? dpi / 96 : 1
      if (scale === 1) return rect
      return {
        Left: rect.Left / scale,
        Top: rect.Top / scale,
        Right: rect.Right / scale,
        Bottom: rect.Bottom / scale,
      }
    },
    getClassName(handle) {
      const length = getClassName(handle, classBuffer, 256)
      if (!length || length < 0) return ''
      return String(koffi.decode.string16(classBuffer, length) || '').trim()
    },
    // 窗口是不是最大化状态
    isZoomed(handle) {
      return isZoomed(handle) !== 0
    },
    // 有没有标题栏或能拉的边框：普通窗口最大化了还有；F11 全屏、全屏视频、放映会把这两样都去掉
    framed(handle) {
      const style = getWindowLong(handle, -16) // GWL_STYLE
      return (style & 0x00C00000) === 0x00C00000 || (style & 0x00040000) !== 0 // WS_CAPTION / WS_THICKFRAME
    },
    // 把前台交给这个窗口（小岛右键菜单收起来时还给原来的程序；只有前台进程调才管用）
    activate(handle) {
      // 藏起来的窗不还（比如刚点小岛收起的任务窗：激活它，键盘就打进看不见的输入框了）；关掉的窗这里也是 0
      return Boolean(handle) && isWindowVisible(handle) !== 0 && setForegroundWindow(handle) !== 0
    },
    // 鼠标左、右、中键现在有没有按着（不管哪个窗口有焦点都问得到）：右键菜单没拿到前台时靠它认「点了外面」
    mouseDown() {
      return [0x01, 0x02, 0x04].some((key) => (getAsyncKeyState(key) & 0x8000) !== 0)
    },
    // 窗口句柄的数值：跟 Electron 的 getNativeWindowHandle() 比是不是小岛自己
    addressOf(handle) {
      return handle ? koffi.address(handle) : 0n
    },
  }
}

// 装 koffi、拿 user32。非 Windows、缺二进制、装不上，一律当作没有全屏检测。
let user32Promise = null
let user32Loaded = null

// 已经装好的 user32（没装好是 null）：右键菜单要同步拿前台窗口，等不了 promise
export const readyUser32 = () => user32Loaded

// 最近一个不是小岛的前台窗口（盯前台时顺手记）：右键按下那一下 Windows 已经把小岛叫到前台了，
// 弹菜单时再问前台问到的是小岛自己，所以菜单收起来要还给这个
let lastFront = null
let islandAddress = null
// 桌伴自己的小窗（右键菜单窗）：跟小岛一样不算「原来在前台的那个」
const ownAddresses = new Set()
export const lastFrontWindow = () => lastFront
const addressOfHandle = (handle) => {
  try { return Buffer.isBuffer(handle) && handle.length >= 8 ? handle.readBigUInt64LE(0) : null } catch { return null }
}
// handle：小岛窗口的 getNativeWindowHandle()（Buffer）
export function setIslandWindow(handle) {
  islandAddress = addressOfHandle(handle)
}
// handle：右键菜单窗的 getNativeWindowHandle()
export function setOwnWindow(handle) {
  const address = addressOfHandle(handle)
  if (address !== null) ownAddresses.add(address)
}

export async function loadUser32() {
  if (process.platform !== 'win32') return null
  if (!user32Promise) {
    user32Promise = (async () => {
      try {
        const mod = await import('koffi')
        const koffi = mod.default ?? mod
        if (!koffi?.load) return null
        user32Loaded = createUser32(koffi)
        return user32Loaded
      } catch {
        return null
      }
    })()
  }
  return user32Promise
}

// 「普通的最大化窗口」（不算全屏）：最大化了、而且还带标题栏或边框。
// 最大化的窗口按 F11 进全屏，Windows 还说它是最大化（真机上资源管理器就是这样），只是标题栏和边框没了，
// 所以光看最大化会把这种全屏放过去。问不到（koffi 出错）就当没最大化：退回老逻辑，别把这一轮的矩形整个丢掉
function zoomedOf(api, handle) {
  try {
    if (typeof api.isZoomed !== 'function' || api.isZoomed(handle) !== true) return false
    return typeof api.framed === 'function' ? api.framed(handle) === true : true
  } catch {
    return false
  }
}

// 前台窗口的矩形：跟老版本给出去的一样（x / y / width / height / 类名）
export function readForeground(api) {
  if (!api) return null
  const handle = api.getForegroundWindow()
  if (!handle) return null
  if (typeof api.addressOf === 'function') {
    const address = api.addressOf(handle)
    if (address !== islandAddress && !ownAddresses.has(address)) lastFront = handle
  }
  const rect = api.getWindowRect(handle)
  if (!rect) return null
  return {
    x: Number(rect.Left) || 0,
    y: Number(rect.Top) || 0,
    width: (Number(rect.Right) || 0) - (Number(rect.Left) || 0),
    height: (Number(rect.Bottom) || 0) - (Number(rect.Top) || 0),
    className: String(api.getClassName(handle) || '').trim(),
    zoomed: zoomedOf(api, handle),
  }
}

// 盯着前台窗口：每隔 pollMs 问一次，问到了就交出去。
// 问不到（koffi 装不上、非 Windows）就安静地什么都不做：小岛照常显示，只是不会收成细线。
// options.api 可以塞一份假的 user32 进来（测试用）；options.load 可以换掉装载的办法。
export function watchForeground(onRect, options = {}) {
  const pollMs = options.pollMs ?? 700
  let timer = null
  let stopped = false
  const stop = () => {
    stopped = true
    if (timer) {
      clearInterval(timer)
      timer = null
    }
  }
  const start = (api) => {
    if (stopped || !api) return
    const tick = () => {
      if (stopped) return
      let rect = null
      try {
        rect = readForeground(api)
      } catch {
        return
      }
      if (rect) onRect(rect)
    }
    tick()
    timer = setInterval(tick, pollMs)
    if (typeof timer.unref === 'function') timer.unref()
  }
  if (options.api) {
    start(options.api)
    return stop
  }
  const loader = options.load || loadUser32
  Promise.resolve()
    .then(() => loader())
    .then((api) => start(api))
    .catch(() => {})
  return stop
}
