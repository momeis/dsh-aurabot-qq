import type { PluginContext } from '../../../src/types/plugin/ctx.ts'

export const name = '群聊角色'
export const botScoped = false
export const description = '为机器人和群聊设置人格、模型及插件服务'

export function apply(ctx: PluginContext) {
  ctx.server.get('/group-roles/groups', async req => {
    const query = new URL(req.url, 'http://localhost').searchParams
    const bot = ctx.bots.get(query.get('botId') || '', query.get('platform') || '')
    if (!bot || bot.status !== 'online') return { ok: false, message: '机器人未连接' }
    try {
      const groups = await bot.getGuildList()
      return { ok: true, groups: groups.map(({ id, name }) => ({ id: String(id), name })) }
    } catch {
      return { ok: false, message: '无法获取群列表，请检查机器人连接后重试。' }
    }
  })
}
