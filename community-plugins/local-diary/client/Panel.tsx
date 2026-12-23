/// <reference path="./panel.d.ts" />
import React from 'react'
import styles from './panel.css'

const { useEffect, useMemo, useState } = React

type DiaryItem = {
  day?: string
  file: string
  chars?: number
  mood?: string
  wish?: string
  wishes?: string[]
  summary?: string
  chats?: number
}

type Status = {
  ok?: boolean
  message?: string
  warning?: string
  items?: DiaryItem[]
  folder?: string
  next?: string
  last?: string
  running?: boolean
}

type DiaryEntry = DiaryItem & {
  body?: string
  meta?: Record<string, string>
}

type Props = {
  running: boolean
  settings?: Record<string, unknown>
  draftSettings?: Record<string, unknown>
  setSettings?: (...args: unknown[]) => void
  save?: (...args: unknown[]) => Promise<unknown>
  toast?: (message: string) => void
}

declare const call: (path: string, body?: Record<string, unknown>) => Promise<any>

const moodColors: [string, string][] = [
  ['开心', '#d59a45'], ['高兴', '#d59a45'], ['兴奋', '#db718d'], ['期待', '#c9a747'],
  ['温暖', '#d47d69'], ['亲近', '#d47d69'], ['安心', '#659d88'], ['平静', '#659d88'],
  ['害羞', '#d58ea5'], ['低落', '#7183a5'], ['难过', '#7183a5'], ['疲惫', '#8a7ca5'],
  ['烦躁', '#c66a4f'], ['生气', '#c66a4f'],
]

function moodColor(mood?: string) {
  const value = String(mood || '')
  return moodColors.find(([name]) => value.includes(name))?.[1] || '#ad9876'
}

function prettyDay(day?: string) {
  const match = String(day || '').match(/^(\d{4})-(\d{2})-(\d{2})/)
  return match ? `${match[1]}年${Number(match[2])}月${Number(match[3])}日` : day || ''
}

function wishesOf(entry: DiaryEntry | null): string[] {
  if (!entry) return []
  if (Array.isArray(entry.wishes) && entry.wishes.length) return entry.wishes
  const raw = entry.meta?.wishes
  if (raw) {
    try {
      const parsed: unknown = JSON.parse(raw)
      if (Array.isArray(parsed)) return parsed.map(String)
    } catch { /* Older diary files may contain plain text metadata. */ }
  }
  if (entry.meta?.wish) return entry.meta.wish.split(/[；;\n]/).filter(Boolean)
  return entry.wish ? [entry.wish] : []
}

