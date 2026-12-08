import { createHash } from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'

import { UserError } from './errors.js'

export function interactHash(
  clientNonce: string,
  interactNonce: string,
  interactRef: string,
  authServerUrl: string,
): string {
  return createHash('sha256')
    .update([clientNonce, interactNonce, interactRef, authServerUrl].join('\n'))
    .digest('base64')
}

export interface ConsentServer {
  redirectUri: string
  waitForCallback(opts: {
    timeoutMs: number
    verify: (interactRef: string, hash: string) => boolean
  }): Promise<{ interactRef: string }>
  close(): Promise<void>
}

function page(message: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>op-mcp</title></head><body><p>${message}</p></body></html>`
}

export async function startConsentServer(): Promise<ConsentServer> {
  type Handler = (url: URL) => { status: number; body: string }
  let handler: Handler | undefined

  const server = http.createServer((req, res) => {
    let result = { status: 404, body: 'Not found.' }
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (req.method === 'GET' && url.pathname === '/callback' && handler) {
        result = handler(url)
      }
    } catch {
      result = { status: 400, body: 'Bad request.' }
    }
    res.writeHead(result.status, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
    })
    res.end(page(result.body))
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const port = (server.address() as AddressInfo).port

  let closed: Promise<void> | undefined
  const close = (): Promise<void> => {
    closed ??= new Promise<void>((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    })
    return closed
  }

  return {
    redirectUri: `http://127.0.0.1:${port}/callback`,
    waitForCallback({ timeoutMs, verify }) {
      return new Promise((resolve, reject) => {
        let settled = false
        const timer = setTimeout(() => {
          settle(() =>
            reject(
              new UserError(
                `Timed out waiting for approval after ${Math.round(timeoutMs / 1000)} seconds.`,
              ),
            ),
          )
        }, timeoutMs)
        function settle(fn: () => void): void {
          if (settled) return
          settled = true
          clearTimeout(timer)
          fn()
        }
        handler = (url) => {
          if (settled) return { status: 400, body: 'Already handled.' }
          if (url.searchParams.get('result') === 'grant_rejected') {
            settle(() => reject(new UserError('The grant was rejected in the wallet.')))
            return { status: 200, body: 'Grant rejected. You can close this tab.' }
          }
          const interactRef = url.searchParams.get('interact_ref')
          const hash = url.searchParams.get('hash')
          if (!interactRef || !hash || !verify(interactRef, hash)) {
            return { status: 400, body: 'Invalid callback.' }
          }
          settle(() => resolve({ interactRef }))
          return {
            status: 200,
            body: 'Approved. You can close this tab and go back to the terminal.',
          }
        }
      })
    },
    close,
  }
}
