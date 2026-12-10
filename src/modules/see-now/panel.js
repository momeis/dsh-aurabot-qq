const { useEffect, useRef, useState } = React

return function SeeNowPanel({ settings, reload, toast }) {
  const [status, setStatus] = useState(null)
  const [busy, setBusy] = useState('')
  const [region, setRegion] = useState(settings.region || '')
  const [device, setDevice] = useState(settings.device || '')
  const [filePath, setFilePath] = useState(settings.filePath || '')
  const [rtmpPort, setRtmpPort] = useState(Number(settings.rtmpPort) || 19350)
  const [seekPosition, setSeekPosition] = useState('0')
  const [audioDevice, setAudioDevice] = useState(settings.audioDevice || '')
  const [audioPython, setAudioPython] = useState(settings.audioPython || '')
  const [chatPython, setChatPython] = useState(settings.chatPython || '')
  const [micPython, setMicPython] = useState(settings.micPython || '')
  const [micDevice, setMicDevice] = useState(settings.micDevice || '')
  const [visionModels, setVisionModels] = useState([])
  const [visionModelsError, setVisionModelsError] = useState('')
  const [audioDevices, setAudioDevices] = useState([])
  const [audioDeviceMessage, setAudioDeviceMessage] = useState('')
  const [discoveringAudio, setDiscoveringAudio] = useState(false)
  const [devices, setDevices] = useState([])
  const [deviceMessage, setDeviceMessage] = useState('')
  const [discovering, setDiscovering] = useState(false)
  const [version, setVersion] = useState(Date.now())
  const [previewVisible, setPreviewVisible] = useState(false)
  const [previewFailed, setPreviewFailed] = useState(false)
  const [error, setError] = useState('')
  const observedAt = useRef(0)
  const frameAt = useRef(0)
  const pipWindow = useRef(null)
  const pipTimer = useRef(null)

  const refresh = async () => {
    try {
      const next = await call('/see-now/status')
      if (next.lastObserveAt && next.lastObserveAt !== observedAt.current) {
        observedAt.current = next.lastObserveAt
        setVersion(Date.now())
        setPreviewVisible(true)
        setPreviewFailed(false)
      }
      if (next.frameAt && next.frameAt !== frameAt.current) {
        frameAt.current = next.frameAt
        setVersion(next.frameAt)
        setPreviewVisible(true)
        setPreviewFailed(false)
      }
      if (!next.running && !next.starting) {
        setPreviewVisible(false)
        if (pipTimer.current) clearInterval(pipTimer.current)
        pipTimer.current = null
        if (pipWindow.current && !pipWindow.current.closed) pipWindow.current.close()
        pipWindow.current = null
      }
      setStatus(next)
      setError('')
    } catch (e) {
      setError(String(e?.message || e))
    }
  }

  useEffect(() => {
    refresh()
    const timer = setInterval(refresh, 2000)
    return () => clearInterval(timer)
  }, [])

  const discoverDevices = async () => {
    setDiscovering(true)
    try {
      const result = await call('/see-now/devices')
      setDevices(Array.isArray(result?.devices) ? result.devices : [])
      setDeviceMessage(result?.message || '')
    } catch (e) {
      setDeviceMessage(String(e?.message || e))
    } finally {
      setDiscovering(false)
    }
  }

  const discoverAudioDevices = async () => {
    setDiscoveringAudio(true)
    try {
      const result = await call('/see-now/audio-devices')
      setAudioDevices(Array.isArray(result?.devices) ? result.devices : [])
      setAudioDeviceMessage(result?.message || '')
    } catch (e) {
      setAudioDeviceMessage(String(e?.message || e))
    } finally {
      setDiscoveringAudio(false)
    }
  }

  useEffect(() => {
    if (settings.source === 'camera' || settings.source === 'obs') discoverDevices()
  }, [settings.source])

  useEffect(() => { setDevice(settings.device || '') }, [settings.device])
  useEffect(() => { setRegion(settings.region || '') }, [settings.region])
  useEffect(() => { setFilePath(settings.filePath || '') }, [settings.filePath])
  useEffect(() => { setRtmpPort(Number(settings.rtmpPort) || 19350) }, [settings.rtmpPort])
  useEffect(() => { setAudioDevice(settings.audioDevice || '') }, [settings.audioDevice])
  useEffect(() => { setAudioPython(settings.audioPython || '') }, [settings.audioPython])
  useEffect(() => { setChatPython(settings.chatPython || '') }, [settings.chatPython])
  useEffect(() => { setMicPython(settings.micPython || '') }, [settings.micPython])
  useEffect(() => { setMicDevice(settings.micDevice || '') }, [settings.micDevice])
  useEffect(() => {
    let current = true
    call('/see-now/models').then((result) => {
      if (!current) return
      setVisionModels(Array.isArray(result?.list) ? result.list.filter((model) => model.vision !== false) : [])
      setVisionModelsError(result?.ok === false ? result.message || '读取模型列表失败' : '')
    }).catch((e) => { if (current) setVisionModelsError(String(e?.message || e)) })
    return () => { current = false }
  }, [])

  useEffect(() => {
    if (settings.captionsEnabled === true) discoverAudioDevices()
  }, [settings.captionsEnabled])

  useEffect(() => () => {
    if (pipTimer.current) clearInterval(pipTimer.current)
    if (pipWindow.current && !pipWindow.current.closed) pipWindow.current.close()
  }, [])

  const openPictureInPicture = () => {
    if (typeof documentPictureInPicture === 'undefined' || !documentPictureInPicture.requestWindow) {
      setError('当前浏览器不支持画中画预览；可继续使用本页预览。')
      setPreviewVisible(true)
      return
    }
    setError('')
    documentPictureInPicture.requestWindow({ width: 520, height: 340 }).then((pip) => {
      pipWindow.current = pip
      pip.document.title = '看屏幕预览'
      const style = pip.document.createElement('style')
      style.textContent = 'html,body{margin:0;width:100%;height:100%;background:#111;color:#ddd;font:13px system-ui}body{display:grid;grid-template-rows:1fr auto}img{width:100%;height:100%;object-fit:contain;min-height:0}footer{padding:6px 10px;background:#202226}'
      pip.document.head.appendChild(style)
      const image = pip.document.createElement('img')
      image.alt = '当前采集画面'
      const footer = pip.document.createElement('footer')
      footer.textContent = '等待最新画面…'
      pip.document.body.append(image, footer)
      const update = () => {
        if (pip.closed) return
        image.src = `/aurabot/api/see-now/preview?t=${Date.now()}`
        footer.textContent = '正在更新预览…'
      }
      image.onerror = () => {
        footer.textContent = '预览请求失败，请回到看屏幕面板检查状态。'
        setError('悬浮预览请求失败；可继续使用看屏幕面板中的预览。')
      }
      image.onload = () => { footer.textContent = `最新画面 · ${new Date().toLocaleTimeString()}` }
      update()
      const timer = setInterval(update, 1000)
      pipTimer.current = timer
      pip.addEventListener('pagehide', () => {
        clearInterval(timer)
        if (pipTimer.current === timer) pipTimer.current = null
        if (pipWindow.current === pip) pipWindow.current = null
      }, { once: true })
    }).catch((e) => setError(`无法打开画中画预览：${String(e?.message || e)}`))
  }

  const action = async (name, fields = {}) => {
    setBusy(name)
    try {
      const result = await call('/see-now/action', { action: name, ...fields })
      if (!result?.ok) throw new Error(result?.message || '操作失败')
      if (name === 'peek') {
        setVersion(Date.now())
        setPreviewVisible(true)
        setPreviewFailed(false)
      }
      if (name === 'configure') await reload?.()
      await refresh()
      toast(result.message || '已完成')
      return result
    } catch (e) {
      setError(String(e?.message || e))
      return null
    } finally {
      setBusy('')
    }
  }

  const saveRegion = async () => {
    await action('configure', { region: region.trim() })
  }
  const pickRegion = async () => {
    const result = await action('pick-region')
    if (result?.ok && result.region) setRegion(`${result.region.x},${result.region.y},${result.region.w},${result.region.h}`)
  }

  const enabled = settings.enabled === true
  const selectedVisionModel = settings.visionModel || { provider: '', model: '' }
  const selectedVisionModelValue = selectedVisionModel.provider && selectedVisionModel.model
    ? `${selectedVisionModel.provider}::${selectedVisionModel.model}` : ''
  const visionModelKey = (model) => `${model.provider}::${model.model}`
  const visionModelOptions = [
    { value: '', label: '跟随项目模型设置', desc: '使用全局识图模型或当前聊天模型' },
    ...visionModels.map((model) => ({
      value: visionModelKey(model),
      label: `${model.name || model.model}${model.vision === true ? '（支持看图）' : '（能力未声明）'}`,
      desc: model.provider,
      group: model.provider,
    })),
  ]
  if (selectedVisionModelValue && !visionModelOptions.some((option) => option.value === selectedVisionModelValue)) {
    visionModelOptions.push({ value: selectedVisionModelValue, label: selectedVisionModel.model, desc: `${selectedVisionModel.provider}（当前未出现在模型列表中）` })
  }
  const running = status?.running === true
  const watching = status?.watching === true
  const canConfigure = busy === ''
  const updateSetting = async (key, value) => {
    await action('configure', { [key]: value })
  }
  const previewUrl = `/aurabot/api/see-now/preview?t=${version}`

  return h('section', { className: 'see-now-panel' },
    h(ui.Card, { title: '屏幕读取许可' },
      h('label', { className: 'ab-row', style: { display: 'flex', alignItems: 'center', gap: 8 } },
        h('input', {
          type: 'checkbox', checked: enabled, disabled: !canConfigure,
          onChange: (e) => updateSetting('enabled', e.target.checked),
        }),
        '允许屏幕采集'),
      h('p', { className: 'ab-note' }, '默认关闭。开启许可不会自动开始采集；主人仍需手动启动。关闭后会停止当前采集和持续观察。')),
    h(ui.Card, { title: '屏幕采集' },
      h('div', { className: 'ab-row' },
        h('strong', null, running ? '采集中' : status?.starting ? '正在启动' : '已停止'),
        h('span', { className: 'ab-muted' }, `${status?.frames || 0} 帧 · ${status?.since || 0} 秒 · ${status?.pending || 0} 张待取`)),
      h('p', { className: 'ab-small ab-muted' }, `来源：${status?.source?.kind === 'camera' || status?.source?.kind === 'obs' ? `${status.source.kind === 'obs' ? 'OBS 虚拟摄像头' : '摄像头'} ${status.source.device || ''}` : status?.source?.kind === 'file' ? `本地视频 ${settings.filePath || ''}` : status?.source?.kind === 'rtmp' ? `OBS 推流 ${status.source.url || ''}` : '主屏'}${status?.engine ? ` · ${status.engine}` : ''}`),
      status?.supported === false ? h('p', { className: 'ab-note warn' }, `当前平台（${status.platform || '未知'}）不支持${settings.source === 'camera' ? '摄像头' : '屏幕'}采集。`) : null,
      status?.warning ? h('p', { className: 'ab-note' }, status.warning) : null,
      status?.lastError ? h('p', { className: 'ab-note', role: 'status' }, status.lastError) : null,
      h('div', { className: 'ab-row', style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
        h(ui.Btn, { disabled: !enabled || busy !== '', onClick: () => action(running ? 'stop' : 'start') }, running ? '停止采集' : '开始采集'),
        h(ui.Btn, { disabled: !enabled || busy !== '' || !running, onClick: () => action('peek') }, busy === 'peek' ? '取图中…' : '立即取图'),
        h(ui.Btn, { disabled: !enabled || busy !== '', onClick: () => action(watching ? 'unwatch' : 'watch') }, watching ? '暂停观察' : '持续观察')),
      h('div', { className: 'ab-row', style: { marginTop: 8 } },
        h(ui.Btn, { disabled: !running, onClick: openPictureInPicture }, '打开悬浮预览')),
      h('div', { className: 'ab-row', style: { marginTop: 8, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
        h('span', { className: 'ab-small' }, `桌面聊天窗：${status?.chatWindow?.open ? '已打开' : '已关闭'}`),
        h(ui.Btn, { disabled: !enabled || busy !== '', onClick: () => action(status?.chatWindow?.open ? 'chat_close' : 'chat_open') }, status?.chatWindow?.open ? '关闭聊天窗' : '打开聊天窗')),
      status?.chatWindow?.error ? h('p', { className: 'ab-note warn', role: 'status' }, `桌面聊天窗：${status.chatWindow.error}`) : null,
      status?.chatWindow?.error ? h('p', { className: 'ab-note warn', role: 'status' }, status.chatWindow.error) : null,
      settings.source === 'file' ? h('div', { className: 'ab-row', style: { marginTop: 8, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
        h(ui.Btn, { disabled: !running || busy !== '', onClick: () => action(status?.paused ? 'resume' : 'pause') }, status?.paused ? '继续播放' : '暂停播放'),
        h('input', { className: 'ab-input', type: 'number', min: 0, step: 1, value: seekPosition, onChange: (e) => setSeekPosition(e.target.value), 'aria-label': '跳转到视频秒数' }),
        h(ui.Btn, { disabled: !running || busy !== '' || !Number.isFinite(Number(seekPosition)) || Number(seekPosition) < 0, onClick: () => action('seek', { position: Number(seekPosition) }) }, '跳转')) : null,
      h('div', { className: 'ab-row', style: { marginTop: 8, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
        h('span', { className: 'ab-small' }, `声音字幕：${status?.audio?.running ? '采集中' : settings.captionsEnabled ? '已启用，未采集' : '已关闭'}${status?.audio?.transcribing ? ' · 正在转写' : ''}`),
        h(ui.Btn, { disabled: !enabled || !settings.captionsEnabled || busy !== '' || status?.audio?.running, onClick: () => action('audio_start') }, '开始声音采集'),
        h(ui.Btn, { disabled: busy !== '' || !status?.audio?.running, onClick: () => action('audio_stop') }, '停止声音采集')),
      status?.audio?.lastError ? h('p', { className: 'ab-note warn', role: 'status' }, status.audio.lastError) : null,
      status?.audio?.recent?.length ? h('div', { className: 'ab-code', style: { maxHeight: 140, overflow: 'auto', whiteSpace: 'pre-wrap' } },
        status.audio.recent.map((line) => `${new Date(line.from).toLocaleTimeString()}  ${line.text}`).join('\n')) : null,
      watching ? h('p', { className: 'ab-small' }, `持续观察运行中${status?.lastObserveAt ? ` · 最近交付 ${new Date(status.lastObserveAt).toLocaleTimeString()}` : ''}`) : null,
      h('div', { style: { marginTop: 12, minHeight: 120, display: 'grid', placeItems: 'center', background: '#17191d', borderRadius: 6, overflow: 'hidden' } },
        previewVisible && !previewFailed ? h('img', { src: previewUrl, alt: '当前采集画面预览', style: { display: 'block', maxWidth: '100%', maxHeight: 360, objectFit: 'contain' }, onError: () => setPreviewFailed(true) }) : h('span', { className: 'ab-muted' }, previewFailed ? '预览暂不可用；请检查采集状态或重新取图。' : '启动采集后显示最新画面'))),
    h(ui.Card, { title: '采集设置' },
      h('div', { className: 'ab-row' },
        h('div', { className: 'ab-label' }, h('b', null, '悬浮聊天窗 Python 路径')),
        h('div', { className: 'ab-ctl' },
          h('input', { className: 'ab-input', value: chatPython, onChange: (e) => setChatPython(e.target.value), placeholder: 'Windows: python；macOS/Linux: python3（也用于屏幕区域拖框）' }),
          h(ui.Btn, { disabled: !canConfigure || chatPython === String(settings.chatPython || ''), onClick: () => updateSetting('chatPython', chatPython.trim()) }, '保存路径'))),
      h('div', { className: 'ab-row' },
        h('div', { className: 'ab-label' }, h('b', null, '屏幕识图模型')),
        h('div', { className: 'ab-ctl' }, h(ui.Select, {
          value: selectedVisionModelValue,
          ariaLabel: '屏幕识图模型',
          options: visionModelOptions,
          disabled: !canConfigure,
          onChange: (value) => {
            const [provider, ...model] = String(value || '').split('::')
            updateSetting('visionModel', value ? { provider, model: model.join('::') } : { provider: '', model: '' })
          },
        }))),
      h('p', { className: 'ab-note' }, visionModelsError
        ? `无法读取模型清单：${visionModelsError}。可重试刷新面板，或保留当前已保存的模型。`
        : selectedVisionModelValue
          ? '取图、持续观察和 see_now 工具会先交给这个模型识图，再把画面描述交给当前聊天模型。识图失败时会取消这次交付。'
          : '留空时沿用项目全局识图模型；若未配置，则按当前聊天模型的视觉能力处理。'),
      h('div', { className: 'ab-row' },
        h('div', { className: 'ab-label' }, h('b', null, '麦克风 Python 路径')),
        h('div', { className: 'ab-ctl' },
          h('input', { className: 'ab-input', value: micPython, onChange: (e) => setMicPython(e.target.value), placeholder: '留空沿用聊天窗 Python；需 sounddevice 和 numpy' }),
          h(ui.Btn, { disabled: !canConfigure || micPython === String(settings.micPython || ''), onClick: () => updateSetting('micPython', micPython.trim()) }, '保存路径'))),
      h('div', { className: 'ab-row' },
        h('div', { className: 'ab-label' }, h('b', null, '麦克风设备名称')),
        h('div', { className: 'ab-ctl' },
          h('input', { className: 'ab-input', value: micDevice, onChange: (e) => setMicDevice(e.target.value), placeholder: '留空使用系统默认输入设备' }),
          h(ui.Btn, { disabled: !canConfigure || micDevice === String(settings.micDevice || ''), onClick: () => updateSetting('micDevice', micDevice.trim()) }, '保存设备'))),
      h('div', { className: 'ab-row' },
        h('div', { className: 'ab-label' }, h('b', null, '悬浮窗背景')),
        h('div', { className: 'ab-ctl' }, h(ui.Select, {
          value: settings.chatGlass || 'frost', ariaLabel: '悬浮窗背景',
          options: [{ value: 'frost', label: '静态磨砂' }, { value: 'solid', label: '纯色' }, { value: 'live', label: '实时玻璃' }],
          onChange: (value) => updateSetting('chatGlass', value),
        }))),
      h('p', { className: 'ab-note' }, '麦克风只在悬浮聊天窗内主动点击后采集；音频片段交由 Aurabot「语音输入」服务转写，并进入当前主人会话。'),
      h('div', { className: 'ab-row' },
        h('div', { className: 'ab-label' }, h('b', null, '采集来源')),
        h('div', { className: 'ab-ctl' }, h(ui.Select, {
          value: settings.source || 'screen', ariaLabel: '采集来源',
          options: [{ value: 'screen', label: '主屏幕' }, { value: 'camera', label: '摄像头' }, { value: 'obs', label: 'OBS 虚拟摄像头' }, { value: 'file', label: '本地视频' }, { value: 'rtmp', label: 'OBS 推流' }],
          onChange: (value) => updateSetting('source', value),
        }))),
      ['camera', 'obs'].includes(settings.source) ? h(React.Fragment, null,
        h('div', { className: 'ab-row' },
        h('div', { className: 'ab-label' }, h('b', null, settings.source === 'obs' ? 'OBS 视频设备' : '摄像头设备')),
        h('div', { className: 'ab-ctl' },
          h(ui.Select, {
            value: device,
            ariaLabel: '摄像头设备',
            options: devices.length || device ? [
              ...(device && !devices.some((item) => item.value === device) ? [{ value: device, label: `${device}（已保存）` }] : []),
              ...devices.map((item) => ({ value: item.value, label: item.name })),
            ] : [{ value: '', label: discovering ? '正在查找设备…' : '没有发现设备' }],
            disabled: discovering,
            onChange: (value) => { setDevice(value); updateSetting('device', value) },
          }),
          h(ui.Btn, { disabled: discovering, onClick: discoverDevices }, discovering ? '正在查找…' : '刷新设备'))),
        h('div', { className: 'ab-row', style: { marginTop: 6 } },
          h('div', { className: 'ab-label' }, h('b', null, '设备名称')),
          h('div', { className: 'ab-ctl' },
            h('input', { className: 'ab-input', value: device, onChange: (e) => setDevice(e.target.value), placeholder: '也可以手动填写 FFmpeg 设备名' }),
            h(ui.Btn, { disabled: discovering || device.trim() === String(settings.device || '').trim(), onClick: () => updateSetting('device', device.trim()) }, '保存设备'))),
        deviceMessage ? h('p', { className: 'ab-note', role: 'status' }, deviceMessage) : null)
        : null,
      settings.source === 'file' ? h(React.Fragment, null,
        h('div', { className: 'ab-row' },
          h('div', { className: 'ab-label' }, h('b', null, '本地视频绝对路径')),
          h('div', { className: 'ab-ctl' }, h('input', {
            className: 'ab-input', value: filePath,
            onChange: (e) => setFilePath(e.target.value), placeholder: '例如 C:\\Videos\\clip.mp4 或 /home/user/clip.mp4',
          }), h(ui.Btn, { disabled: !canConfigure || filePath === String(settings.filePath || ''), onClick: () => updateSetting('filePath', filePath.trim()) }, '保存路径'))),
        h('label', { className: 'ab-row', style: { display: 'flex', alignItems: 'center', gap: 8 } },
          h('input', { type: 'checkbox', checked: settings.fileRealtime !== false, disabled: !canConfigure, onChange: (e) => updateSetting('fileRealtime', e.target.checked) }),
          '按实时速度播放')) : null,
      settings.source === 'rtmp' ? h(React.Fragment, null,
        h('div', { className: 'ab-row' },
          h('div', { className: 'ab-label' }, h('b', null, '本机监听端口')),
          h('div', { className: 'ab-ctl' }, h('input', {
            className: 'ab-input', type: 'number', min: 1024, max: 65535,
            value: rtmpPort,
            onChange: (e) => setRtmpPort(e.target.value),
          }), h(ui.Btn, { disabled: !canConfigure || Number(rtmpPort) === Number(settings.rtmpPort), onClick: () => updateSetting('rtmpPort', Number(rtmpPort)) }, '保存端口'))),
        h('p', { className: 'ab-note' }, `启动采集后，在 OBS 的 Branch Output 中推送到 rtmp://127.0.0.1:${Number(settings.rtmpPort) || 19350}/live/see-now。此地址只绑定本机回环，不要做端口转发。`)) : null,
      h('label', { className: 'ab-row', style: { display: 'flex', alignItems: 'center', gap: 8 } },
        h('input', { type: 'checkbox', checked: settings.captionsEnabled === true, disabled: !canConfigure, onChange: (e) => updateSetting('captionsEnabled', e.target.checked) }),
        `允许系统声音字幕（${status?.platform === 'linux' ? 'PipeWire/PulseAudio' : 'Windows WASAPI'}）`),
      settings.captionsEnabled === true ? h(React.Fragment, null,
        h('div', { className: 'ab-row' },
          h('div', { className: 'ab-label' }, h('b', null, '回环音频设备')),
          h('div', { className: 'ab-ctl' },
            h(ui.Select, {
              value: audioDevice,
              ariaLabel: '系统回环设备',
              options: [
                { value: '', label: '系统默认输出设备' },
                ...(audioDevice && !audioDevices.some((item) => item.name === audioDevice) ? [{ value: audioDevice, label: `${audioDevice}（已保存）` }] : []),
                ...audioDevices.map((item) => ({ value: item.name, label: `${item.name}${item.default ? '（默认）' : ''}` })),
              ],
              disabled: discoveringAudio,
              onChange: (value) => { setAudioDevice(value); updateSetting('audioDevice', value) },
            }),
            h(ui.Btn, { disabled: discoveringAudio, onClick: discoverAudioDevices }, discoveringAudio ? '正在查找…' : '刷新设备'))),
        audioDeviceMessage ? h('p', { className: 'ab-note', role: 'status' }, audioDeviceMessage) : null,
        h('div', { className: 'ab-row' },
          h('div', { className: 'ab-label' }, h('b', null, 'Python 路径')),
          h('div', { className: 'ab-ctl' },
            h('input', { className: 'ab-input', value: audioPython, onChange: (e) => setAudioPython(e.target.value), placeholder: 'python 或 python.exe 的绝对路径' }),
            h(ui.Btn, { disabled: !canConfigure || audioPython === String(settings.audioPython || ''), onClick: () => updateSetting('audioPython', audioPython.trim()) }, '保存路径'))),
        h('p', { className: 'ab-note' }, status?.platform === 'linux'
          ? 'Linux 需要 pactl、FFmpeg 的 pulse 输入，以及 Aurabot「语音输入」中的可用识别服务。'
          : 'Windows 需要在该 Python 环境安装 pyaudiowpatch，并在 Aurabot「语音输入」中配置可用识别服务。采集到的音频只用于生成字幕。')) : null,
      h('div', { className: 'ab-row' },
        h('div', { className: 'ab-label' }, h('b', null, '清晰度')),
        h('div', { className: 'ab-ctl' }, h(ui.Select, {
          value: settings.quality || 'low', ariaLabel: '拼图清晰度',
          options: [{ value: 'low', label: '低' }, { value: 'standard', label: '标准' }, { value: 'high', label: '高' }, { value: 'ultra', label: '超高' }],
          onChange: (value) => updateSetting('quality', value),
        }))),
      h('div', { className: 'ab-row' },
        h('div', { className: 'ab-label' }, h('b', null, '采样帧率')),
        h('div', { className: 'ab-ctl' }, h(ui.Range, { value: Number(settings.fps) || 4, min: 1, max: 12, step: 1, fmt: (value) => `${value} FPS`, onChange: (value) => updateSetting('fps', value) }))),
      h('div', { className: 'ab-row' },
        h('div', { className: 'ab-label' }, h('b', null, '变化灵敏度')),
        h('div', { className: 'ab-ctl' }, h(ui.Select, {
          value: settings.pace || 'normal', ariaLabel: '观察节奏',
          options: [{ value: 'calm', label: '省资源' }, { value: 'normal', label: '均衡' }, { value: 'dense', label: '灵敏' }],
          onChange: (value) => updateSetting('pace', value),
        }))),
      h('div', { className: 'ab-row' },
        h('div', { className: 'ab-label' }, h('b', null, '观察间隔')),
        h('div', { className: 'ab-ctl' }, h(ui.Range, { value: Number(settings.watchIntervalSec) || 15, min: 5, max: 60, step: 1, fmt: (value) => `${value} 秒`, onChange: (value) => updateSetting('watchIntervalSec', value) }))),
      h('label', { className: 'ab-small', htmlFor: 'see-now-region' }, `屏幕区域 x,y,w,h（${status?.platform === 'linux' ? '共享流像素' : '采集像素'}；留空为全屏）`),
      h('div', { className: 'ab-row', style: { display: 'flex', gap: 8, marginTop: 6 } },
        h('input', { id: 'see-now-region', className: 'ab-input', value: region, onChange: (e) => setRegion(e.target.value), placeholder: '例如 100,80,1280,720' }),
        h(ui.Btn, { disabled: !canConfigure || settings.source !== 'screen', onClick: saveRegion }, '应用区域'),
        h(ui.Btn, { disabled: !canConfigure || settings.source !== 'screen', onClick: pickRegion }, '拖框选择')),
      h('p', { className: 'ab-note' }, settings.source !== 'screen' ? '区域只作用于主屏来源，切换到主屏后可编辑。' : status?.platform === 'linux' ? '首次框选需要 Python tkinter；区域按 portal 实际采集流坐标保存。留空时采集完整主屏。' : '区域坐标按系统采集像素填写；留空时采集完整主屏。'),
      h('label', { className: 'ab-row', style: { display: 'flex', alignItems: 'center', gap: 8 } },
        h('input', { type: 'checkbox', checked: settings.scene === true, disabled: !canConfigure, onChange: (e) => updateSetting('scene', e.target.checked) }),
        '逐场景模式'),
      h('p', { className: 'ab-note' }, '更改采集参数会结束当前采集；保存后请重新启动。持续观察默认关闭，开启后只向主人私聊投递新画面。')),
    error ? h('p', { role: 'alert', className: 'ab-note' }, error) : null)
}
