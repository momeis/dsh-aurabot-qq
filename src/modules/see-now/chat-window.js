import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const NESTED_WINDOW = fileURLToPath(new URL('./floating/window.py', import.meta.url))
const FLAT_WINDOW = join(dirname(fileURLToPath(import.meta.url)), 'window.py')
const WINDOW = existsSync(FLAT_WINDOW) ? FLAT_WINDOW : NESTED_WINDOW

export function createSeeNowChatWindow({
  pythonPath = process.platform === 'win32' ? 'python' : 'python3',
  dataDir = '',
  glass = 'frost',
  spawnFn = spawn,
  onMessage = async () => {},
  onMicrophoneAudio = async () => {},
  onAction = async () => {},
  onError = () => {},
  onClose = () => {},
} = {}) {
  let child = null
  let python = String(pythonPath || '')
  let stdout = ''
  let stderr = ''
  let closing = false
  let killTimer = null
  let windowDataDir = String(dataDir || '')
  let windowGlass = ['auto', 'live', 'frost', 'solid'].includes(glass) ? glass : 'frost'

  const state = () => ({ open: Boolean(child), error: stderr.trim().slice(-500) || null })

  function send(event) {
    if (closing || !child?.stdin || child.stdin.destroyed) return false
    try { return child.stdin.write(`${JSON.stringify(event)}\n`) } catch { return false }
  }

  function open() {
    if (child) return { ok: true, already: true, state: state() }
    closing = false
    stdout = ''
    stderr = ''
    let childProcess
    try {
      childProcess = spawnFn(python, [WINDOW], {
        env: {
          ...globalThis.process.env,
          DSH_SEE_WINDOW_STDIO: '1',
          DSH_WINDOW_BRAND: '看屏幕',
          DSH_SEE_WINDOW_DATA_DIR: windowDataDir,
          DSH_SEE_WINDOW_GLASS: windowGlass,
          DSH_WINDOW_PAUSE: '1',
        },
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    } catch (error) {
      onError(String(error?.message || error))
      return { ok: false, message: String(error?.message || error) }
    }
    child = childProcess
    let notified = false
    const notifyClosed = () => {
      if (notified) return
      notified = true
      onClose()
    }
    childProcess.stdout?.on('data', (data) => {
      if (child !== childProcess || closing) return
      stdout += String(data || '')
      const rows = stdout.split(/\r?\n/)
      stdout = rows.pop() || ''
      for (const row of rows) {
        if (!row.trim()) continue
        let event
        try { event = JSON.parse(row) } catch { continue }
        if ((event?.type === 'message' || event?.type === 'say') && typeof event.text === 'string') {
          Promise.resolve(onMessage(event.text.slice(0, 4000))).catch((error) => {
            send({ type: 'meta', text: String(error?.message || error).slice(0, 500) })
            send({ type: 'control', action: 'busy', value: false })
          })
        } else if (event?.type === 'microphone_audio' && typeof event.audio === 'string') {
          Promise.resolve(onMicrophoneAudio(event)).catch((error) => {
            send({ type: 'meta', text: String(error?.message || error).slice(0, 500) })
            send({ type: 'control', action: 'busy', value: false })
          })
        } else if (event?.type === 'error' && typeof event.message === 'string') {
          stderr = event.message.slice(-2000)
          onError(event.message.slice(0, 500))
        } else if (event?.type === 'pause' || event?.type === 'resume' || event?.type === 'rename' || event?.type === 'danmaku'
          || event?.type === 'microphone_request' || event?.type === 'microphone_status') {
          Promise.resolve(onAction(event)).catch((error) => {
            send({ type: 'meta', text: String(error?.message || error).slice(0, 500) })
          })
        } else if (event?.type === 'close') {
          close()
        }
      }
    })
    childProcess.stderr?.on('data', (data) => { stderr = (stderr + String(data || '')).slice(-2000) })
    childProcess.once('error', (error) => {
      if (killTimer) { clearTimeout(killTimer); killTimer = null }
      stderr = String(error?.message || error)
      if (child === childProcess) child = null
      onError(stderr)
      notifyClosed()
    })
    childProcess.once('close', (code) => {
      if (killTimer) { clearTimeout(killTimer); killTimer = null }
      if (child !== childProcess) return
      child = null
      if (code && !closing) {
        stderr = stderr.trim() || `桌面聊天窗退出（${code}）。`
        onError(stderr)
      }
      notifyClosed()
    })
    return { ok: true, state: state() }
  }

  function message(role, text, at = Date.now()) {
    return send({ type: 'message', role, text: String(text || '').slice(0, 8000), at })
  }
  function reply(text, at) { return message('assistant', text, at) }
  function ownerMessage(text, at) { return message('user', text, at) }
  function setBusy(value) { return send({ type: 'control', action: 'busy', value: Boolean(value) }) }
  function microphone(enabled, { pythonPath: nextPython, device = '' } = {}) {
    return send({ type: 'control', action: 'microphone', value: Boolean(enabled),
      python: String(nextPython || ''), device: String(device || '') })
  }
  function status(text) { return send({ type: 'meta', text: String(text || '').slice(0, 500), at: Date.now() }) }
  function configure({ pythonPath: nextPython, dataDir: nextDataDir, glass: nextGlass } = {}) {
    if (typeof nextPython === 'string' && nextPython.trim()) python = nextPython.trim().slice(0, 500)
    if (typeof nextDataDir === 'string') windowDataDir = nextDataDir.slice(0, 2000)
    if (['auto', 'live', 'frost', 'solid'].includes(nextGlass)) windowGlass = nextGlass
    return state()
  }

  function close() {
    const current = child
    if (!current) return { ok: true, already: true }
    if (closing) return { ok: true, already: true }
    closing = true
    try { current.stdin?.end(JSON.stringify({ type: 'close' }) + '\n') } catch {}
    killTimer = setTimeout(() => {
      killTimer = null
      try { current.kill() } catch {}
    }, 700)
    killTimer.unref?.()
    return { ok: true }
  }

  return { open, close, reply, ownerMessage, setBusy, microphone, status, state, configure }
}
