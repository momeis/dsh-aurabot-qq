import test from 'node:test'
import assert from 'node:assert/strict'
import { createSeeNowCapture } from '../src/modules/see-now/session.js'

test('Linux screen capture uses the portal worker without requiring FFmpeg and forwards its stream size', async () => {
  let portalOptions
  let resolveDone
  let pushed
  let ffmpegSpawns = 0
  const capture = createSeeNowCapture({
    platform: 'linux',
    ffmpegAvailable: false,
    portalTokenPath: '/module-data/see-now/portal-token.json',
    portalPythonPath: '/usr/bin/python3',
    spawnFramesFn: () => { ffmpegSpawns += 1; throw new Error('FFmpeg should not be used for Linux screen capture') },
    spawnPortalFramesFn: (options) => {
      portalOptions = options
      return {
        done: new Promise((resolve) => { resolveDone = resolve }),
        stop: () => resolveDone({ frames: 1, code: null }),
      }
    },
    createPipelineFn: (options) => ({
      ...options,
      pending: 0,
      hasFrame: false,
      push(frame) { pushed = frame },
      take: () => null,
      flushNow: () => null,
    }),
  })

  assert.equal(capture.state().supported, true)
  const started = await capture.start()
  assert.equal(started.ok, true)
  assert.equal(portalOptions.tokenPath, '/module-data/see-now/portal-token.json')
  assert.equal(portalOptions.pythonPath, '/usr/bin/python3')
  assert.equal(portalOptions.engine, 'portal')
  assert.equal(ffmpegSpawns, 0)

  portalOptions.onReady({ ready: true, stream_width: 2560, stream_height: 1440 })
  portalOptions.onFrame({ i: 0, t: 0, buf: Buffer.alloc(798 * 450 * 3) })
  assert.deepEqual(capture.state().streamSize, { width: 2560, height: 1440 })
  assert.equal(capture.state().frames, 1)
  assert.equal(pushed.buf.length, 798 * 450 * 3)

  await capture.stop()
  assert.equal(capture.state().running, false)
})
