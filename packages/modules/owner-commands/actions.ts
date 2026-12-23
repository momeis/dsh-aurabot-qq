import type { SessionLike as Session } from '../../../src/types/core/session.ts'
import type { CommandInfo } from '../../../src/types/plugin/pipeline.ts'
import * as ownerPolicy from '../../../src/core/module/owner-policy.ts'
import {
  accountSettings,
  privateContacts,
  proactiveAccountKey,
} from '../../../src/chat/proactive-settings.ts'
import { runEffortCommand } from './effort.ts'
const { chatSettingsKey, roomSettings, targetOfRoom, policyFor } = ownerPolicy

export interface ChatRef {
  kind: 'private' | 'group'
  chatId: string
  groupId: string
  userId: string
  platform: string
  botId: string
  messageId?: string
  guildId?: string
  channelId?: string
  selfId?: string
  nickname?: string
}

export interface CommandEnv {
  getConfig(): any
  setConfig(next: any): void
  mutes: ReturnType<typeof ownerPolicy.createMutes>
  chat: {
    stats(): { received?: number; sent?: number }
    resetChat(room: string): unknown
    joinTopic(room: string): unknown
    leaveTopic(room: string): unknown
    modelFor(chat: unknown): any
  }
  mood?: { label(): string; nudge?(delta: number, reason: string): void } | null
  memory?:
    | {
        add(item: Record<string, unknown>): { ok: boolean; message?: string }
        prepareHandoff?: (chatId: string) => Promise<unknown> | unknown
      }
    | null
  bot(): Session['bot']
  commands(): CommandInfo[]
  ownerStillCurrent(): boolean
  reasoningFor(provider: string, model: string): Promise<any>
  log?: { warn(...args: unknown[]): void }
}

export interface BuiltinCommand {
  name: string
  description: string
}

export const BUILTIN: BuiltinCommand[] = [
  { name: 'help', description: '看这份命令列表' },
  { name: 'inspect', description: '查看当前消息、频道、群组及账号标识' },
  { name: 'state', description: '看她现在的状态' },
  { name: 'mood', description: '看她现在的心情' },
]

