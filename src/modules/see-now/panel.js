const { useEffect, useRef, useState } = React

return function SeeNowPanel({ settings, reload, toast }) {
  const [status, setStatus] = useState(null)
  const [busy, setBusy] = useState('')
  const [region, setRegion] = useState(settings.region || '')
  const [device, setDevice] = useState(settings.device || '')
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

  useEffect(() => {
    if (settings.source === 'camera') discoverDevices()
  }, [settings.source])

  useEffect(() => { setDevice(settings.device || '') }, [settings.device])
  useEffect(() => { setRegion(settings.region || '') }, [settings.region])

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

  const enabled = settings.enabled === true
  const running = status?.running === true
  const watching = status?.watching === true
  const canConfigure = busy === ''
  const updateSetting = async (key, value) => {
    await action('configure', { [key]: value })
  }
  const previewUrl = `/aurabot/api/see-now/preview?t=${version}`

  return h('section', { className: 'see-now-panel' },
    h(ui.Card, { title: '屏幕采集' },
      h('div', { className: 'ab-row' },
        h('strong', null, running ? '采集中' : status?.starting ? '正在启动' : '已停止'),
        h('span', { className: 'ab-muted' }, `${status?.frames || 0} 帧 · ${status?.since || 0} 秒 · ${status?.pending || 0} 张待取`)),
      h('p', { className: 'ab-small ab-muted' }, `来源：${status?.source?.kind === 'camera' ? `摄像头 ${status.source.device || ''}` : '主屏'}${status?.engine ? ` · ${status.engine}` : ''}`),
      status?.supported === false ? h('p', { className: 'ab-note warn' }, `当前平台（${status.platform || '未知'}）不支持${settings.source === 'camera' ? '摄像头' : '屏幕'}采集。`) : null,
      status?.warning ? h('p', { className: 'ab-note' }, status.warning) : null,
      status?.lastError ? h('p', { className: 'ab-note', role: 'status' }, status.lastError) : null,
      h('div', { className: 'ab-row', style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
        h(ui.Btn, { disabled: !enabled || busy !== '', onClick: () => action(running ? 'stop' : 'start') }, running ? '停止采集' : '开始采集'),
        h(ui.Btn, { disabled: !enabled || busy !== '' || !running, onClick: () => action('peek') }, busy === 'peek' ? '取图中…' : '立即取图'),
        h(ui.Btn, { disabled: !enabled || busy !== '', onClick: () => action(watching ? 'unwatch' : 'watch') }, watching ? '暂停观察' : '持续观察')),
      h('div', { className: 'ab-row', style: { marginTop: 8 } },
        h(ui.Btn, { disabled: !running, onClick: openPictureInPicture }, '打开悬浮预览')),
      watching ? h('p', { className: 'ab-small' }, `持续观察运行中${status?.lastObserveAt ? ` · 最近交付 ${new Date(status.lastObserveAt).toLocaleTimeString()}` : ''}`) : null,
      h('div', { style: { marginTop: 12, minHeight: 120, display: 'grid', placeItems: 'center', background: '#17191d', borderRadius: 6, overflow: 'hidden' } },
        previewVisible && !previewFailed ? h('img', { src: previewUrl, alt: '当前采集画面预览', style: { display: 'block', maxWidth: '100%', maxHeight: 360, objectFit: 'contain' }, onError: () => setPreviewFailed(true) }) : h('span', { className: 'ab-muted' }, previewFailed ? '预览暂不可用；请检查采集状态或重新取图。' : '启动采集后显示最新画面'))),
    h(ui.Card, { title: '采集设置' },
      h('div', { className: 'ab-row' },
        h('div', { className: 'ab-label' }, h('b', null, '采集来源')),
        h('div', { className: 'ab-ctl' }, h(ui.Select, {
          value: settings.source || 'screen', ariaLabel: '采集来源',
          options: [{ value: 'screen', label: '主屏幕' }, { value: 'camera', label: '摄像头' }],
          onChange: (value) => updateSetting('source', value),
        }))),
      settings.source === 'camera' ? h(React.Fragment, null,
        h('div', { className: 'ab-row' },
        h('div', { className: 'ab-label' }, h('b', null, '摄像头设备')),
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
      h('label', { className: 'ab-small', htmlFor: 'see-now-region' }, '屏幕区域 x,y,w,h（物理像素；留空为全屏）'),
      h('div', { className: 'ab-row', style: { display: 'flex', gap: 8, marginTop: 6 } },
        h('input', { id: 'see-now-region', className: 'ab-input', value: region, onChange: (e) => setRegion(e.target.value), placeholder: '例如 100,80,1280,720' }),
        h(ui.Btn, { disabled: !canConfigure || settings.source !== 'screen', onClick: saveRegion }, '应用区域')),
      h('p', { className: 'ab-note' }, settings.source !== 'screen' ? '区域只作用于主屏来源，切换到主屏后可编辑。' : '区域坐标按系统采集像素填写；留空时采集完整主屏。'),
      h('label', { className: 'ab-row', style: { display: 'flex', alignItems: 'center', gap: 8 } },
        h('input', { type: 'checkbox', checked: settings.scene === true, disabled: !canConfigure, onChange: (e) => updateSetting('scene', e.target.checked) }),
        '逐场景模式'),
      h('p', { className: 'ab-note' }, '更改采集参数会结束当前采集；保存后请重新启动。持续观察默认关闭，开启后只向主人私聊投递新画面。')),
    error ? h('p', { role: 'alert', className: 'ab-note' }, error) : null)
}
