import test from 'node:test'
import assert from 'node:assert/strict'
import { createSeeNowCapture } from '../src/modules/see-now/session.js'

const noop = () => {}

function makeCapture(overrides = {}) {
  const calls = { picks: 0, spawns: 0, stops: 0 }
  let frame
  let close
  const capture = createSeeNowCapture({
    platform: 'win32',
    ffmpegPath: 'ffmpeg.exe',
    fps: 2,
    pickScreenEngineFn: async () => { calls.picks += 1; return 'gdigrab' },
    createPipelineFn: (options) => {
      const sheets = []
      return {
        push: (next) => { frame = next },
        get pending() { return sheets.length },
        take: () => sheets.shift() || null,
        get hasFrame() { return Boolean(frame) },
      flushNow: () => frame ? { png: Buffer.from('png'), frames: [frame], w: 798, h: 450 } : null,
        ...options,
      }
    },
    spawnFramesFn: (args) => {
      calls.spawns += 1
      args.onFrame({ t: 0, buf: Buffer.alloc(798 * 450 * 3) })
      let resolve
      const done = new Promise((r) => { resolve = r })
      close = () => resolve({ frames: 1, code: null })
      return { done, stop: () => { calls.stops += 1; close() }, pause: noop, resume: noop }
    },
    getScreenWarning: () => null,
    ...overrides,
  })
  return { capture, calls, close: () => close?.() }
}

test('capture is inert until start and repeated start reuses the same Windows capture process', async () => {
  const s = makeCapture()
  assert.equal(s.calls.picks, 0)
  assert.equal(s.calls.spawns, 0)

  const first = await s.capture.start()
  const second = await s.capture.start()
  assert.equal(first.ok, true)
  assert.equal(second.already, true)
  assert.equal(s.calls.picks, 1)
  assert.equal(s.calls.spawns, 1)
  assert.equal(s.capture.state().running, true)
})

test('capture only exposes a stitched image after a frame has arrived', async () => {
  const s = makeCapture({
    spawnFramesFn: (args) => {
      s.calls.spawns += 1
      return { done: new Promise(() => {}), stop: () => { s.calls.stops += 1 }, onFrame: args.onFrame }
    },
  })
  await s.capture.start()
  const result = s.capture.peek()
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'not-ready')
  s.capture.stop()
})

test('dispose during screen probe prevents a late child process from starting', async () => {
  let finishProbe
  const s = makeCapture({
    pickScreenEngineFn: () => new Promise((resolve) => { finishProbe = resolve }),
  })
  const starting = s.capture.start()
  await Promise.resolve()
  const disposing = s.capture.dispose()
  finishProbe('gdigrab')
  const result = await starting
  await disposing
  assert.equal(result.ok, false)
  assert.equal(s.calls.spawns, 0)
  assert.equal(s.capture.state().running, false)
})

test('a synchronous frame-processing failure stops ffmpeg and leaves capture stopped', async () => {
  let stopped = 0
  let finish
  const s = makeCapture({
    createPipelineFn: () => ({
      push() { throw new Error('bad rgb frame') },
      get pending() { return 0 },
      get hasFrame() { return false },
      take: () => null,
      flushNow: () => null,
    }),
    spawnFramesFn: (args) => {
      s.calls.spawns += 1
      args.onFrame({ t: 0, buf: Buffer.alloc(798 * 450 * 3) })
      const done = new Promise((resolve) => { finish = resolve })
      return { done, stop: () => { stopped += 1; finish({ code: null }) } }
    },
  })
  const result = await s.capture.start()
  assert.equal(result.ok, false)
  assert.match(result.message, /bad rgb frame/)
  assert.equal(stopped, 1)
  assert.equal(s.capture.state().running, false)
})

test('stop kills the active child exactly once and leaves the session stopped', async () => {
  const s = makeCapture()
  await s.capture.start()
  await s.capture.stop()
  await s.capture.stop()
  assert.equal(s.calls.stops, 1)
  assert.equal(s.capture.state().running, false)
})

