// 全局快捷键叫出 / 收起任务窗（0.5.1）：照 ChatGPT（Alt+Space 叫出小窗）、Claude Desktop（Ctrl+Alt+Space），
// 用 Electron 自带的 globalShortcut。默认 Ctrl+Alt+Space（11-13 定：Ctrl+Space 是输入法、Alt+Space 是系统菜单，
// 而且 ChatGPT、Copilot、Gemini、PowerToys Run 都抢 Alt+Space）；设置「显示」里能改、能关；被别的程序占了就说一声。
// 按下去走跟点小岛一样的那条路（开着收起、收着叫出；没配模型走首次运行）。
// 存在设置.json 的 hotkey（app/byok/vault.mjs）。纯逻辑，globalShortcut 从外面给，拿假的就能测。

export const DEFAULT_HOTKEY = 'Control+Alt+Space'
const MODS = new Set(['Control', 'Alt', 'Shift', 'Super'])

// 组合键像不像样：至少一个 Ctrl / Alt，加一个不是修饰键的键（只按 Shift+A 会挡住用户打大写字母）
export function validHotkey(accel) {
  const parts = String(accel ?? '').split('+').filter(Boolean)
  if (parts.length < 2 || parts.length > 4) return false
  const keys = parts.filter((one) => !MODS.has(one))
  return keys.length === 1 && parts.some((one) => one === 'Control' || one === 'Alt') && new Set(parts).size === parts.length
}

// 页面上按下去的那一下（keydown 的 key / code 和四个修饰键）→ Electron 认的写法（Control+Alt+Space）；不像样回空串
export function hotkeyOf({ key, code, ctrlKey, altKey, shiftKey, metaKey } = {}) {
  const mods = [ctrlKey && 'Control', altKey && 'Alt', shiftKey && 'Shift', metaKey && 'Super'].filter(Boolean)
  let main = ''
  const c = String(code ?? '')
  if (/^Key[A-Z]$/.test(c)) main = c.slice(3)
  else if (/^Digit[0-9]$/.test(c)) main = c.slice(5)
  else if (/^F([1-9]|1[0-9]|2[0-4])$/.test(c)) main = c
  else if (c === 'Space') main = 'Space'
  else if (['Enter', 'Tab', 'Backspace', 'Delete', 'Insert', 'Home', 'End', 'PageUp', 'PageDown'].includes(c)) main = c === 'Enter' ? 'Return' : c
  else if (/^Arrow(Up|Down|Left|Right)$/.test(c)) main = c.slice(5)
  else if (['Backquote', 'Minus', 'Equal', 'BracketLeft', 'BracketRight', 'Backslash', 'Semicolon', 'Quote', 'Comma', 'Period', 'Slash'].includes(c)) main = { Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/' }[c]
  if (!main || ['Control', 'Alt', 'Shift', 'Meta'].includes(String(key ?? ''))) return ''
  const accel = [...mods, main].join('+')
  return validHotkey(accel) ? accel : ''
}

// 给人看的写法：Control+Alt+Space → Ctrl + Alt + Space
export function hotkeyText(accel) {
  return String(accel ?? '').split('+').filter(Boolean).map((one) => (one === 'Control' ? 'Ctrl' : one === 'Super' ? 'Win' : one)).join(' + ')
}

// shortcut：Electron 的 globalShortcut（register / unregister）；read() / write(value)：存取设置；onPress：按下去做什么
export function createHotkey({ shortcut, read, write, onPress, log = () => {} }) {
  let active = '' // 现在注册着的
  let taken = '' // 想注册、但被别的程序占了的那个
  const wanted = () => {
    const saved = read()
    return saved === undefined ? DEFAULT_HOTKEY : saved
  }
  function register(accel) {
    if (active) { try { shortcut.unregister(active) } catch { /* 注销不了不管 */ } }
    active = ''
    taken = ''
    if (!accel) return
    let ok = false
    try { ok = shortcut.register(accel, () => onPress()) } catch { ok = false }
    if (ok) active = accel
    else taken = accel
    log('hotkey', { accel, ok })
  }
  const state = () => ({ accelerator: wanted(), text: hotkeyText(wanted()), on: wanted() !== '', active: active !== '', taken: taken !== '', defaultText: hotkeyText(DEFAULT_HOTKEY) })
  return {
    start() { register(wanted()); return state() },
    // 改成 accel（'' 是关掉）：记下来、重新注册；被占了照样记着（下次起来再试），回状态让设置页说一声
    set(accel) {
      const next = accel === '' ? '' : String(accel ?? '')
      if (next && !validHotkey(next)) return { ...state(), bad: true }
      write(next)
      register(next)
      return state()
    },
    state,
    stop() { if (active) { try { shortcut.unregister(active) } catch { /* 不管 */ } } active = '' },
  }
}

// 主进程一份：main.mjs 起来时 use 一次，设置窗那头通过它读、改
let service = null
export function useHotkey(one) { service = one }
export function hotkeyService() { return service }
