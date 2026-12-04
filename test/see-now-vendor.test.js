import test from 'node:test'
import assert from 'node:assert/strict'
import { inflateSync } from 'node:zlib'
import { captureArgs, sourceArgs } from '../src/modules/see-now/vendor/capture.js'
import { solveSkyline } from '../src/modules/see-now/vendor/pack.js'
import { encodePng, testCard } from '../src/modules/see-now/vendor/png.js'
import { fitCanvasToTokens, imageTokens } from '../src/modules/see-now/vendor/tokens.js'

test('see-now screen capture arguments stay on Windows desktop capture inputs', () => {
  assert.deepEqual(sourceArgs({ kind: 'screen', engine: 'gdigrab' }, { platform: 'win32', fps: 8 }), [
    '-f', 'gdigrab', '-framerate', '8', '-draw_mouse', '0', '-i', 'desktop',
  ])
  assert.deepEqual(sourceArgs({ kind: 'screen', engine: 'ddagrab' }, { platform: 'win32', fps: 12 }), [
    '-f', 'lavfi', '-i', 'ddagrab=framerate=12:draw_mouse=0',
  ])

  const args = captureArgs({
    source: { kind: 'screen', engine: 'gdigrab' }, width: 798, height: 450,
    fps: 12, ffmpegPath: 'ffmpeg.exe', engine: 'gdigrab', platform: 'win32',
  })
  assert.equal(args[0], 'ffmpeg.exe')
  assert.ok(args.includes('gdigrab'))
  assert.ok(args.includes('rawvideo'))
  assert.ok(args.includes('rgb24'))
  assert.equal(args.at(-1), '-')
})

test('camera inputs use explicit devices on Windows and macOS', () => {
  assert.deepEqual(sourceArgs({ kind: 'camera', device: 'USB Camera' }, { platform: 'win32', fps: 8 }), [
    '-rtbufsize', '256M', '-f', 'dshow', '-i', 'video=USB Camera',
  ])
  assert.deepEqual(sourceArgs({ kind: 'camera', device: '0' }, { platform: 'darwin', fps: 8 }), [
    '-f', 'avfoundation', '-framerate', '8', '-i', '0:none',
  ])
  const cameraArgs = captureArgs({
    source: { kind: 'camera', device: 'USB Camera' }, width: 798, height: 450,
    fps: 4, ffmpegPath: 'ffmpeg.exe', platform: 'win32',
  })
  assert.ok(cameraArgs.includes('video=USB Camera'))
  assert.ok(cameraArgs.includes('-an'))
  assert.equal(cameraArgs.at(-1), '-')
})

test('OBS virtual camera and RTMP loopback inputs use explicit FFmpeg sources', () => {
  assert.deepEqual(sourceArgs({ kind: 'obs', device: 'OBS Virtual Camera' }, { platform: 'win32', fps: 8 }), [
    '-rtbufsize', '256M', '-f', 'dshow', '-i', 'video=OBS Virtual Camera',
  ])
  const rtmp = sourceArgs({ kind: 'rtmp', url: 'rtmp://127.0.0.1:19350/live/see-now' }, { platform: 'linux' })
  assert.deepEqual(rtmp, ['-listen', '1', '-i', 'rtmp://127.0.0.1:19350/live/see-now'])
  const args = captureArgs({ source: { kind: 'rtmp', url: 'rtmp://127.0.0.1:19350/live/see-now' }, width: 798, height: 450, fps: 4, platform: 'linux' })
  assert.ok(args.includes('0:v:0'))
  assert.ok(args.includes('-an'))
})

test('local video source uses realtime pacing only when requested and restricts FFmpeg protocols', () => {
  const realtime = sourceArgs({ kind: 'file', path: 'C:\\videos\\clip.mp4', realtime: true }, { platform: 'win32' })
  assert.ok(realtime.includes('-re'))
  assert.ok(realtime.includes('file'))
  assert.ok(!realtime.includes('http'))
  const fast = sourceArgs({ kind: 'file', path: '/tmp/clip.mp4', realtime: false }, { platform: 'linux' })
  assert.ok(!fast.includes('-re'))
})

test('see-now token canvas stays within requested budget', () => {
  assert.equal(imageTokens(0, 100), 0)
  assert.ok(imageTokens(798, 450) > 0)
  assert.ok(imageTokens(4096, 2160) <= 1024)
  const canvas = fitCanvasToTokens(16 / 9, { maxTokens: 384, maxSide: 1300 })
  assert.ok(canvas)
  assert.ok(canvas.tokens <= 384)
  assert.ok(Math.abs(canvas.width / canvas.height - 16 / 9) < 0.02)
})

test('see-now skyline layout preserves order and keeps every cell on canvas', () => {
  const tiers = [2, 8, 7, 3, 8, 8, 1, 5, 5, 8, 6, 2]
  const result = solveSkyline(tiers)
  assert.equal(result.cells.length, tiers.length)
  assert.deepEqual(result.cells.map((cell) => cell.seq), tiers.map((_, i) => i))
  for (const cell of result.cells) {
    assert.ok(cell.x >= -1e-9 && cell.y >= -1e-9)
    assert.ok(cell.x + cell.w <= 1 + 1e-9)
    assert.ok(cell.y + cell.h <= 1 + 1e-9)
  }
})

test('see-now PNG encoder writes a valid lossless RGB image', () => {
  const { rgb, width, height } = testCard(64, 36)
  const png = encodePng(rgb, width, height)
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')

  let offset = 8
  let raw = null
  while (offset < png.length) {
    const length = png.readUInt32BE(offset)
    const type = png.toString('ascii', offset + 4, offset + 8)
    if (type === 'IDAT') raw = inflateSync(png.subarray(offset + 8, offset + 8 + length))
    offset += 12 + length
  }
  assert.ok(raw)
  const stride = width * 3
  for (let y = 0; y < height; y += 1) {
    const start = y * (stride + 1)
    assert.equal(raw[start], 0)
    assert.deepEqual(raw.subarray(start + 1, start + 1 + stride), rgb.subarray(y * stride, (y + 1) * stride))
  }
})
