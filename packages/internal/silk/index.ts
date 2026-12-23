import { Worker } from 'node:worker_threads'
import { randomUUID, createHash } from 'node:crypto'
import { mkdir, readFile, stat, rename, rm, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { getDuration, getWavFileInfo, isSilk, isWav } from 'silk-wasm'
import { fileLimitBytes } from '../../../src/core/message/media/limits.ts'
import type { PluginContext } from '../../../src/types/plugin/ctx.ts'
import type { SilkAudioResult, SilkCodec } from './types.ts'

const codecs = new WeakMap<PluginContext, SilkCodec>()

export function runCodec(
  operation: 'encode' | 'decode',
  audio: ArrayBufferView | ArrayBuffer,
  rate: number,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  return new Promise<SilkAudioResult>((resolve, reject) => {
    const bytes = ArrayBuffer.isView(audio)
      ? new Uint8Array(audio.buffer, audio.byteOffset, audio.byteLength)
      : new Uint8Array(audio)
    const worker = new Worker(new URL('./codec.mjs', import.meta.url), {
      workerData: { operation, audio: bytes, rate },
      execArgv: [],
    })
    const abort = () => {
      reject(signal.reason)
      void worker.terminate()
    }
    signal.addEventListener('abort', abort, { once: true })
    worker.once('message', resolve)
    worker.once('error', reject)
    worker.once('exit', () => {
      signal.removeEventListener('abort', abort)
      reject(Error('SILK 编解码已中断'))
    })
  })
}

function nativeWav(audio: Buffer) {
  if (!isWav(audio)) return false
  const { fmt } = getWavFileInfo(audio)
  return (
    fmt.formatCode === 1 &&
    fmt.numberOfChannels === 1 &&
    fmt.bitsPerSample === 16 &&
    [8000, 12000, 16000, 24000, 32000, 44100, 48000].includes(fmt.sampleRate)
  )
}

export function silkCodec(ctx: PluginContext): SilkCodec {
  const existing = codecs.get(ctx)
  if (existing) return existing

  async function convert(file: string) {
    if (!isAbsolute(file)) throw Error('Silk 需要本地文件的绝对路径')
    const info = await stat(file)
    if (!info.isFile() || !info.size || info.size > fileLimitBytes(ctx.root.config))
      throw Error('音频为空、过大或不是普通文件')
    const audio = await ctx.scope.run((signal) => readFile(file, { signal }))
    if (audio[0] === 2 && audio.toString('ascii', 1, 10) === '#!SILK_V3') {
      let offset = 10
      while (offset + 2 <= audio.length) {
        const size = audio.readUInt16LE(offset)
        if (!size) throw Error('SILK 帧长度无效')
        offset += 2 + size
      }
      if (offset === 10 || offset !== audio.length) throw Error('SILK 帧不完整')
      return file
    }
    const dir = ctx.tempDir('silk-encoded')
    await mkdir(dir, { recursive: true })
    const output = join(dir, createHash('sha256').update(audio).digest('hex') + '.silk')
    try {
      if ((await stat(output)).size > 10) return output
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
    }
    let pcm: Uint8Array = audio
    let rate = 0
    if (!nativeWav(audio)) {
      if (!ctx.ffmpeg) throw Error('转换此音频需要启用 FFmpeg 服务')
      pcm = (
        await ctx.ffmpeg.run([
          '-nostdin',
          '-v',
          'error',
          '-protocol_whitelist',
          'file',
          '-format_whitelist',
          'wav,mp3,mov,ogg,flac,matroska,webm,aac,amr',
          '-i',
          file,
          '-map',
          '0:a:0',
          '-ac',
          '1',
          '-ar',
          '24000',
          '-f',
          's16le',
          'pipe:1',
        ])
      ).stdout
      rate = 24000
    }
    const { data: encoded, duration } = await ctx.scope.run((signal) =>
      runCodec('encode', pcm, rate, signal),
    )
    if (!duration || encoded.length <= 10) throw Error('音频没有可编码的语音帧')
    const tmp = output + '.' + randomUUID()
    try {
      await ctx.scope.run((signal) => writeFile(tmp, encoded, { flag: 'wx', signal }))
      await rename(tmp, output)
    } finally {
      await rm(tmp, { force: true })
    }
    return output
  }
  let queue = Promise.resolve()
  function enqueue<T>(work: () => Promise<T>) {
    const next = queue.then(work)
    queue = next.then(
      () => {},
      () => {},
    )
    return next
  }
  const silk: SilkCodec = {
    encode: (input, rate) =>
      enqueue(() => ctx.scope.run((signal) => runCodec('encode', input, rate, signal))),
    decode: (input, rate) =>
      enqueue(() => ctx.scope.run((signal) => runCodec('decode', input, rate, signal))),
    getDuration,
    getWavFileInfo,
    isSilk,
    isWav,
    transfer: (file) => enqueue(() => convert(file)),
  }
  codecs.set(ctx, silk)
  return silk
}
