import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { listCameraDevices, parseCameraDevices } from '../src/modules/see-now/devices.js'

test('DirectShow parser keeps video devices and ignores Alternative name lines and audio devices', () => {
  const output = [
    '[dshow @ 000001] DirectShow video devices',
    '[dshow @ 000001]  "Integrated Camera" (video)',
    '[dshow @ 000001]     Alternative name "@device_pnp_\\\\?\\usb#vid_1234"',
    '[dshow @ 000001]  "USB Capture"',
    '[dshow @ 000001] DirectShow audio devices',
    '[dshow @ 000001]  "Microphone" (audio)',
  ].join('\n')
  assert.deepEqual(parseCameraDevices(output, 'win32'), [
    { name: 'Integrated Camera', value: 'Integrated Camera' },
    { name: 'USB Capture', value: 'USB Capture' },
  ])
})

test('AVFoundation parser preserves camera indices and ignores screen and audio devices', () => {
  const output = [
    '[AVFoundation indev @ 0x1] AVFoundation video devices:',
    '[AVFoundation indev @ 0x1] [0] FaceTime HD Camera',
    '[AVFoundation indev @ 0x1] [1] Capture screen 0',
    '[AVFoundation indev @ 0x1] AVFoundation audio devices:',
    '[AVFoundation indev @ 0x1] [0] MacBook Microphone',
  ].join('\n')
  assert.deepEqual(parseCameraDevices(output, 'darwin'), [
    { name: 'FaceTime HD Camera', value: '0' },
  ])
})

test('device enumeration waits for the child close so late stderr lines are included', async () => {
  const child = new EventEmitter()
  child.stderr = new PassThrough()
  child.killed = false
  child.kill = () => { child.killed = true }
  const result = listCameraDevices({
    platform: 'win32',
    ffmpegPath: 'ffmpeg.exe',
    timeoutMs: 1000,
    spawnFn: () => child,
  })
  child.stderr.write('[dshow @ 0x1] DirectShow video devices\n')
  await new Promise((resolve) => setImmediate(resolve))
  child.stderr.write('[dshow @ 0x1]  "Late Camera" (video)\n')
  child.emit('close', 1)
  const devices = await result
  assert.deepEqual(devices.devices, [{ name: 'Late Camera', value: 'Late Camera' }])
  assert.equal(devices.ok, true)
  assert.equal(child.killed, false)
})
