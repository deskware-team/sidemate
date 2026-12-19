// 手搓的图（不往仓里放二进制样本）：文件头里带着宽高，验图够用。
// 只造头，不造整张图：宽高写在固定的位置上，模型那边才看得见。

// PNG：8 字节签名 + IHDR 块（宽高各 4 字节）
export function pngBytes(width, height) {
  const buf = Buffer.alloc(24)
  buf.writeUInt8(0x89, 0)
  buf.write('PNG\r\n\x1a\n', 1, 'latin1')
  buf.writeUInt32BE(13, 8)
  buf.write('IHDR', 12, 'latin1')
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(height, 20)
  return buf
}

// JPEG：SOI + SOF0（精度 1 字节、宽高各 2 字节）
export function jpegBytes(width, height) {
  const buf = Buffer.alloc(21)
  buf.writeUInt8(0xff, 0)
  buf.writeUInt8(0xd8, 1)
  buf.writeUInt8(0xff, 2)
  buf.writeUInt8(0xc0, 3)
  buf.writeUInt16BE(17, 4)
  buf.writeUInt8(8, 6)
  buf.writeUInt16BE(height, 7)
  buf.writeUInt16BE(width, 9)
  buf.writeUInt8(3, 11)
  return buf
}

// JPEG：真 JPEG，宽高（SOF 段）却在前 256 KB 之后：前面塞几段大注释，验图要再往后找
export function jpegBytesFar(width, height, pad = 300 * 1024) {
  const sof = Buffer.alloc(12)
  sof.writeUInt8(0xff, 0)
  sof.writeUInt8(0xc0, 1)
  sof.writeUInt16BE(17, 2)
  sof.writeUInt8(8, 4)
  sof.writeUInt16BE(height, 5)
  sof.writeUInt16BE(width, 7)
  sof.writeUInt8(3, 9)
  const parts = [Buffer.from([0xff, 0xd8])]
  let left = pad
  while (left > 0) {
    // 一段最多 65535 字节（含长度字段），超了就再塞一段
    const n = Math.min(left, 65533)
    const comment = Buffer.alloc(4 + n)
    comment.writeUInt8(0xff, 0)
    comment.writeUInt8(0xfe, 1)
    comment.writeUInt16BE(n + 2, 2)
    comment.fill(0x20, 4)
    parts.push(comment)
    left -= n
  }
  parts.push(sof)
  return Buffer.concat(parts)
}

// WebP：RIFF + WEBP + VP8X 块（画布宽高各 3 字节小端，存的是减一）
export function webpBytes(width, height) {
  const buf = Buffer.alloc(30)
  buf.write('RIFF', 0, 'latin1')
  buf.writeUInt32LE(22, 4)
  buf.write('WEBP', 8, 'latin1')
  buf.write('VP8X', 12, 'latin1')
  buf.writeUInt32LE(10, 16)
  buf.writeUIntLE(width - 1, 24, 3)
  buf.writeUIntLE(height - 1, 27, 3)
  return buf
}
