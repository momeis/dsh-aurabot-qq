import { useEffect, useState } from './react.ts'
import { get } from '../api/api.ts'

type Conversation = { id: string; kind: 'group' | 'channel' | 'private'; name: string }

export function useConversations(platform: string, botId = '', groupsOnly = false) {
  const [revision, reload] = useState(0)
  const query = platform && new URLSearchParams({ platform, botId, groupsOnly: groupsOnly ? '1' : '0' }).toString()
  const [directory, setDirectory] = useState(undefined as { query: string; rows: Conversation[]; message?: string } | undefined)
  useEffect(() => {
    if (!query) return
    let disposed = false
    setDirectory(undefined)
    get('/persona/targets?' + query).then(result => {
      if (!disposed) setDirectory({ query, rows: result.rows || [], message: result.message })
    }).catch(() => {
      if (!disposed) setDirectory({ query, rows: [], message: '读取会话失败，请重试。' })
    })
    return () => { disposed = true }
  }, [query, revision])
  const current = directory?.query === query ? directory : undefined
  return {
    rows: current?.rows || [],
    loading: Boolean(query && !current),
    message: current?.message,
    refresh: () => reload(n => n + 1),
  }
}
