import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MAX_PACKET, createReader, encodeFrame, encodeJson } from '../../app/browser/frames.mjs'

const collect = () => {
  const got = []
  const errors = []
  const reader = createReader((m) => got.push(m), (e) => errors.push(e.message))
  return { got, errors, reader }
}

test('JSON 包和画面包原样收回来', () => {
  const { got, errors, reader } = collect()
  const jpeg = Buffer.from([0xff, 0xd8, 1, 2, 3, 0xff, 0xd9])
  reader.push(Buffer.concat([encodeJson({ type: 'view', on: true }), encodeFrame({ width: 1280, height: 720, jpeg })]))
  assert.deepEqual(errors, [])
  assert.deepEqual(got[0], { kind: 'json', message: { type: 'view', on: true } })
  assert.equal(got[1].kind, 'frame')
  assert.equal(got[1].width, 1280)
  assert.equal(got[1].height, 720)
  assert.deepEqual([...got[1].jpeg], [...jpeg])
})

test('一个字节一个字节地来也拼得出整包，中文不乱', () => {
  const { got, reader } = collect()
  const bytes = Buffer.concat([encodeJson({ type: 'text', text: '人工智能 政策' }), encodeJson({ type: 'view', on: false })])
  for (const b of bytes) reader.push(Buffer.from([b]))
  assert.deepEqual(got.map((m) => m.message), [{ type: 'text', text: '人工智能 政策' }, { type: 'view', on: false }])
})

test('长度乱了就报错，后面的字节都不再解', () => {
  const { got, errors, reader } = collect()
  const bad = Buffer.alloc(5)
  bad.writeUInt32BE(MAX_PACKET + 1, 0)
  reader.push(bad)
  reader.push(encodeJson({ type: 'view', on: true }))
  assert.equal(got.length, 0)
  assert.equal(errors.length, 1)
})

test('种类不认识、JSON 解不开都报错', () => {
  for (const body of [Buffer.from([9, 1, 2]), Buffer.concat([Buffer.from([1]), Buffer.from('{oops', 'utf8')])]) {
    const { errors, reader } = collect()
    const head = Buffer.alloc(4)
    head.writeUInt32BE(body.length, 0)
    reader.push(Buffer.concat([head, body]))
    assert.equal(errors.length, 1)
  }
})

test('JSON 包超过上限：只丢掉这一包，管道不断', () => {
  const got = []
  const errors = []
  const limited = []
  const reader = createReader(
    (m) => got.push(m),
    (e) => errors.push(e.message),
    { maxJson: 1024, onLimit: (info) => limited.push(info) },
  )
  const big = { type: 'pages', pages: [{ id: 'p1', url: 'x'.repeat(4096) }] }
  reader.push(encodeJson(big))
  reader.push(encodeJson({ type: 'view', on: true }))
  assert.deepEqual(errors, []) // 管道没坏
  assert.equal(limited.length, 1) // 记了一条：这一包太大
  assert.ok(limited[0].length > 1024)
  assert.equal(got.length, 1) // 后面那一包照样收到
  assert.equal(got[0].message.type, 'view')
})

test('JSON 包太大：来的字节直接扔掉，不攒在内存里', () => {
  const got = []
  const reader = createReader((m) => got.push(m), () => {}, { maxJson: 1024 })
  const big = encodeJson({ type: 'pages', url: 'x'.repeat(64 * 1024) })
  for (let off = 0; off < big.length; off += 4096) reader.push(big.subarray(off, off + 4096))
  reader.push(encodeJson({ type: 'view', on: true }))
  assert.equal(got.length, 1)
  assert.equal(got[0].message.type, 'view')
})
