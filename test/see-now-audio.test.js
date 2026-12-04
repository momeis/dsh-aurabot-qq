import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { createSeeNowAudio } from '../src/modules/see-now/audio.js'

function fakeChild() {
  const child = new EventEmitter()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.killed = false
  child.kill = () => { child.killed = true; return true }
  return child
}

function packet(at, pcm) {
  const header = Buffer.alloc(12)
  header.writeBigUInt64LE(BigInt(at), 0)
  header.writeUInt32LE(pcm.length, 8)
  return Buffer.concat([header, pcm])
}

function pcmWindow(value) {
  const pcm = Buffer.alloc(3200)
  if (value) {
    for (let offset = 0; offset < pcm.length; offset += 2) pcm.writeInt16LE(value, offset)
  }
  return pcm
}

test('WASAPI captions transcribe voiced segments and retain their timestamp window', async () => {
  const child = fakeChild()
  const jobs = []
  const audio = createSeeNowAudio({
    platform: 'win32',
    spawnFn: () => child,
    transcribe: async (wav) => {
      jobs.push(wav)
      return '正在讲话'
    },
  })

  const starting = audio.start()
  child.stderr.write('{"event":"device","name":"Speakers"}\n')
  assert.equal((await starting).ok, true)

  const at = Date.now()
  for (let i = 0; i < 6; i += 1) child.stdout.write(packet(at + i * 100, pcmWindow(12000)))
  for (let i = 6; i < 12; i += 1) child.stdout.write(packet(at + i * 100, pcmWindow(0)))
  await new Promise((resolve) => setImmediate(resolve))

  const lines = audio.between(at, at + 2000)
  assert.equal(lines.length, 1)
  assert.equal(lines[0].text, '正在讲话')
  assert.ok(lines[0].from <= at)
  assert.ok(lines[0].to >= at + 1000)
  assert.equal(jobs.length, 1)
  assert.equal(jobs[0].toString('ascii', 0, 4), 'RIFF')
  await audio.stop()
})

test('stop waits for the worker exit and cancels a pending startup', async () => {
  const child = fakeChild()
  const audio = createSeeNowAudio({ platform: 'win32', spawnFn: () => child, transcribe: async () => '' })
  let started
  const starting = audio.start().then((result) => { started = result })
  const stopping = audio.stop()
  await Promise.resolve()
  assert.equal(child.killed, true)
  assert.equal(started, undefined)
  child.emit('exit', null)
  await Promise.all([starting, stopping])
  assert.equal(started.ok, false)
  assert.match(started.message, /启动前退出|取消/)
  assert.equal(audio.state().running, false)
})

test('audio captions report missing Linux loopback tools and missing ASR clearly', async () => {
  const linux = createSeeNowAudio({
    platform: 'linux',
    transcribe: async () => '',
    spawnFn: () => { throw new Error('spawn pactl ENOENT') },
  })
  assert.match((await linux.start()).message, /pactl ENOENT/)
  const noAsr = createSeeNowAudio({ platform: 'win32' })
  assert.match((await noAsr.start()).message, /speechToText/)
})

test('a transcription finishing after stop is discarded', async () => {
  const child = fakeChild()
  let finishTranscription
  const audio = createSeeNowAudio({
    platform: 'win32',
    spawnFn: () => child,
    transcribe: () => new Promise((resolve) => { finishTranscription = resolve }),
  })

  const starting = audio.start()
  child.stderr.write('{"event":"device","name":"Speakers"}\n')
  await starting
  const at = Date.now()
  for (let i = 0; i < 6; i += 1) child.stdout.write(packet(at + i * 100, pcmWindow(12000)))
  for (let i = 6; i < 12; i += 1) child.stdout.write(packet(at + i * 100, pcmWindow(0)))
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(typeof finishTranscription, 'function')

  const stopping = audio.stop()
  child.emit('exit', null)
  await stopping
  finishTranscription('迟到字幕')
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(audio.recent(), [])
})
