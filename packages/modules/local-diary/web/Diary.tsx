import styles from './panel.css'
import React, { useEffect, useMemo, useState } from '../../../../client/core/ui/react.ts'
import { get, post } from '../../../../client/core/api/api.ts'
import { Btn, Card, Empty, Row, useField } from '../../../../client/core/ui/ui.ts'

const MOOD_COLORS: [string, string][] = [
  ['开心', '#f0b44c'],
  ['高兴', '#f0b44c'],
  ['兴奋', '#ee7f9a'],
  ['期待', '#e3bd58'],
  ['温暖', '#e78c76'],
  ['亲近', '#e78c76'],
  ['安心', '#79b7a1'],
  ['平静', '#79b7a1'],
  ['害羞', '#e6a1b5'],
  ['低落', '#7f91b5'],
  ['难过', '#7f91b5'],
  ['疲惫', '#9b8fb8'],
  ['烦躁', '#d97857'],
  ['生气', '#d97857'],
]

function moodColor(mood: string) {
  const m = String(mood || '')
  for (const [k, v] of MOOD_COLORS) if (m.includes(k)) return v
  return '#b9a37e'
}

function prettyDay(day: string) {
  const m = String(day || '').match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (!m) return day || ''
  return `${m[1]}年${Number(m[2])}月${Number(m[3])}日`
}

function weekdayOf(day: string) {
  const m = String(day || '').match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (!m) return ''
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  return '星期' + '日一二三四五六'[d.getDay()]
}

function wishesOf(entry: any): string[] {
  if (Array.isArray(entry?.wishes) && entry.wishes.length) return entry.wishes
  const raw = entry?.meta?.wishes
  if (raw) {
    try {
      const arr = JSON.parse(raw)
      if (Array.isArray(arr) && arr.length) return arr
    } catch {}
  }
  if (entry?.meta?.wish) return String(entry.meta.wish).split(/[；;\n]/).filter(Boolean)
  return []
}

