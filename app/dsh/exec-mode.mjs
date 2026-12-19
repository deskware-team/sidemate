// 「伙伴在我电脑上跑命令」那三档（设置 · 能力 · 权限）：照常（normal，没存过就是它）＝命令照 dsh 沙箱的
// 默认做法跑（写只落在会话工作区和私有临时目录里，要越出去由模型走 dsh 的升权流程问一次）；
// 每次都问（always）＝每条命令都发起审批问用户；从不（never）＝命令一律拒、文件工具照常。
// 存 ability.json 的 execMode 字段（跟检索范围的 findScopes 同一份文件），认得的值只有这三个。
// 为什么单独一份小文件：认值这一段 dsh 进程（bot 范围插件，生成时把这份源码原样嵌进去）和
// 桌伴主进程（app/settings/permissions.mjs）两边都要用——跟 app/dsh/read-scope.mjs 一个路子，
// 纯函数、不 import 任何东西，嵌进插件也不怕相对 import 认不了。

// 认值：只认那三个；没存过、别的值、不是对象都当「照常」
export function execModeOf(raw) {
  const mode = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw.execMode : null
  return mode === 'always' || mode === 'never' ? mode : 'normal'
}