test('stop waits until the active ffmpeg process has exited', async () => {
  let finish
  let stopResolved = false
  const s = makeCapture({
    spawnFramesFn: () => {
      s.calls.spawns += 1
      const done = new Promise((resolve) => { finish = resolve })
      return { done, stop: () => { s.calls.stops += 1 }, pause: noop, resume: noop }
    },
  })
  await s.capture.start()
  const stopping = s.capture.stop().then(() => { stopResolved = true })
  await Promise.resolve()
  assert.equal(stopResolved, false)
  const restart = await s.capture.start()
  assert.equal(restart.ok, false)
  assert.equal(s.calls.spawns, 1)
  finish({ frames: 0, code: null })
  await stopping
  assert.equal(stopResolved, true)
  assert.equal(s.capture.state().running, false)
})

test('stop during engine probe cancels startup and waits for the probe to settle', async () => {
  let finishProbe
  const s = makeCapture({
    pickScreenEngineFn: () => new Promise((resolve) => { finishProbe = resolve }),
  })
  const starting = s.capture.start()
  await Promise.resolve()
  let stopped = false
  const stopping = s.capture.stop().then(() => { stopped = true })
  finishProbe('gdigrab')
  const result = await starting
  await stopping
  assert.equal(result.ok, false)
  assert.equal(stopped, true)
  assert.equal(s.calls.spawns, 0)
  assert.equal(s.capture.state().starting, false)
})

test('configure updates the ffmpeg path and cancels a running process when capture settings change', async () => {
  const s = makeCapture()
  await s.capture.start()
  s.capture.configure({ ffmpegPath: 'D:\\tools\\ffmpeg.exe', ffmpegAvailable: true, fps: 3 })
  assert.equal(s.calls.stops, 1)
  assert.equal(s.capture.state().running, false)
  await s.capture.stop()

  const restarted = await s.capture.start()
  assert.equal(restarted.ok, true)
  s.capture.dispose()
})

test('camera capture skips screen-engine probing and keeps the selected device', async () => {
  let argsSeen
  const s = makeCapture({
    source: { kind: 'camera', device: 'USB Camera' },
    spawnFramesFn: (args) => {
      argsSeen = args
      args.onFrame({ t: 0, buf: Buffer.alloc(798 * 450 * 3) })
      let finish
      const done = new Promise((resolve) => { finish = resolve })
      return { done, stop: () => finish({ frames: 1, code: null }) }
    },
  })
  const started = await s.capture.start()
  assert.equal(started.ok, true)
  assert.equal(s.calls.picks, 0)
  assert.equal(argsSeen.source.kind, 'camera')
  assert.equal(argsSeen.source.device, 'USB Camera')
  assert.equal(s.capture.state().source.device, 'USB Camera')
  await s.capture.stop()
})

test('camera capability is false outside supported desktop platforms', () => {
  const s = makeCapture({ platform: 'linux', source: { kind: 'camera', device: 'USB Camera' } })
  assert.equal(s.capture.state().supported, false)
  assert.equal(s.capture.state().platform, 'linux')
})

test('small positive screen regions are preserved instead of silently reverting to full screen', () => {
  const s = makeCapture({ source: { kind: 'screen', region: { x: 0, y: 0, w: 1, h: 1 } } })
  assert.deepEqual(s.capture.state().source.region, { x: 0, y: 0, w: 1, h: 1 })
})

test('screen region is passed into the pipeline with aspect-preserving frame dimensions', async () => {
  let pipelineOptions
  let argsSeen
  const region = { x: 10, y: 20, w: 640, h: 480 }
  const s = makeCapture({
    source: { kind: 'screen', region },
    createPipelineFn: (options) => {
      pipelineOptions = options
      return {
        push: (next) => { frame = next },
        get pending() { return 0 },
        get hasFrame() { return Boolean(frame) },
        take: () => null,
        flushNow: () => null,
        ...options,
      }
    },
    spawnFramesFn: (args) => {
      argsSeen = args
      let finish
      const done = new Promise((resolve) => { finish = resolve })
      return { done, stop: () => finish({ frames: 0, code: null }) }
    },
  })
  const started = await s.capture.start()
  assert.equal(started.ok, true)
  assert.deepEqual(argsSeen.source.region, region)
  assert.deepEqual(pipelineOptions.region, region)
  assert.equal(pipelineOptions.maxFrames, 4)
  assert.ok(Math.abs(s.capture.state().width / s.capture.state().height - 4 / 3) < 0.01)
  await s.capture.stop()
})
