import { describe, it, expect, vi } from 'vitest'

import { createPayHandler } from '../../src/commands/mcp.js'
import { UserError } from '../../src/core/errors.js'

const config = { walletAddress: 'https://w.example/a', keyId: 'k', privateKeyPath: '/keys/k.pem' }
const logger = { info() {}, warn() {}, error() {} } as any

function deferred<T = void>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const tick = () => new Promise((r) => setTimeout(r, 5))

describe('createPayHandler', () => {
  it('runs pay calls one at a time', async () => {
    const gates = [deferred(), deferred()]
    const started: number[] = []
    let i = 0
    const pay = vi.fn(async () => {
      const n = i++
      started.push(n)
      await gates[n].promise
      return { n } as any
    })
    const h = createPayHandler({ loadConfig: async () => config, createOpClient: async () => ({}) as any, pay, logger })
    const p1 = h('a', '1')
    const p2 = h('b', '1')
    await tick()
    expect(started).toEqual([0])
    gates[0].resolve()
    await p1
    await tick()
    expect(started).toEqual([0, 1])
    gates[1].resolve()
    await p2
  })

  it('a failed call does not block the next', async () => {
    const first = deferred()
    let n = 0
    const pay = vi.fn(async () => {
      if (n++ === 0) {
        await first.promise
        return {} as any
      }
      return { ok: true } as any
    })
    const h = createPayHandler({ loadConfig: async () => config, createOpClient: async () => ({}) as any, pay, logger })
    const p1 = h('a', '1')
    const p2 = h('b', '1')
    first.reject(new Error('x'))
    await expect(p1).rejects.toThrow('x')
    await expect(p2).resolves.toEqual({ ok: true })
  })

  it('maps client creation failure to UserError naming the key path', async () => {
    const h = createPayHandler({
      loadConfig: async () => config,
      createOpClient: async () => {
        throw new Error('ENOENT SECRET')
      },
      pay: vi.fn(),
      logger,
    })
    const p = h('a', '1')
    await expect(p).rejects.toThrow(UserError)
    await expect(p).rejects.toThrow(/\/keys\/k\.pem.*op-mcp setup/)
    await expect(p).rejects.not.toThrow(/SECRET/)
  })
})
