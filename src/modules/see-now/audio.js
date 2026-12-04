import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const RATE = 16000
const WINDOW_SAMPLES = 1600
const WINDOW_BYTES = WINDOW_SAMPLES * 2
const HEADER_BYTES = 12
const PRE_ROLL_WINDOWS = 3
const SILENCE_WINDOWS = 5
const MAX_SEGMENT_WINDOWS = 80
const RMS_THRESHOLD = 420
const WORKER = join(dirname(fileURLToPath(import.meta.url)), 'audio_loopback.py')

export function createSeeNowAudio({
  platform = process.platform,
  pythonBin = 'python',
  ffmpegPath = 'ffmpeg',
  device = '',
  spawnFn = spawn,
  transcribe,
  onError = () => {},
} = {}) {
  let child = null
  let python = String(pythonBin || 'python')
  let ffmpeg = String(ffmpegPath || 'ffmpeg')
  let startedAt = 0
  let lastError = ''
  let pending = Buffer.alloc(0)
  let pendingAt = 0
  let packetBuffer = Buffer.alloc(0)
  let preRoll = []
  let speech = null
  let silence = 0
  let busy = false
  let jobs = []
  let starting = null
  let linuxStarting = null
  let stopping = null
  let generation = 0
  let linuxStartupToken = 0
  const lines = []

  const state = () => ({
    supported: ['win32', 'linux'].includes(platform),
    running: Boolean(child),
    startedAt: startedAt || null,
    device: String(device || ''),
    lastError: lastError || null,
    transcribing: busy,
    queued: jobs.length,
    lines: lines.length,
  })

  function report(error) {
    lastError = String(error?.message || error).slice(0, 500)
    onError(lastError)
  }

  function launchTranscription(pcm, from, to) {
    if (!transcribe || jobs.length >= 2) return
    jobs.push({ pcm, from, to, generation })
    void drain()
  }

  async function drain() {
    if (busy || !jobs.length) return
    busy = true
    const job = jobs.shift()
    try {
      const wav = pcmWav(job.pcm)
      const text = String(await transcribe(wav) || '').trim().slice(0, 2000)
      if (text && job.generation === generation) {
        lines.push({
          from: job.from,
          to: job.to,
          text,
        })
        const cutoff = Date.now() - 180_000
        while (lines.length && lines[0].to < cutoff) lines.shift()
      }
    } catch (error) {
      report(error)
    } finally {
      busy = false
      void drain()
    }
  }

  function finalizeSpeech() {
    if (!speech) return
    const chunks = speech.chunks
    const from = speech.from
    const to = speech.to
    speech = null
    silence = 0
    if (!chunks.length) return
    const pcm = Buffer.concat(chunks)
    if (pcm.length < RATE * 2 * 0.35) return
    launchTranscription(pcm, from, to)
  }

  function onWindow(window, at) {
    let energy = 0
    for (let i = 0; i < window.length; i += 2) {
      const value = window.readInt16LE(i)
      energy += value * value
    }
    const rms = Math.sqrt(energy / WINDOW_SAMPLES)
    if (!speech) {
      preRoll.push({ window, at })
      if (preRoll.length > PRE_ROLL_WINDOWS) preRoll.shift()
      if (rms < RMS_THRESHOLD) return
      speech = {
        from: preRoll[0]?.at ?? at,
        to: at + 100,
        chunks: preRoll.map((entry) => entry.window),
      }
      preRoll = []
      silence = 0
      return
    }
    speech.chunks.push(window)
    speech.to = at + 100
    silence = rms < RMS_THRESHOLD ? silence + 1 : 0
    if (silence >= SILENCE_WINDOWS || speech.chunks.length >= MAX_SEGMENT_WINDOWS) finalizeSpeech()
  }

  function appendPcm(pcm, at) {
    if (pending.length) {
      const expectedAt = pendingAt + pending.length / 2 / RATE * 1000
      const gapMs = at - expectedAt
      if (gapMs >= 500) {
        pending = Buffer.alloc(0)
        finalizeSpeech()
        preRoll = []
      } else if (gapMs >= 100) {
        pending = Buffer.concat([pending, Buffer.alloc(Math.max(0, Math.round(gapMs * RATE / 1000) * 2))])
      }
    }
    if (!pending.length) pendingAt = at
    pending = pending.length ? Buffer.concat([pending, pcm]) : Buffer.from(pcm)
    while (pending.length >= WINDOW_BYTES) {
      const window = pending.subarray(0, WINDOW_BYTES)
      pending = pending.subarray(WINDOW_BYTES)
      onWindow(window, pendingAt)
      pendingAt += 100
    }
  }

  function start() {
    if (platform === 'linux') {
      if (stopping) return Promise.resolve({ ok: false, message: '声音采集正在停止，请稍后再启动。' })
      if (child) return Promise.resolve({ ok: true, already: true, state: state() })
      if (linuxStarting) return linuxStarting
      linuxStarting = startLinux().finally(() => { linuxStarting = null })
      return linuxStarting
    }
    if (platform !== 'win32') return Promise.resolve({ ok: false, message: '声音字幕目前只支持 Windows WASAPI 和 Linux PipeWire/PulseAudio。' })
    if (!transcribe) return Promise.resolve({ ok: false, message: 'DSH 尚未提供 speechToText 转写服务；请在 DSH 语音输入设置中配置识别模型。' })
    if (stopping) return Promise.resolve({ ok: false, message: '声音采集正在停止，请稍后再启动。' })
    if (child) return Promise.resolve({ ok: true, already: true, state: state() })
    if (starting) return starting
    const startGeneration = generation
    pending = Buffer.alloc(0)
    pendingAt = 0
    packetBuffer = Buffer.alloc(0)
    preRoll = []
    speech = null
    silence = 0
    jobs = []
    lines.length = 0
    lastError = ''
    let process
    try {
      process = spawnFn(python, [WORKER, ...(device.trim() ? ['--device', device.trim()] : [])], {
        windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      report(error)
      return Promise.resolve({ ok: false, message: lastError })
    }
    child = process
    startedAt = Date.now()
    process.stdout?.on('data', (data) => {
      packetBuffer = packetBuffer.length ? Buffer.concat([packetBuffer, data]) : Buffer.from(data)
      while (packetBuffer.length >= HEADER_BYTES) {
        const at = Number(packetBuffer.readBigUInt64LE(0))
        const length = packetBuffer.readUInt32LE(8)
        if (length <= 0 || length > RATE * 2 || length % 2) {
          report(new Error('WASAPI worker 发来无效 PCM 数据长度'))
          packetBuffer = Buffer.alloc(0)
          process.kill()
          return
        }
        if (packetBuffer.length < HEADER_BYTES + length) return
        const pcm = packetBuffer.subarray(HEADER_BYTES, HEADER_BYTES + length)
        packetBuffer = packetBuffer.subarray(HEADER_BYTES + length)
        appendPcm(pcm, at)
      }
    })
    process.stderr?.on('data', (data) => {
      const message = String(data || '').trim()
      if (message) {
        lastError = message.slice(-500)
        const event = message.split(/\r?\n/).map((line) => {
          try { return JSON.parse(line) } catch { return null }
        }).find((item) => item?.event === 'device')
        if (event?.name) device = String(event.name)
      }
    })
    process.on('error', (error) => {
      report(error)
      if (child === process) child = null
    })
    process.on('exit', (code) => {
      if (child !== process) return
      child = null
      if (code && code !== 255) report(new Error(`WASAPI 声音采集退出（${code}）：${lastError || '检查回环设备和 Python 依赖'}`))
      if (speech) finalizeSpeech()
      startedAt = 0
    })
    starting = new Promise((resolve) => {
      let settled = false
      let stderrBuffer = ''
      let timer
      const finish = (result) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (!result.ok && child === process) {
          child = null
          startedAt = 0
          try { process.kill() } catch {}
        }
        resolve(result)
      }
      timer = setTimeout(() => finish({ ok: false, message: '等待 WASAPI 回环设备启动超时。' }), 5000)
      timer.unref?.()
      process.stderr?.on('data', (data) => {
        stderrBuffer += String(data || '')
        const rows = stderrBuffer.split(/\r?\n/)
        stderrBuffer = rows.pop() || ''
        for (const row of rows) {
          try {
            const event = JSON.parse(row)
            if (event?.event === 'device') {
              if (event.name) device = String(event.name)
              finish(startGeneration === generation
                ? { ok: true, state: state() }
                : { ok: false, message: '声音采集启动已取消。' })
            } else if (event?.event === 'error') finish({ ok: false, message: String(event.message || '声音采集启动失败') })
          } catch {
            if (row.trim()) lastError = row.trim().slice(-500)
          }
        }
      })
      process.once('error', (error) => finish({ ok: false, message: String(error?.message || error) }))
      process.once('exit', (code) => {
        if (!settled) finish({ ok: false, message: startGeneration !== generation
          ? '声音采集启动已取消。'
          : lastError || (code ? `声音采集进程退出（${code}）` : '声音采集进程在设备就绪前退出。') })
      })
    }).finally(() => { starting = null })
    return starting
  }

  function stop() {
    if (stopping) return stopping
    generation += 1
    linuxStartupToken += 1
    jobs = []
    const current = child
    child = null
    startedAt = 0
    pending = Buffer.alloc(0)
    pendingAt = 0
    packetBuffer = Buffer.alloc(0)
    preRoll = []
    speech = null
    const cleanup = Promise.all([
      current ? stopChild(current) : Promise.resolve(),
      Promise.resolve(starting).catch(() => {}),
      Promise.resolve(linuxStarting).catch(() => {}),
    ]).then(() => ({ ok: true, stopped: Boolean(current) }))
    const pendingStop = cleanup.finally(() => { if (stopping === pendingStop) stopping = null })
    stopping = pendingStop
    return pendingStop
  }

  function stopChild(current) {
    return new Promise((resolve) => {
      let settled = false
      let timer
      const finish = () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        current.removeListener?.('exit', finish)
        current.removeListener?.('close', finish)
        resolve()
      }
      current.once?.('exit', finish)
      current.once?.('close', finish)
      try { current.kill() } catch (error) { report(error); finish(); return }
      timer = setTimeout(finish, 2000)
      timer.unref?.()
    })
  }

  function between(from, to) {
    const lo = Number(from) || 0
    const hi = Number(to) || Date.now()
    return lines.filter((line) => line.to >= lo && line.from <= hi).map((line) => ({ ...line }))
  }

  function recent(limit = 8) {
    const count = Math.max(0, Math.min(50, Math.trunc(Number(limit) || 0)))
    return lines.slice(-count).map((line) => ({ ...line }))
  }

  function configure({ pythonBin, ffmpegPath: nextFfmpegPath, device: nextDevice } = {}) {
    if (typeof pythonBin === 'string' && pythonBin.trim()) python = pythonBin.trim().slice(0, 500)
    if (typeof nextFfmpegPath === 'string') ffmpeg = nextFfmpegPath.trim().slice(0, 2000)
    if (typeof nextDevice === 'string') device = nextDevice.trim().slice(0, 300)
    return state()
  }

  function listDevices() {
    if (platform === 'linux') return listPulseDevices()
    if (platform !== 'win32') return Promise.resolve({ ok: false, message: '声音回环设备枚举仅支持 Windows 和 Linux。' })
    return new Promise((resolve) => {
      let child
      let stdout = ''
      let stderr = ''
      try { child = spawnFn(python, [WORKER, '--list-devices'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }) }
      catch (error) { resolve({ ok: false, message: String(error?.message || error) }); return }
      const timer = setTimeout(() => { try { child.kill() } catch {}; resolve({ ok: false, message: '枚举回环设备超时。' }) }, 8000)
      child.stdout?.on('data', (data) => { stdout = (stdout + String(data)).slice(-16_000) })
      child.stderr?.on('data', (data) => { stderr = (stderr + String(data)).slice(-2000) })
      child.once('error', (error) => { clearTimeout(timer); resolve({ ok: false, message: String(error?.message || error) }) })
      child.once('close', (code) => {
        clearTimeout(timer)
        if (code !== 0) { resolve({ ok: false, message: stderr.trim() || `回环设备枚举退出（${code}）` }); return }
        try {
          const devices = JSON.parse(stdout)
          resolve({ ok: true, devices })
        } catch { resolve({ ok: false, message: '回环设备列表解析失败。' }) }
      })
    })
  }

  return { start, stop, state, between, recent, configure, listDevices }

  async function startLinux() {
    if (!transcribe) return { ok: false, message: 'DSH 尚未提供 speechToText 转写服务；请在 DSH 语音输入设置中配置识别模型。' }
    if (stopping) return { ok: false, message: '声音采集正在停止，请稍后再启动。' }
    if (child) return { ok: true, already: true, state: state() }
    if (starting) return starting
    const startGeneration = generation
    const startupToken = ++linuxStartupToken
    let source = device.trim()
    if (!source) {
      const sink = await runTextCommand('pactl', ['get-default-sink'], spawnFn)
      if (!sink.ok || !sink.text.trim()) return { ok: false, message: sink.message || '无法读取 PipeWire/PulseAudio 默认输出设备；请安装 pactl 并检查音频服务。' }
      source = `${sink.text.trim()}.monitor`
    }
    if (startupToken !== linuxStartupToken || startGeneration !== generation) {
      return { ok: false, message: '声音采集启动已取消。' }
    }
    if (source === 'default') source = 'default'
    pending = Buffer.alloc(0)
    pendingAt = 0
    packetBuffer = Buffer.alloc(0)
    preRoll = []
    speech = null
    silence = 0
    jobs = []
    lines.length = 0
    lastError = ''
    let process
    try {
      process = spawnFn(ffmpeg, [
        '-hide_banner', '-loglevel', 'error', '-nostdin',
        '-f', 'pulse', '-i', source,
        '-vn', '-ac', '1', '-ar', String(RATE), '-f', 's16le', '-acodec', 'pcm_s16le', 'pipe:1',
      ], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      report(error)
      return { ok: false, message: lastError }
    }
    child = process
    device = source
    startedAt = Date.now()
    process.stdout?.on('data', (data) => appendPcm(Buffer.from(data), Date.now()))
    process.stderr?.on('data', (data) => { const text = String(data || '').trim(); if (text) lastError = text.slice(-500) })
    process.on('error', (error) => {
      report(error)
      if (child === process) child = null
    })
    process.on('exit', (code) => {
      if (child !== process) return
      child = null
      if (code && code !== 255) report(new Error(`PulseAudio 回环采集退出（${code}）：${lastError || '检查 FFmpeg 的 pulse 输入和回环设备'}`))
      if (speech) finalizeSpeech()
      startedAt = 0
    })
    starting = new Promise((resolve) => {
      let settled = false
      const finish = (result) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (!result.ok && child === process) { child = null; startedAt = 0; try { process.kill() } catch {} }
        resolve(result)
      }
      const timer = setTimeout(() => finish({ ok: false, message: `等待 PulseAudio 回环启动超时。${lastError ? ` ${lastError}` : ''}` }), 5000)
      timer.unref?.()
      process.once('spawn', () => finish(startupToken === linuxStartupToken && startGeneration === generation
        ? { ok: true, state: state() }
        : { ok: false, message: '声音采集启动已取消。' }))
      process.once('error', (error) => finish({ ok: false, message: String(error?.message || error) }))
      process.once('exit', (code) => { if (!settled) finish({ ok: false, message: lastError || `FFmpeg 启动前退出（${code}）` }) })
    }).finally(() => { starting = null })
    return starting
  }

  function listPulseDevices() {
    return runTextCommand('pactl', ['list', 'short', 'sources'], spawnFn).then((result) => {
      if (!result.ok) return { ok: false, devices: [], message: `${result.message} 请安装 pulseaudio-utils（pactl），并检查 PipeWire/PulseAudio。` }
      const devices = result.text.split(/\r?\n/).map((line) => {
        const columns = line.trim().split(/\s+/)
        const name = columns[1]
        return name && /\.monitor$/.test(name) ? { name, default: false } : null
      }).filter(Boolean)
      if (device && !devices.some((item) => item.name === device)) device = ''
      return { ok: true, devices }
    })
  }
}

