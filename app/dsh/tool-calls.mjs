// 这一轮的工具调用：编号 → 工具名和参数（权限卡、失败的那一步靠它说是哪个工具），每个工具调了几次（用量页「用到的工具」）。
// 12-15 起不再记「最近做过的」那份工具流水（不是用户视角，Grok Bot 也没有这一块；用户点过的权限卡留在对话里，见 app/task/perm-record.mjs）。

export function createToolCalls() {
  // 工具调用编号 → 工具名和参数
  const toolNames = new Map()
  // 这一轮每个工具调了几次
  const tools = {}

  // 模型开始用一次工具：数一次，记下是哪个工具、调了什么
  const call = (update) => {
    const name = update?.title || ''
    if (name) tools[name] = (tools[name] || 0) + 1
    if (update?.toolCallId) toolNames.set(update.toolCallId, { name, input: update.rawInput })
  }

  return { toolNames, tools, call }
}

// 写文件的工具（跟 app/task/grants.mjs 的 FILE_TOOLS 一样）做完了：写的是哪个文件（模型给的路径，可能是相对的）。别的工具、没路径的给空
// 伙伴写到资料外面的文件要列进资料（app/bots/made-outside.mjs，12-16 ）
const WRITE_TOOLS = new Set(['write', 'edit', 'apply_patch', 'str_replace_editor'])
export function wrotePath(one) {
  if (!one || !WRITE_TOOLS.has(one.name)) return ''
  const input = one.input && typeof one.input === 'object' ? one.input : {}
  for (const key of ['file_path', 'filePath', 'path']) if (typeof input[key] === 'string' && input[key].trim()) return input[key].trim()
  return ''
}
