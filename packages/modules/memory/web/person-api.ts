import React from '../../../../client/core/ui/react.ts'
import { get, getCached, post } from '../../../../client/core/api/api.ts'

export const MemoryAccounts = React.createContext({ bots: [], current: '', overview: false })
export const PersonBot = React.createContext(null)

export function usePersonApi() {
  const bot = React.useContext(PersonBot)
  if (!bot) return { get, getCached, post }
  const query = new URLSearchParams({ platform: bot.platform, botId: bot.botId })
  const scoped = (path: string) => path + (path.includes('?') ? '&' : '?') + query
  return {
    get: (path: string) => get(scoped(path)),
    getCached: (path: string) => getCached(scoped(path)),
    post: (path: string, body?) => post(scoped(path), body),
  }
}