function runTextCommand(binary, args, spawnFn) {
  return new Promise((resolve) => {
    let child
    let stdout = ''
    let stderr = ''
    let settled = false
    const finish = (result) => { if (!settled) { settled = true; clearTimeout(timer); resolve(result) } }
    try { child = spawnFn(binary, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }) }
    catch (error) { resolve({ ok: false, message: String(error?.message || error), text: '' }); return }
    const timer = setTimeout(() => { try { child.kill() } catch {}; finish({ ok: false, message: `${binary} 执行超时。`, text: '' }) }, 5000)
    timer.unref?.()
    child.stdout?.on('data', (data) => { stdout = (stdout + String(data)).slice(-16_000) })
    child.stderr?.on('data', (data) => { stderr = (stderr + String(data)).slice(-2000) })
    child.once('error', (error) => finish({ ok: false, message: String(error?.message || error), text: '' }))
    child.once('close', (code) => finish(code === 0
      ? { ok: true, text: stdout }
      : { ok: false, message: stderr.trim() || `${binary} 退出（${code}）`, text: stdout }))
  })
}

function pcmWav(pcm) {
  const wav = Buffer.alloc(44 + pcm.length)
  wav.write('RIFF', 0, 'ascii')
  wav.writeUInt32LE(36 + pcm.length, 4)
  wav.write('WAVE', 8, 'ascii')
  wav.write('fmt ', 12, 'ascii')
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(RATE, 24)
  wav.writeUInt32LE(RATE * 2, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36, 'ascii')
  wav.writeUInt32LE(pcm.length, 40)
  pcm.copy(wav, 44)
  return wav
}

export const __test = { pcmWav, WINDOW_BYTES }
