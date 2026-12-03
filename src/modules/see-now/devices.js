import { spawn } from 'node:child_process'

const MAX_OUTPUT = 128 * 1024

export function parseCameraDevices(output, platform) {
  const text = String(output || '')
  const devices = []
  const seen = new Set()
  const add = (name, value = name) => {
    const cleanName = String(name || '').trim()
    const cleanValue = String(value || '').trim()
    const key = cleanValue.toLocaleLowerCase()
    if (!cleanName || !cleanValue || seen.has(key)) return
    seen.add(key)
    devices.push({ name: cleanName, value: cleanValue })
  }

  if (platform === 'win32') {
    let section = ''
    for (const line of text.split(/\r?\n/)) {
      if (/DirectShow video devices/i.test(line)) { section = 'video'; continue }
      if (/DirectShow audio devices/i.test(line)) { section = 'audio'; continue }
      if (section !== 'video') continue
      if (/Alternative name/i.test(line)) continue
      const named = line.match(/\"([^\"]+)\"(?:\s*\(video\))?\s*$/i)
      if (named) add(named[1])
    }
  } else if (platform === 'darwin') {
    let inVideo = false
    for (const line of text.split(/\r?\n/)) {
      if (/AVFoundation video devices/i.test(line)) { inVideo = true; continue }
      if (/AVFoundation audio devices/i.test(line)) { inVideo = false; continue }
      if (!inVideo) continue
      const indexed = line.match(/\[(\d+)\]\s+(.+?)\s*$/)
      if (indexed && !/^Capture screen\b/i.test(indexed[2])) add(indexed[2], indexed[1])
    }
  }
  return devices
}

export function listCameraDevices({ platform = process.platform, ffmpegPath = 'ffmpeg', spawnFn = spawn, timeoutMs = 5000 } = {}) {
  if (!['win32', 'darwin'].includes(platform)) {
    return Promise.resolve({ ok: false, platform, devices: [], message: '摄像头设备发现目前只支持 Windows 和 macOS。' })
  }
  const args = platform === 'win32'
    ? ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy']
    : ['-hide_banner', '-f', 'avfoundation', '-list_devices', 'true', '-i', '']
  return new Promise((resolve) => {
    let child
    let output = ''
    let settled = false
    let timer
    const finish = (error = '', { kill = true } = {}) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (kill) try { child?.kill() } catch {}
      const devices = parseCameraDevices(output, platform)
      resolve({
        ok: devices.length > 0,
        platform,
        devices,
        message: devices.length ? '' : error || 'FFmpeg 没有列出可用摄像头，请检查设备连接和 FFmpeg 编码构建。',
      })
    }
    try {
      child = spawnFn(ffmpegPath, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
    } catch (error) {
      finish(String(error?.message || error))
      return
    }
    timer = setTimeout(() => finish('查询摄像头设备超时。'), timeoutMs)
    timer.unref?.()
    child.stderr?.on('data', (chunk) => { output = (output + String(chunk || '')).slice(-MAX_OUTPUT) })
    child.on('error', (error) => finish(String(error?.message || error)))
    child.on('close', () => finish('', { kill: false }))
  })
}

export const __test = { parseCameraDevices }
