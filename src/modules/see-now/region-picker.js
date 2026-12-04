import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const PICKER = fileURLToPath(new URL('./pick_region.py', import.meta.url))
const PICK_TIMEOUT_MS = 180_000

export function pickScreenRegion({
  pythonPath = process.env.DSH_SEE_PICKER_PYTHON || 'python',
  streamSize = null,
  env = process.env,
  spawnFn = spawn,
  timeoutMs = PICK_TIMEOUT_MS,
} = {}) {
  const args = [PICKER]
  if (Number.isInteger(streamSize?.width) && Number.isInteger(streamSize?.height)) {
    args.push('--stream-width', String(streamSize.width), '--stream-height', String(streamSize.height))
  }
  return new Promise((resolve) => {
    let child
    let stdout = ''
    let stderr = ''
    let settled = false
    let timer
    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    try {
      child = spawnFn(pythonPath, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env })
    } catch (error) {
      finish({ ok: false, reason: 'spawn-failed', message: String(error?.message || error) })
      return
    }
    timer = setTimeout(() => {
      try { child.kill() } catch {}
      finish({ ok: false, reason: 'timeout', message: '区域选择等待超时。' })
    }, timeoutMs)
    timer.unref?.()
    child.stdout?.on('data', (data) => { stdout = (stdout + String(data)).slice(-4000) })
    child.stderr?.on('data', (data) => { stderr = (stderr + String(data)).slice(-4000) })
    child.once('error', (error) => finish({ ok: false, reason: 'spawn-failed', message: String(error?.message || error) }))
    child.once('close', (code) => {
      if (code === 2 || (code === 0 && !stdout.trim())) {
        finish({ ok: false, reason: 'cancelled', message: '已取消区域选择。' })
        return
      }
      let region
      try { region = JSON.parse(stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) || '') } catch {}
      if (code !== 0 || !region || ![region.x, region.y, region.w, region.h].every(Number.isInteger)
        || region.x < 0 || region.y < 0 || region.w <= 0 || region.h <= 0) {
        finish({ ok: false, reason: 'picker-failed', message: stderr.trim() || `区域选择器退出（${code}）。` })
        return
      }
      finish({ ok: true, region: { x: region.x, y: region.y, w: region.w, h: region.h } })
    })
  })
}
