import { Schema } from '../../../src/core/config/shape/schema.ts'
import type { PluginContext } from '../../../src/types/plugin/ctx.ts'
import { startServer, type ServerOptions } from './server.ts'

export const name = 'Satori 服务端'
export const inject = ['sandbox-satori']
export const kind = 'service'
export const reloadOnConfig = true
export const botScoped = false
export const filter = false
export const description = '让其他 Satori 应用接入当前实例的机器人'
export const usage = '与聊天沙盒共用本机端口，重启后请核对接入地址。令牌可读取所有已接入账号的消息，请只交给可信应用。跨主机连接请使用受保护的 HTTPS 反向代理。不要把本实例的 Satori 适配器连接回这里。'

export const config = Schema.object({
  token: Schema.string().role('secret').required().description('访问令牌，至少 16 位，建议使用随机生成的长令牌'),
  writable: Schema.boolean().default(false).description('允许接入方以机器人身份发消息'),
  outgoing: Schema.boolean().default(false).description('同时上报机器人已发送的消息'),
})

export async function apply(ctx: PluginContext, options: ServerOptions) {
  const server = await startServer(ctx, options)
  ctx.logger.info('Satori 服务端已启动', server.endpoint)
}
