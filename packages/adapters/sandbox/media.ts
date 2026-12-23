import { openSync, closeSync, fstatSync, readFileSync } from 'node:fs'
import { basename, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fromSatori, toSatoriBody } from '../../../src/core/message/satori/satori.ts'
import { mediaType } from '../../../src/core/message/media/inspect.ts'
export { mediaType }

const maxBytes = 50 * 1024 * 1024

type Store = (bytes: Buffer, mime: string, name: string) => Promise<string>

export async function archiveMedia(
  content: string,
  store: Store,
  origin: string,
  local = false,
  warn?: (message: string) => void,
) {
  if (!/<(?:img|image|audio|voice|video|file)\b/i.test(content)) return content
  const tree = fromSatori(content)
  async function visit(nodes: typeof tree) {
    const kept = []
    for (const node of nodes) {
      if (node.children) node.children = await visit(node.children)
      try {
        await prepare(node)
        kept.push(node)
      } catch (error) {
        if (!warn) throw error
        warn(`沙盒附件未发送（${node.type}）：${error.message}`)
      }
    }
    return kept
  }
  async function prepare(node: (typeof tree)[number]) {
    if (!['image', 'voice', 'video', 'file'].includes(node.type)) return
    const src = String(node.attrs.url || node.attrs.src || '')
    if (src.startsWith(origin + '/_sandbox/assets/')) {
      node.attrs.url = src.slice(origin.length)
      return
    }
    const name = String(node.attrs.name || node.attrs.title || '')
    const inline = /^(?:base64:\/\/|data:([^;,]*);base64,)/i.exec(src)
    let bytes: Buffer,
      mime: string,
      filename = name
    if (inline) {
      const payload = src.slice(inline[0].length)
      if (!payload.length || Buffer.byteLength(payload, 'base64') > maxBytes)
        throw Error('媒体为空或超过 50 MB')
      bytes = Buffer.from(payload, 'base64')
      mime = mediaType(bytes, inline[1], node.type)
    } else if (local && (/^file:/i.test(src) || isAbsolute(src))) {
      const path = /^file:/i.test(src) ? fileURLToPath(src) : src
      if (/^(?:\\\\|\/\/)/.test(path)) throw Error('仅支持本机媒体文件')
      const fd = openSync(path, 'r')
      try {
        const stat = fstatSync(fd)
        if (!stat.isFile() || stat.size > maxBytes) throw Error('媒体文件无效或超过 50 MB')
        bytes = readFileSync(fd)
      } finally {
        closeSync(fd)
      }
      mime = mediaType(bytes, '', node.type)
      if (mime === 'application/octet-stream' && node.type !== 'file')
        throw Error('本机文件未识别为图片、音频或视频')
      filename ||= basename(path)
    } else return
    node.attrs.url = await store(
      bytes,
      mime,
      filename || { image: '图片', voice: '语音', video: '视频', file: '文件' }[node.type],
    )
  }
  return toSatoriBody(await visit(tree))
}
