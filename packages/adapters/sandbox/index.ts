import LocalWebSocket from 'ws'
import { join } from 'node:path'
import { registeredThemes } from '../../../src/core/config/plugin-themes.ts'
import type { PluginContext } from '../../../src/types/plugin/ctx.ts'
import type { AdapterHandle } from '../../../src/types/adapter/adapter.ts'
import type { ReplyElements } from '../../../src/types/adapter/bot.ts'
import { Session } from '../../../src/core/pipeline/session.ts'
import { pluginDataDir } from '../../../src/core/store/index.ts'
import { satoriAdapter } from '../satori/src/index.ts'
import { createSandboxServer, type SandboxServerOptions } from './server.ts'

export { Config, Config as config } from './config.ts'
import { icon } from './client.ts'

export const inject = ['database']
export const name = 'adapter-sandbox'
export const kind = 'adapter'
export const usage = '在 **收纳箱** 打开 **聊天沙盒** 后发送一条消息，即可在本机测试指令、插件和 AI 回复。'
export const version = '1.0.0'
export const description = '通过本地 Satori 连接测试指令、插件与 AI 对话'
export const reloadOnConfig = true

const replyElements = {
  'sandbox:markdown': {
    description: '在聊天沙盒中发送排版后的标题、列表、表格或代码。',
    body: '填写 Markdown 原文，段落和代码围栏使用真实换行。语音、视频等附件作为同一条消息的兄弟元素放在块外。',
    example:
      '<message><sandbox:markdown>## 今日安排\n\n- 读书\n- 散步</sandbox:markdown></message>',
  },
} satisfies ReplyElements

export function sandboxAdapter(
  prepareMedia: (content: string) => Promise<string>,
  readAsset?: (url: string, limit: number) => Promise<Buffer | undefined>,
) {
  const satori = satoriAdapter(
    prepareMedia,
    LocalWebSocket as unknown as typeof WebSocket,
    replyElements,
    ['text', 'at', 'br', 'image', 'voice', 'video', 'file', 'quote'],
  )
  return {
    ...satori,
    async connect(...args: Parameters<typeof satori.connect>) {
      return Object.assign(await satori.connect(...args), { readAsset })
    },
    name: '聊天沙盒',
    platform: 'sandbox',
    resolvePlatform: () => 'sandbox',
  }
}

export function apply(
  ctx: PluginContext,
  settings: SandboxServerOptions & { autoConnect: boolean },
) {
  const platform = 'sandbox'
  const server = createSandboxServer({
    ...settings,
    themes: () => registeredThemes(ctx.services),

    database: join(pluginDataDir('sandbox'), 'chat.sqlite'),
    storage: ctx.database,
    storeScope: 'sandbox',
    platform,
    defaultUserId: 'admin',
    defaultUserName: 'Admin',
    commands(actor) {
      const bot = adapter?.bot
      if (!bot) return []
      const scope = { platform, botId: bot.id }
      const permissions = ctx.services.get('session-authority')
      if (!permissions?.accepts(scope, actor)) return []
      const authority = permissions.read(scope, actor)
      if (!authority) return []
      const session = new Session({ ...actor, bot, content: '', authority })
      return ctx
        .commands(session)
        .flatMap(({ name, aliases, description }) =>
          [...new Set([name, ...(aliases || [])])].map((name) => ({ name, description })),
        )
    },
    publish: (listener) =>
      ctx.page({
        path: '/sandbox',
        name: '聊天沙盒',
        icon,
        order: 40,
        localOnly: true,
        createServer: () => listener,
      }),
    host: '127.0.0.1',
    log: (message) => ctx.logger.info(message),
    warn: (message) => ctx.logger.warn(message),
  })
  let adapter: AdapterHandle | undefined
  let disposed = false
  let error = ''
  async function start() {
    await server.start()
    if (disposed) return
    if (!settings.autoConnect) return
    adapter = await ctx.adapter(sandboxAdapter(server.prepareMedia, server.readAsset), {
      endpoint: server.url,
      token: settings.token,
      platform,
    })
    if (disposed) await adapter.dispose()
  }

  const ready = start().catch((cause) => {
    if (disposed) return
    error = cause instanceof Error ? cause.message : String(cause)
    ctx.logger.warn('沙盒启动失败', error)
  })
  ctx.provide?.('sandbox-satori', {
    async endpoint() {
      await ready
      if (disposed || !server.running) throw Error(error || '聊天沙盒未启动')
      return server.url + '/satori/v1'
    },
    mount: server.mountSatori,
  })
  ctx.server.get('/sandbox/status', () => ({
    ok: !error,
    error,
    running: server.running,
    url: server.url,
    endpoint: server.url,
    platform,
    connected: adapter?.bot.status === 'online',
    botId: adapter?.bot.id,
  }))
  return {
    server,
    ready,
    async dispose() {
      disposed = true
      await Promise.all([server.close(), adapter?.dispose(), ready])
    },
  }
}
