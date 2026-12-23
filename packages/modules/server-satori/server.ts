import type { SatoriRoutes } from '../../adapters/sandbox/server.ts'
import { timingSafeEqual } from 'node:crypto'
import { WebSocketServer, WebSocket } from 'ws'
import type { PluginContext } from '../../../src/types/plugin/ctx.ts'
import { ApiError, createGateway } from './gateway.ts'

export interface ServerOptions {
  token: string
  writable?: boolean
  outgoing?: boolean
}

const limit = 1024 * 1024
const path = /^\/satori\/v1\/([a-z_.-]+)$/

export async function startServer(ctx: PluginContext, config: ServerOptions) {
  const options = { token: config.token, writable: config.writable === true, outgoing: config.outgoing === true }
  if (typeof options.token !== 'string' || !/^[!-~]{16,256}$/.test(options.token || '')) throw Error('请设置 16 到 256 位可见 ASCII 字符的 Satori 访问令牌')
  const host = ctx.require<{
    endpoint(): Promise<string>
    mount(routes: SatoriRoutes): () => void
  }>('sandbox-satori')
  const endpoint = await host.endpoint()
  ctx.signal?.throwIfAborted()
  let closed = false
  const secret = Buffer.from(options.token)
  const authorized = (value: unknown) => {
    if (typeof value !== 'string') return false
    const bytes = Buffer.from(value)
    return bytes.length === secret.length && timingSafeEqual(secret, bytes)
  }
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 4096, perMessageDeflate: false })
  const peers = new Map<WebSocket, { ready: boolean; deadline: number }>()
  const history: { sn: number; json: string; bytes: number }[] = []
  let sn = Date.now()
  let used = 0
  function send(socket: WebSocket, json: string) {
    if (socket.readyState !== WebSocket.OPEN) return
    if (socket.bufferedAmount > 4 * limit) return socket.terminate()
    socket.send(json)
  }
  const gateway = createGateway(ctx, options, (event, replay) => {
    const json = JSON.stringify({ op: 0, body: { ...event, sn: ++sn } })
    if (replay) {
      const bytes = Buffer.byteLength(json)
      if (bytes <= limit) {
        history.push({ sn, json, bytes })
        used += bytes
        while (history.length > 256 || used > 2 * limit) used -= history.shift()!.bytes
      }
    }
    for (const [socket, peer] of peers) if (peer.ready) send(socket, json)
  })
  const request: SatoriRoutes['request'] = async (req, res) => {
    function respond(status: number, body: unknown) {
      const json = JSON.stringify(body)
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      res.end(json)
    }
    try {
      const route = path.exec(req.url || '')?.[1]
      if (!route) throw new ApiError(404, '地址无效')
      if (req.method !== 'POST') throw new ApiError(405, '请使用 POST')
      if (!authorized(req.headers.authorization?.match(/^Bearer (.+)$/i)?.[1])) throw new ApiError(401, '鉴权失败')
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of req) {
        size += chunk.length
        if (size > limit) throw new ApiError(413, '请求过大')
        chunks.push(chunk)
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError(400, '参数格式错误')
      if (closed) throw new ApiError(503, '服务已停用')
      const result = await gateway.call(route, String(req.headers['satori-platform'] || ''),
        String(req.headers['satori-user-id'] || ''), body)
      respond(200, result)
    } catch (error) {
      if (error instanceof ApiError) respond(error.status, { message: error.message })
      else if (error instanceof SyntaxError) respond(400, { message: 'JSON 无效' })
      else if (error?.name === 'UnsupportedApiError') respond(404, { message: '适配器不支持此 API' })
      else respond(500, { message: '机器人操作失败' })
    }
  }
  const upgrade: SatoriRoutes['upgrade'] = (req, stream, head) => {
    if (path.exec(req.url || '')?.[1] !== 'events' || peers.size >= 64) return stream.destroy()
    sockets.handleUpgrade(req, stream, head, socket => {
      const peer = { ready: false, deadline: Date.now() + 10000 }
      peers.set(socket, peer)
      socket.on('close', () => peers.delete(socket))
      socket.on('error', () => socket.terminate())
      socket.on('message', data => {
        try {
          const { op, body } = JSON.parse(data.toString())
          if (!peer.ready) {
            if (op !== 3 || Date.now() > peer.deadline || !authorized(body?.token))
              return socket.close(4003, 'Unauthorized')
            peer.ready = true
            peer.deadline = Date.now() + 35000
            send(socket, JSON.stringify({ op: 4, body: gateway.meta() }))
            if (Number.isSafeInteger(body.sn) && body.sn >= 0)
              for (const item of history) if (item.sn > body.sn) send(socket, item.json)
          } else if (op === 1) {
            peer.deadline = Date.now() + 35000
            send(socket, '{"op":2}')
          } else socket.close(4000, 'Invalid opcode')
        } catch {
          socket.close(4000, 'Invalid frame')
        }
      })
    })
  }
  const unmount = host.mount({ request, upgrade })
  ctx.on('dispose', () => {
    closed = true
    unmount()
    for (const socket of peers.keys()) socket.terminate()
    peers.clear()
    history.length = 0
    sockets.close()
  })
  ctx.setInterval(() => {
    for (const [socket, peer] of peers) if (peer.deadline <= Date.now()) socket.terminate()
  }, 1000)
  return { endpoint }
}
