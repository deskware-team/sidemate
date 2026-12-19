// 全局快捷键叫出 / 收起任务窗（0.5.1）：照 ChatGPT（Alt+Space 叫出小窗）、Claude Desktop（Ctrl+Alt+Space），
// 用 Electron 自带的 globalShortcut。默认 Ctrl+Alt+Space（11-13 定：Ctrl+Space 是输入法、Alt+Space 是系统菜单，
// 而且 ChatGPT、Copilot、Gemini、PowerToys Run 都抢 Alt+Space）；设置「显示」里能改、能关；被别的程序占了就说一声。
// 按下去走跟点小岛一样的那条路（开着收起、收着叫出；没配模型走首次运行）。
// 存在设置.json 的 hotkey（app/byok/vault.mjs）。纯逻辑，globalShortcut 从外面给，拿假的就能测。

export const DEFAULT_HOTKEY = 'Control+Alt+Space'
const MODS = new Set(['Control', 'Alt', 'Shift', 'Super'])
// Windows 自己留着的组合：抢过来系统就不认了（Alt+F4 关窗、Win+L 锁屏那些）
const SYSTEM = new Set(['Alt+F4', 'Alt+Tab', 'Alt+Shift+Tab', 'Alt+Space', 'Alt+Escape', 'Control+Escape', 'Control+Shift+Escape', 'Control+Alt+Delete'].map(sortKey))
// 复制、粘贴这类常用键：抢了用户就没法复制粘贴了
const EDIT = new Set(['C', 'V', 'X', 'Z', 'Y', 'A', 'S', 'F', 'P', 'W', 'N', 'T', 'O', 'R'])
// 被别的程序占了的时候，按顺序推荐这几个里没被占的
const SUGGEST = ['Control+Alt+Space', 'Control+Alt+K', 'Control+Shift+Space', 'Control+Alt+J', 'Alt+Shift+K']

// 修饰键顺序无关（Alt+Control+Delete 跟 Control+Alt+Delete 一样）
function sortKey(accel) {
  return String(accel ?? '').split('+').filter(Boolean).sort().join('+')
}

// 结构对不对：两到四个键、只有一个动作键、不能有重复
function shapeOk(accel) {
  const parts = String(accel ?? '').split('+').filter(Boolean)
  const keys = parts.filter((one) => !MODS.has(one))
  return parts.length >= 2 && parts.length <= 4 && keys.length === 1 && new Set(parts).size === parts.length
}

// 这组键有没有毛病：'' 能用；'shape' 不像样；'system' 系统自己留着；'edit' 常用编辑键
export function hotkeyProblem(accel) {
  const parts = String(accel ?? '').split('+').filter(Boolean)
  const keys = parts.filter((one) => !MODS.has(one))
  if (!shapeOk(accel)) return 'shape'
  // 带 Win 键的组合 Windows 自己留着
  if (parts.includes('Super')) return 'system'
  // 至少要带 Ctrl 或 Alt（只按 Shift+A 会挡住用户打大写字母）
  if (!parts.includes('Control') && !parts.includes('Alt')) return 'shape'
  if (SYSTEM.has(sortKey(accel))) return 'system'
  // 复制、粘贴这类：只带 Ctrl 才算，加了别的修饰键的不算
  const mods = parts.filter((one) => MODS.has(one))
  if (mods.length === 1 && mods[0] === 'Control' && EDIT.has(keys[0])) return 'edit'
  return ''
}

// 组合键像不像样：没毛病才算
export function validHotkey(accel) {
  return hotkeyProblem(accel) === ''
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
  // 结构像样、还带一个修饰键才算；像不像样（有没有 Ctrl / Alt、是不是系统键）留给 hotkeyProblem 说
  if (!shapeOk(accel)) return ''
  if (!mods.some((one) => one === 'Control' || one === 'Alt' || one === 'Super')) return ''
  return accel
}

// 给人看的写法：Control+Alt+Space → Ctrl + Alt + Space
export function hotkeyText(accel) {
  return String(accel ?? '').split('+').filter(Boolean).map((one) => (one === 'Control' ? 'Ctrl' : one === 'Super' ? 'Win' : one)).join(' + ')
}

// shortcut：Electron 的 globalShortcut（register / unregister）；read() / write(value)：存取设置；onPress：按下去做什么
export function createHotkey({ shortcut, read, write, onPress, log = () => {} }) {
  let active = '' // 现在注册着的
  let taken = '' // 想注册、但被别的程序占了的那个
  let suggest = '' // 推荐给用户的那个没被占的组合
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
    if (ok) { active = accel; suggest = '' }
    else { taken = accel; suggest = suggestOf(accel) }
    log('hotkey', { accel, ok })
  }
  // 被占了：按顺序挑一个没被占的推荐给用户（试完马上注销，不占着）
  function suggestOf(accel) {
    for (const one of SUGGEST) {
      if (one === accel) continue
      let ok = false
      try { ok = shortcut.register(one, () => {}) } catch { ok = false }
      if (!ok) continue
      try { shortcut.unregister(one) } catch { /* 注销不了不管 */ }
      return one
    }
    return ''
  }
  const state = () => ({ accelerator: wanted(), text: hotkeyText(wanted()), on: wanted() !== '', active: active !== '', taken: taken !== '', suggest: hotkeyText(suggest), defaultText: hotkeyText(DEFAULT_HOTKEY) })
  return {
    start() { register(wanted()); return state() },
    // 改成 accel（'' 是关掉）：记下来、重新注册；被占了照样记着（下次起来再试），回状态让设置页说一声
    set(accel) {
      const next = accel === '' ? '' : String(accel ?? '')
      if (next) {
        const problem = hotkeyProblem(next)
        if (problem) return { ...state(), bad: true, problem }
      }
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