export async function runBuiltin(
  name: string,
  arg: string,
  chat: ChatRef,
  env: CommandEnv,
): Promise<string> {
  const { getConfig, setConfig, mutes, mood, memory } = env
  const cfg = getConfig()
  const inGroup = chat.kind === 'group'
  const here = inGroup ? '这个群' : '这里'
  const target = targetOfRoom(chat.chatId)
  const key = target ? chatSettingsKey(target) : ''
  const deps = {
    ...env,
    getConfig,
    setConfig,
    bot: env.bot,
    extraCommands: env.commands(),
    hub: env.chat,
    ownerStillCurrent: env.ownerStillCurrent,
  }
  switch (name) {
    case 'inspect':
      return [
        ['平台名', chat.platform],
        ['消息 ID', chat.messageId],
        ['频道 ID', chat.channelId],
        ['群组 ID', chat.guildId],
        ['用户 ID', chat.userId],
        ['自身 ID', chat.selfId],
      ]
        .map(([label, value]) => label + '：' + (value || '无'))
        .join('\n')
    case 'help':
      return (
        '你可以用的命令：\n' +
        env
          .commands()
          .map(
            (c) =>
              `/${c.name}${
                c.aliases.some((a) => /[一-龥]/.test(a))
                  ? '（' +
                    c.aliases
                      .filter((a) => /[一-龥]/.test(a))
                      .map((a) => '/' + a)
                      .join(' ') +
                    '）'
                  : ''
              }  ${c.description}`,
          )
          .join('\n')
      )
    case 'silent': {
      const minutes = Math.max(0, Math.min(7 * 24 * 60, Number.parseInt(arg, 10) || 0))
      mutes.set(chat.chatId, minutes)
      mood?.nudge?.(-6, '主人让她闭嘴')
      if (inGroup) env.chat.leaveTopic(chat.chatId)
      return minutes
        ? `好，我在${here}安静 ${minutes} 分钟`
        : `好，我在${here}先不说话了，你再叫我就回来`
    }
    case 'active':
      mutes.clear(chat.chatId)
      mood?.nudge?.(4, '主人让她回来说话')
      if (inGroup) env.chat.joinTopic(chat.chatId)
      return inGroup ? '我回来啦' : '在呢'
    case 'quiet':
      if (!inGroup) return '这个命令要在群里用'
      mutes.setPace(chat.chatId, 'quiet')
      return '好，这个群里没人叫我我就不插话'
    case 'chatty':
      if (!inGroup) return '这个命令要在群里用'
      mutes.setPace(chat.chatId, 'chatty')
      return '好耶，那我在这个群多说两句'
    case 'normal':
      if (!inGroup) return '这个命令要在群里用'
      mutes.clear(chat.chatId)
      return '好，按平常的样子来'
    case 'speak': {
      const [verb = '', target = ''] = String(arg || '').split(/\s+/)
      const account = { platform: chat.platform, botId: chat.botId, selfId: env.bot().selfId }
      if (!account.selfId) return '机器人尚未连接。'
      const key = proactiveAccountKey(account)
      const accounts = cfg.speakUp.accounts || {}
      const list = accountSettings(cfg, account).allow
      const save = (allow: string[]) =>
        setConfig({
          ...cfg,
          speakUp: {
            ...cfg.speakUp,
            accounts: { ...accounts, [key]: { ...accounts[key], allow } },
          },
        })
      if (!verb)
        return list.length
          ? `主动搭话名单：${list.join('、')}`
          : '主动搭话名单是空的，可以让我添加私聊白名单中的人'
      const id = target.trim()
      if (!id || !/^(add|加|添加|del|rm|删|删除|移除)$/.test(verb))
        return '请提供用户 ID 和添加或移除操作'
      if (/^(add|加|添加)$/.test(verb)) {
        if (list.includes(id)) return `${id} 已经在名单里了`
        if (!privateContacts(cfg.inboundAccess, account).includes(id))
          return '请先在控制台的私聊白名单添加此账号。'
        save([...list, id])
        return `好，以后也会主动找 ${id}`
      }
      if (!list.includes(id)) return `${id} 不在名单里`
      save(list.filter((x) => x !== id))
      return `好，不再主动找 ${id} 了`
    }
    case 'state': {
      const stats = env.chat.stats() || {}
      const until = mutes.until(chat.chatId)
      const lines = [
        `总开关：${cfg.enabled ? '开' : '关'}`,
        ...(mood ? [`心情：${mood.label()}`] : []),
        `今天：收到 ${stats.received || 0} 条，发出 ${stats.sent || 0} 条`,
        `${here}：${until === undefined ? '正常说话' : until === 0 ? '闭嘴中' : '闭嘴到 ' + new Date(until).toLocaleTimeString().slice(0, 5)}`,
      ]
      if (inGroup) {
        const group = roomSettings(cfg, key).group
        const policy = policyFor(group, group.overrides, chat.groupId)
        const proactive = policy.proactiveEnabled !== false && policy.interjectChance > 0
        const engaged =
          typeof policy.engagedEnabled === 'boolean'
            ? policy.engagedEnabled
            : policy.interjectChance > 0
        lines.push(`主动加入话题：${proactive ? '开' : '关'}；窗口内接话：${engaged ? '开' : '关'}`)
      }
      return lines.join('\n')
    }
    case 'effort':
      return runEffortCommand(arg, chat, { ...deps, canChange: env.ownerStillCurrent })
    case 'mood':
      return mood ? `现在${mood.label()}` : '心情模块关着'
    case 'remember': {
      if (!memory) return '记忆模块关着'
      if (!arg) return '要我记住什么呀？请提供内容'
      const result = await memory.add({
        text: arg,
        aboutName: cfg.ownerName || '主人',
        about: chat.userId,
        importance: 0.8,
        source: 'panel',
        chatId: chat.chatId,
      })
      if (result.ok) return '记住了'
      env.log?.warn('记忆命令失败：', result.message)
      return '这次记忆保存未确认，请先在记忆面板查看；详细原因请主人查看本机日志。'
    }
    case 'reset':
      try {
        await env.memory?.prepareHandoff?.(chat.chatId)
      } catch {}
      env.chat.resetChat(chat.chatId)
      return '好，我们重新开始'
    default:
      return ''
  }
}