export default function Panel({ running, toast }: Props) {
  const [status, setStatus] = useState<Status | null>(null)
  const [entry, setEntry] = useState<DiaryEntry | null>(null)
  const [selected, setSelected] = useState('')
  const [busy, setBusy] = useState('')
  const [search, setSearch] = useState('')
  const [month, setMonth] = useState('all')

  const loadStatus = async (prefer = '') => {
    try {
      const result = await call('/status') as Status
      if (!result?.ok) {
        toast?.(result?.message || '日记加载失败')
        return
      }
      setStatus(result)
      const items = result.items || []
      const file = prefer && items.some((item) => item.file === prefer) ? prefer : items[0]?.file || ''
      setSelected(file)
      if (!file) {
        setEntry(null)
        return
      }
      const detail = await call('/read', { file })
      setEntry(detail?.ok ? detail as DiaryEntry : null)
    } catch (error) {
      toast?.(error instanceof Error ? error.message : String(error))
    }
  }

  useEffect(() => {
    if (running) void loadStatus()
  }, [running])

  const items = status?.items || []
  const months = useMemo(() => [...new Set(items.map((item) => String(item.day || '').slice(0, 7)).filter(Boolean))].sort().reverse(), [items])
  const shown = useMemo(() => {
    const keyword = search.trim().toLocaleLowerCase()
    return items.filter((item) => {
      if (month !== 'all' && !String(item.day || '').startsWith(month)) return false
      return !keyword || `${item.day || ''} ${item.mood || ''} ${item.summary || ''} ${item.wish || ''}`.toLocaleLowerCase().includes(keyword)
    })
  }, [items, month, search])
  const current = entry?.file === selected ? entry : null
  const wishes = wishesOf(current)

  const readEntry = async (file: string) => {
    setSelected(file)
    setEntry(null)
    try {
      const result = await call('/read', { file })
      if (result?.ok) setEntry(result as DiaryEntry)
      else toast?.(result?.message || '读取日记失败')
    } catch (error) {
      toast?.(error instanceof Error ? error.message : String(error))
    }
  }

  const run = async () => {
    if (busy) return
    setBusy('run')
    try {
      const result = await call('/run', {})
      toast?.(result?.message || (result?.ok ? '写好了。' : '这次没写成。'))
      await loadStatus(result?.file || selected)
    } catch (error) {
      toast?.(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy('')
    }
  }

  const rescan = async () => {
    if (busy) return
    setBusy('rescan')
    try {
      const result = await call('/rescan', {})
      toast?.(result?.message || '重新扫描完成')
      await loadStatus(selected)
    } catch (error) {
      toast?.(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy('')
    }
  }

  const groups = useMemo(() => {
    const grouped = new Map<string, DiaryItem[]>()
    for (const item of shown) {
      const key = String(item.day || '').slice(0, 7) || '未知月份'
      grouped.set(key, [...(grouped.get(key) || []), item])
    }
    return [...grouped.entries()]
  }, [shown])

  return (
    <div className="ld-panel">
      <style>{styles}</style>
      <header className="ld-header">
        <div>
          <p className="ld-eyebrow">AURABOT · PRIVATE JOURNAL</p>
          <h2>私人日记</h2>
          <p className="ld-subtitle">每天留下一点只属于自己的心里话。</p>
        </div>
        <div className="ld-actions">
          <button className="ld-button ld-primary" type="button" disabled={!running || !status || Boolean(status.warning || status.running || busy)} onClick={() => void run()}>
            {busy === 'run' || status?.running ? '正在写…' : '现在写一篇'}
          </button>
          <button className="ld-button" type="button" disabled={!running || !status || Boolean(status.warning || status.running || busy)} onClick={() => void rescan()}>
            {busy === 'rescan' ? '扫描中…' : '重新扫描'}
          </button>
        </div>
      </header>

      <div className="ld-status" aria-live="polite">
        {!running ? '启用插件后可打开日记本。' : status?.warning || (status ? <>{items.length} 篇日记{status.folder ? ` · ${status.folder}` : ''}{status.next ? ` · 下一篇 ${status.next}` : ''}</> : '正在翻开日记本…')}
      </div>

      <main className="ld-layout">
        <section className="ld-index" aria-label="日记列表">
          <div className="ld-index-heading">
            <div><h3>日记本</h3><span>{shown.length} 篇</span></div>
            <div className="ld-filters">
              <input aria-label="搜索日记" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="搜日期、心情或内容" />
              {months.length > 1 && <select aria-label="按月份筛选" value={month} onChange={(event) => setMonth(event.target.value)}>
                <option value="all">全部月份</option>{months.map((value) => <option key={value} value={value}>{value}</option>)}
              </select>}
            </div>
          </div>
          <div className="ld-list">
            {!status ? <p className="ld-empty">正在加载…</p> : !shown.length ? <p className="ld-empty">{items.length ? '没有符合条件的日记。' : '还没有写过日记。'}</p> : groups.map(([label, group]) => (
              <div key={label}>
                <p className="ld-month">{label}</p>
                {group.map((item) => <button key={item.file} type="button" className={`ld-item${item.file === selected ? ' is-selected' : ''}`} onClick={() => void readEntry(item.file)}>
                  <span className="ld-item-top"><i style={{ background: moodColor(item.mood) }} />{String(item.day || '').slice(5) || item.day}{item.mood && <span className="ld-mood">{item.mood}</span>}</span>
                  <span className="ld-summary">{item.summary || '（没有摘要）'}</span>
                </button>)}
              </div>
            ))}
          </div>
        </section>

        <article className="ld-reader">
          {!current ? <div className="ld-empty ld-reader-empty">{items.length ? '从左边挑一篇日记翻开吧。' : status ? '还没有日记。你可以现在写一篇。' : '正在读取…'}</div> : <>
            <div className="ld-entry-head">
              <div><h3>{prettyDay(current.day)}</h3><p>{current.mood || '今天的心情'} · {current.chars || 0} 字{current.chats ? ` · 取样 ${current.chats} 条聊天` : ''}</p></div>
            </div>
            {wishes.length > 0 && <div className="ld-wishes">{wishes.map((wish, index) => <span key={`${index}-${wish}`}>✦ {wish}</span>)}</div>}
            <div className="ld-body">{current.body || '（这一篇是空白的）'}</div>
            <div className="ld-file">日记文件 · {current.file}</div>
          </>}
        </article>
      </main>
      <p className="ld-footnote">日记设置由插件配置面板管理，修改配置后请使用页面的保存设置。</p>
    </div>
  )
}
