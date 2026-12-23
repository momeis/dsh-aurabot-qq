import { legacyOneBot } from '../config/state/onebot.ts'

const officialPublishers = new Set(['shangxueink', 'aureth-labs'])
const builtins = new Set(
  'logger database-sqlite database http browser bilibili ffmpeg outbound-filter llm persona chat stickers gallery voice asr mood memory chat-tools owner-commands imagegen purpose meme-wiki module-wish autotelic song video gif-to-grid image-recovery see-now sandbox adapter-sandbox adapter-bilibili adapter-iirose adapter-yunhu adapter-satori adapter-onebot adapter-onebot-notrainmeow adapter-qq-official market outbound-policy'.split(
    ' ',
  ),
)
export function isBuiltinPluginId(id: string) {
  return builtins.has(
    String(id || '')
      .trim()
      .toLowerCase(),
  )
}
const segment = /^[a-z0-9][a-z0-9._-]*$/i
export function publisherScope(owner: string) {
  return '@' + (officialPublishers.has(owner) ? 'aurabot-plugin' : owner)
}
export class InvalidPluginPackage extends Error {}

export function pluginPackage(id: string) {
  const parts = id.replace(/^@/, '').split('/')
  if (
    !parts.length ||
    parts.length > 2 ||
    parts.some(
      (p) =>
        !segment.test(p) ||
        p.endsWith('.') ||
        /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p),
    )
  )
    throw new InvalidPluginPackage('无效的插件包名：' + id)

  if (parts.length === 1 && parts[0] === legacyOneBot) return '@aurabot-plugin/' + legacyOneBot
  if (parts.length === 1)
    return (builtins.has(parts[0]) ? '@aurabot-plugin/' : '@local/') + parts[0]
  const [owner, name] = parts
  return publisherScope(owner) + '/' + name
}
