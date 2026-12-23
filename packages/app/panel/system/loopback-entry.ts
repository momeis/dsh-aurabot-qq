import { createServer } from 'node:http'
import { isIP } from 'node:net'
import { networkInterfaces } from 'node:os'

export function loopbackEntry(host: string, port: number, protocol: string) {
  const target = new URL(
    protocol + '//' + (isIP(host) === 6 ? '[' + host + ']' : host) + ':' + port,
  )
  const server = createServer((req, res) => {
    res.setHeader('Connection', 'close')
    const local = Object.values(networkInterfaces()).some((list) =>
      list?.some((ip) => ip.address === host),
    )
    if (
      !['127.0.0.1:' + port, 'localhost:' + port].includes(req.headers.host || '') ||
      !['GET', 'HEAD'].includes(req.method || '') ||
      !req.url?.startsWith('/') ||
      req.url.startsWith('//')
    ) {
      res.writeHead(403)
      res.end()
      return
    }
    if (!local) {
      res.writeHead(503, {
        'Cache-Control': 'no-store',
        'Content-Type': 'text/plain; charset=utf-8',
      })
      res.end('DSH 所在网卡已断开，请检查宿主网络。')
      return
    }
    const url = new URL(req.url, 'http://127.0.0.1')
    if (url.pathname !== '/' && url.pathname !== '/aurabot/login') {
      res.writeHead(404)
      res.end()
      return
    }
    let location = target.origin + '/?aurabotTab=overview'

    if (url.pathname === '/' && url.searchParams.has('token'))
      location = target.origin + '/' + url.search
    res.writeHead(302, {
      Location: location,
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    })
    res.end()
  })
  server.listen({ host: '127.0.0.1', port, exclusive: true })
  return server
}
