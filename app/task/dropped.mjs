// 拖进来的文件分两种：资源管理器里拖的有路径，交路径；
// 浏览器、微信、截图工具里直接拖出来的图没有路径（getPathForFile 给空串），读成字节交主进程存成「贴的图-N」。
// 没路径又不是图的（比如邮件附件）接不了，跳过。小岛和任务窗都用这一份。
export async function splitDropped(files, pathOf) {
  const paths = []
  const images = []
  for (const file of files) {
    let path = ''
    try { path = pathOf(file) || '' } catch { /* 拿不到就当没路径 */ }
    if (path) paths.push(path)
    else if (typeof file?.type === 'string' && file.type.startsWith('image/')) {
      try {
        images.push({ bytes: new Uint8Array(await file.arrayBuffer()), mime: file.type })
      } catch { /* 读不出来的那张跳过 */ }
    }
  }
  return { paths, images }
}