function Diary({ st, draft, setDraft, toast, activeBotScope = null }: any) {
  const f = useField(draft, setDraft)
  const [data, setData] = useState(null)
  const [entry, setEntry] = useState(null)
  const [selected, setSelected] = useState('')
  const [busy, setBusy] = useState('')
  const [filter, setFilter] = useState('')
  const [month, setMonth] = useState('all')

  const platform = activeBotScope?.platform || ''
  const botId = activeBotScope?.botId || ''
  const scopeKey = platform && botId ? `${platform}|${botId}` : ''
  const qs = scopeKey
    ? `?platform=${encodeURIComponent(platform)}&botId=${encodeURIComponent(botId)}`
    : ''
  const scopeBody = scopeKey ? { platform, botId } : {}

  const readEntry = async (file: string) => {
    if (!file) return
    setSelected(file)
    try {
      const r = await post('/local-diary/read', { ...scopeBody, file })
      if (r?.ok) setEntry(r)
      else {
        setEntry(null)
        toast?.(r?.message || '读取日记失败')
      }
    } catch (e: any) {
      setEntry(null)
      toast?.(e?.message || String(e))
    }
  }

  const loadStatus = async (prefer?: string, alive?: { current: boolean }) => {
    try {
      const r = await get('/local-diary/status' + qs)
      if (alive && !alive.current) return
      if (!r?.ok) {
        toast?.(r?.message || '日记加载失败')
        return
      }
      setData(r)
      const items = r.items || []
      const pick = prefer && items.some((x: any) => x.file === prefer) ? prefer : items[0]?.file || ''
      if (!pick) {
        setSelected('')
        setEntry(null)
        return
      }
      setSelected(pick)
      const e = await post('/local-diary/read', { ...scopeBody, file: pick })
      if (alive && !alive.current) return
      setEntry(e?.ok ? e : null)
    } catch (e: any) {
      if (!alive || alive.current) toast?.(e?.message || String(e))
    }
  }

  useEffect(() => {
    const alive = { current: true }
    setData(null)
    setEntry(null)
    setSelected('')
    setFilter('')
    setMonth('all')
    loadStatus(undefined, alive)
    return () => {
      alive.current = false
    }
  }, [scopeKey])

  useEffect(() => {
    if (typeof FontFace === 'undefined' || !document.fonts) return
    try {
      const face = new FontFace('LocalDiaryHand', 'url(/aurabot/api/local-diary/hand.ttf)')
      face
        .load()
        .then((loaded) => {
          try {
            document.fonts.add(loaded)
          } catch {}
        })
        .catch(() => {})
    } catch {}
  }, [])

  const items: any[] = data?.items || []
  const months = useMemo(() => {
    const s = new Set<string>()
    for (const x of items) if (x?.day) s.add(String(x.day).slice(0, 7))
    return Array.from(s).sort().reverse()
  }, [items])

  const shown = useMemo(() => {
    const kw = filter.trim().toLowerCase()
    return items.filter((x: any) => {
      if (month !== 'all' && !String(x.day || '').startsWith(month)) return false
      if (!kw) return true
      return `${x.day || ''} ${x.mood || ''} ${x.summary || ''} ${x.wish || ''}`.toLowerCase().includes(kw)
    })
  }, [items, month, filter])

  const idx = shown.findIndex((x: any) => x.file === selected)
  const newer = idx > 0 ? shown[idx - 1] : null
  const older = idx >= 0 && idx < shown.length - 1 ? shown[idx + 1] : null

  const grouped = useMemo(() => {
    const map = new Map<string, any[]>()
    for (const x of shown) {
      const key = String(x.day || '').slice(0, 7) || '未知'
      if (!map.has(key)) map.set(key, [])
      map.get(key)!.push(x)
    }
    return Array.from(map.entries())
  }, [shown])

  const runNow = async () => {
    if (busy) return
    setBusy('run')
    try {
      const r = await post('/local-diary/run', scopeBody)
      toast?.(r?.message || (r?.ok ? '写好了。' : '这次没写成。'))
      await loadStatus(r?.file || selected)
    } catch (e: any) {
      toast?.(e?.message || String(e))
    } finally {
      setBusy('')
    }
  }

  const rescan = async () => {
    if (busy) return
    setBusy('rescan')
    try {
      const r = await post('/local-diary/rescan', scopeBody)
      toast?.(r?.message || '重新扫描完成')
      await loadStatus(selected)
    } catch (e: any) {
      toast?.(e?.message || String(e))
    } finally {
      setBusy('')
    }
  }

  const openFolder = async () => {
    try {
      const r = await post('/local-diary/open', scopeBody)
      if (r?.ok) toast?.(`已打开：${r.message || ''}`)
      else toast?.(r?.message || '打开文件夹失败')
    } catch (e: any) {
      toast?.(e?.message || String(e))
    }
  }

  const jumpSettings = () => {
    document.getElementById('ab-diary-settings')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  const current = entry && entry.file === selected ? entry : null
  const currentWishes = current ? wishesOf(current) : []
  const hasDiary = items.length > 0
  const running = !!data?.running || busy === 'run'

  return (
    <div className="ab-grid ab-diary-panel">
      <style>{styles}</style>

      <Card
        title="私人日记"
        desc="每天夜里，她会为自己写一篇日记。不是汇报，也不是任务总结，只是只属于自己的心里话。"
        right={
          <div className="ab-diary-head-actions">
            <Btn small kind="primary" disabled={running || busy === 'rescan'} onClick={runNow}>
              {running ? '正在写…' : '现在写一篇'}
            </Btn>
            <Btn small disabled={busy === 'rescan'} onClick={rescan}>
              重新扫描
            </Btn>
            <Btn small onClick={openFolder}>
              打开文件夹
            </Btn>
            <Btn small kind="ghost" onClick={jumpSettings}>
              日记设置
            </Btn>
          </div>
        }
      >
        <div className="ab-diary-status">
          {data ? (
            <>
              共 {items.length} 篇
              {data.folder ? ` · 保存在 ${data.folder}` : ''}
              {data.next ? ` · 下一篇：${data.next}` : ''}
              {data.last ? ` · 最近写了 ${data.last}` : ''}
              {running ? <span className="ab-diary-running"> · 正在写…</span> : null}
            </>
          ) : (
            '正在翻开日记本…'
          )}
        </div>
      </Card>

      <div className="ab-diary-shell">
        <Card title="日记本" desc={months.length ? `按月份收好的 ${items.length} 篇` : '还没有日记'}>
          <div className="ab-diary-index">
            <div className="ab-diary-index-tools">
              <input
                className="ab-diary-search"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="搜日期、心情或一句话…"
              />
              {months.length > 1 ? (
                <select className="ab-diary-month" value={month} onChange={(e) => setMonth(e.target.value)}>
                  <option value="all">全部月份</option>
                  {months.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              ) : null}
            </div>

            {!data ? (
              <div className="ab-diary-empty">
                <div className="ab-diary-empty-icon">📖</div>
                <div>正在翻开日记本…</div>
              </div>
            ) : !shown.length ? (
              <div className="ab-diary-empty">
                <div className="ab-diary-empty-icon">🍂</div>
                <div>{hasDiary ? '没有找到符合条件的日记。' : '还没有写过日记。'}</div>
              </div>
            ) : (
              <div className="ab-diary-list">
                {grouped.map(([m, list]) => (
                  <React.Fragment key={m}>
                    <div className="ab-diary-month-label">{m}</div>
                    {list.map((x: any) => (
                      <button
                        key={x.file}
                        type="button"
                        className={'ab-diary-item' + (x.file === selected ? ' active' : '')}
                        onClick={() => readEntry(x.file)}
                        title={x.day}
                      >
                        <div className="ab-diary-item-top">
                          <span className="ab-diary-dot" style={{ background: moodColor(x.mood) }} />
                          <span>{String(x.day || '').slice(5) || x.day}</span>
                          {x.mood ? <span style={{ opacity: 0.55, fontWeight: 400 }}>{x.mood}</span> : null}
                          {Array.isArray(x.wishes) && x.wishes.length ? (
                            <span className="ab-diary-item-wish" title="有愿望">
                              ✦
                            </span>
                          ) : null}
                        </div>
                        <div className="ab-diary-item-summary">{x.summary || '（没有摘要）'}</div>
                      </button>
                    ))}
                  </React.Fragment>
                ))}
              </div>
            )}
          </div>
        </Card>

        <div className="ab-diary-reader">
          {!data ? (
            <Empty icon="📖" text="正在翻开日记本…" />
          ) : !current ? (
            <div className="ab-diary-empty">
              <div className="ab-diary-empty-icon">🕯️</div>
              <div>{hasDiary ? '从左边挑一篇日记翻开吧。' : '还没有写过日记。到了晚上她会自己写，也可以现在写一篇。'}</div>
            </div>
          ) : (
            <>
              <div className="ab-diary-reader-top">
                <div>
                  <div className="ab-diary-reader-date">{prettyDay(current.day)}</div>
                  <div className="ab-diary-reader-weekday">{weekdayOf(current.day)}</div>
                </div>
                <div className="ab-diary-reader-meta">
                  {current.mood ? (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                      <span className="ab-diary-dot" style={{ background: moodColor(current.mood) }} />
                      {current.mood}
                    </span>
                  ) : null}
                  <span>{current.chars || 0} 字</span>
                  {current.chats ? <span>从 {current.chats} 条聊天里取样</span> : null}
                </div>
                <div className="ab-diary-reader-nav">
                  <Btn small disabled={!newer} onClick={() => newer && readEntry(newer.file)}>
                    更新一篇
                  </Btn>
                  <Btn small disabled={!older} onClick={() => older && readEntry(older.file)}>
                    更早一篇
                  </Btn>
                </div>
              </div>

              {currentWishes.length ? (
                <div className="ab-diary-wishes">
                  {currentWishes.map((w: string, i: number) => (
                    <span key={i} className="ab-diary-wish">
                      ✦ {w}
                    </span>
                  ))}
                </div>
              ) : null}

              <div className="ab-diary-body">{current.body || '（这一篇是空白的）'}</div>
              <div className="ab-diary-foot">{current.file}</div>
            </>
          )}
        </div>
      </div>

      <div id="ab-diary-settings" className="ab-diary-settings-anchor">
      <Card
        title="日记设置"
        desc="修改后请点页面右上角出现的「保存设置」生效。日记只保存在本机，不会主动发到任何地方。"
      >
        <Row label="自动写日记" hint="每天到点后自己写一篇；关闭后仍然可以手动写。">
          {f.sw('ext.local-diary.on')}
        </Row>
        <Row label="每天什么时候写" hint="24 小时制，例如 23:30。">
          {f.text('ext.local-diary.at', { size: 'wide', placeholder: '23:30' })}
        </Row>
        <Row label="第二天早上补写" hint="第二天 07:00–09:00 发现昨天没写，会补一篇。">
          {f.sw('ext.local-diary.catchUp')}
        </Row>
        <Row label="日记保存文件夹" hint="留空使用插件数据目录下的 diary；也可以填一个绝对路径。">
          {f.text('ext.local-diary.dir', { size: 'wide', placeholder: '留空使用默认位置' })}
        </Row>
        <Row label="镜像到插件数据" hint="使用外部文件夹时，在插件数据目录里也保存一份副本。">
          {f.sw('ext.local-diary.mirror')}
        </Row>
        <Row label="聊天时带上最近日记" hint="只在和主人的私聊里，带入最近三篇日记的开头。">
          {f.sw('ext.local-diary.inject')}
        </Row>
        <Row label="最多读入多少条聊天" hint="20–2000 条；按一天里的时段均匀取样，优先保留主人私聊和主要群聊。">
          {f.num('ext.local-diary.maxRows', { min: 20, max: 2000, step: 10 })}
        </Row>
        <Row label="主要群聊 ID" hint="取样时优先保留这个群；留空则不指定。">
          {f.text('ext.local-diary.mainGroup', { size: 'wide', placeholder: '例如 123456789' })}
        </Row>
      </Card>
      </div>
    </div>
  )
}

export { Diary }
