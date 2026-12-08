import { describe, it, expect, afterEach } from 'vitest'

import { interactHash, startConsentServer, type ConsentServer } from '../../src/core/consent.js'

describe('interactHash', () => {
  it('matches the known vector', () => {
    expect(interactHash('client-nonce', 'interact-nonce', 'ref-123', 'https://auth.example/')).toBe(
      't6Lye5v4wuxAUgOQ4q83cRdy6x/xZUTfSkD0ddBi/c0=',
    )
  })
})

describe('consent server', () => {
  let server: ConsentServer | undefined
  afterEach(async () => {
    await server?.close()
    server = undefined
  })
  const verify = (ref: string, hash: string) => ref === 'ref-123' && hash === 'good'

  it('listens on 127.0.0.1 with a /callback redirect uri', async () => {
    server = await startConsentServer()
    expect(server.redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/)
  })

  it('ignores 404 and bad hash, then resolves on a good callback', async () => {
    server = await startConsentServer()
    const p = server.waitForCallback({ timeoutMs: 5000, verify })
    const base = new URL(server.redirectUri).origin
    expect((await fetch(`${base}/favicon.ico`)).status).toBe(404)
    expect((await fetch(`${server.redirectUri}?interact_ref=ref-123&hash=bad`)).status).toBe(400)
    expect((await fetch(`${server.redirectUri}`)).status).toBe(400)
    const ok = await fetch(`${server.redirectUri}?interact_ref=ref-123&hash=good`)
    expect(ok.status).toBe(200)
    expect(await ok.text()).not.toContain('ref-123')
    await expect(p).resolves.toEqual({ interactRef: 'ref-123' })
  })

  it('rejects when the grant is rejected', async () => {
    server = await startConsentServer()
    const p = server.waitForCallback({ timeoutMs: 5000, verify })
    const assertion = expect(p).rejects.toThrow(/rejected/)
    const res = await fetch(`${server.redirectUri}?result=grant_rejected`)
    expect(res.status).toBe(200)
    await assertion
  })

  it('times out', async () => {
    server = await startConsentServer()
    await expect(server.waitForCallback({ timeoutMs: 50, verify })).rejects.toThrow(/Timed out/)
    await server.close()
    await server.close()
  })
})
