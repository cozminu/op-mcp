import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import { join } from 'node:path'
import { pino } from 'pino'

import { buildInterval, formatGrantSummary, runGrant, type GrantDeps } from '../../src/commands/grant.js'
import { interactHash, type ConsentServer } from '../../src/core/consent.js'
import { UserError } from '../../src/core/errors.js'
import { loadGrant, saveGrant, type StoredGrant } from '../../src/core/grant-store.js'
import type { OpClient } from '../../src/core/op-client.js'
import { paths } from '../../src/core/paths.js'

const AUTH = 'https://auth.example'
const NOW = new Date('2026-12-08T00:00:00.000Z')

const oldGrant: StoredGrant = {
  walletAddress: 'https://wallet.example/alice',
  accessToken: 'old-at',
  manageUrl: 'https://auth.example/token/old',
  expiresAt: null,
  continueUri: 'https://auth.example/continue/old',
  continueToken: 'old-ct',
  limit: { value: '100', assetCode: 'USD', assetScale: 2 },
  interval: null,
  createdAt: NOW.toISOString(),
}

describe('buildInterval', () => {
  it.each(['P1W', 'P1D', 'PT12H', 'P1M', 'P1DT12H'])('accepts %s', (d) => {
    expect(buildInterval(d, NOW)).toBe(`R/2026-12-08T00:00:00.000Z/${d}`)
  })
  it.each(['P', 'PT', '1W', 'week', '', 'P1DT'])('rejects %s', (d) => {
    expect(() => buildInterval(d, NOW)).toThrow(UserError)
  })
})

describe('buildInterval with --for', () => {
  it('bounds to whole intervals', () => {
    expect(buildInterval('P1D', NOW, 'P365D')).toBe('R364/2026-12-08T00:00:00.000Z/P1D')
  })
  it('one interval is R0', () => {
    expect(buildInterval('P1W', NOW, 'P1W')).toBe('R0/2026-12-08T00:00:00.000Z/P1W')
  })
  it('rounds down', () => {
    expect(buildInterval('P1W', NOW, 'P1M')).toBe('R3/2026-12-08T00:00:00.000Z/P1W')
  })
  it('rejects invalid --for', () => {
    expect(() => buildInterval('P1D', NOW, '365 days')).toThrow(UserError)
  })
  it('rejects --for past the end of the calendar instead of hanging', () => {
    expect(() => buildInterval('P1D', NOW, 'P300000Y')).toThrow(/too long/)
  })
  it('rejects --for shorter than one interval', () => {
    expect(() => buildInterval('P1W', NOW, 'P3D')).toThrow(/shorter than one interval/)
  })
})

describe('runGrant', () => {
  const saved = process.env.OP_MCP_HOME
  let tmp: string
  let printed: string[]
  let requestArgs: any
  let cancel: ReturnType<typeof vi.fn>
  let continueFn: ReturnType<typeof vi.fn>
  let server: ConsentServer
  let closed: boolean
  let startSpy: ReturnType<typeof vi.fn>
  let opened: string[]
  let rejectConsent: boolean

  beforeEach(async () => {
    tmp = await mkdtemp(join(os.tmpdir(), 'op-mcp-test-'))
    process.env.OP_MCP_HOME = join(tmp, 'home')
    printed = []
    opened = []
    closed = false
    rejectConsent = false
    cancel = vi.fn(async () => {})
    continueFn = vi.fn(async () => ({
      access_token: { value: 'new-at', manage: 'https://auth.example/token/new', expires_in: 600 },
      continue: { uri: 'https://auth.example/continue/new', access_token: { value: 'new-ct' } },
    }))
    server = {
      redirectUri: 'http://127.0.0.1:1234/callback',
      async waitForCallback({ verify }) {
        if (rejectConsent) throw new UserError('The grant was rejected in the wallet.')
        const finish = requestArgs.interact.finish
        const hash = interactHash(finish.nonce, 'srv-nonce', 'ref-1', AUTH)
        if (!verify('ref-1', hash)) throw new Error('verify failed')
        return { interactRef: 'ref-1' }
      },
      async close() {
        closed = true
      },
    }
    startSpy = vi.fn(async () => server)
  })
  afterEach(async () => {
    if (saved === undefined) delete process.env.OP_MCP_HOME
    else process.env.OP_MCP_HOME = saved
    await rm(tmp, { recursive: true, force: true })
  })

  function deps(): GrantDeps {
    const client = {
      walletAddress: {
        get: async () => ({
          id: 'https://wallet.example/alice',
          authServer: AUTH,
          assetCode: 'USD',
          assetScale: 2,
        }),
      },
      grant: {
        request: async (_a: unknown, args: unknown) => {
          requestArgs = args
          return {
            interact: { redirect: 'https://auth.example/consent', finish: 'srv-nonce' },
            continue: { uri: 'https://auth.example/continue/pending', access_token: { value: 'pending-ct' } },
          }
        },
        continue: continueFn,
        cancel,
      },
    } as unknown as OpClient
    return {
      client,
      config: { walletAddress: 'https://wallet.example/alice', keyId: 'k', privateKeyPath: '/k.pem' },
      logger: pino({ level: 'silent' }),
      startConsentServer: startSpy as unknown as () => Promise<ConsentServer>,
      openBrowser: (u) => opened.push(u),
      print: (s) => printed.push(s),
      now: () => NOW,
      randomNonce: () => 'client-nonce',
    }
  }

  it('requests outgoing-payment access with limit in minor units', async () => {
    await runGrant({ limit: '50', timeoutMs: 1000 }, deps())
    const access = requestArgs.access_token.access[0]
    expect(access.type).toBe('outgoing-payment')
    expect(access.identifier).toBe('https://wallet.example/alice')
    expect(access.limits.debitAmount).toEqual({ value: '5000', assetCode: 'USD', assetScale: 2 })
    expect('interval' in access.limits).toBe(false)
    expect(requestArgs.interact.finish.uri).toBe(server.redirectUri)
    expect(opened).toEqual(['https://auth.example/consent'])
    expect(continueFn).toHaveBeenCalledWith(
      { url: 'https://auth.example/continue/pending', accessToken: 'pending-ct' },
      { interact_ref: 'ref-1' },
    )
  })

  it('stores the limit the wallet actually granted', async () => {
    continueFn.mockResolvedValue({
      access_token: {
        value: 'new-at',
        manage: 'https://auth.example/token/new',
        expires_in: 600,
        access: [{ type: 'outgoing-payment', limits: { debitAmount: { value: '3000', assetCode: 'USD', assetScale: 2 } } }],
      },
      continue: { uri: 'https://auth.example/continue/new', access_token: { value: 'new-ct' } },
    })
    const g = await runGrant({ limit: '50', timeoutMs: 1000 }, deps())
    expect(g.limit).toEqual({ value: '3000', assetCode: 'USD', assetScale: 2 })
  })

  it('falls back to the requested limit when none is reported', async () => {
    const g = await runGrant({ limit: '50', timeoutMs: 1000 }, deps())
    expect(g.limit).toEqual({ value: '5000', assetCode: 'USD', assetScale: 2 })
  })

  it('includes repeating interval', async () => {
    await runGrant({ limit: '50', interval: 'P1W', timeoutMs: 1000 }, deps())
    expect(requestArgs.access_token.access[0].limits.interval).toBe('R/2026-12-08T00:00:00.000Z/P1W')
  })

  it('saves the grant with mode 0600 and expiresAt from expires_in', async () => {
    const g = await runGrant({ limit: '50', interval: 'P1W', timeoutMs: 1000 }, deps())
    const onDisk = await loadGrant()
    expect(onDisk).toEqual(g)
    expect(onDisk?.accessToken).toBe('new-at')
    expect(onDisk?.expiresAt).toBe('2026-12-08T00:10:00.000Z')
    expect(onDisk?.continueToken).toBe('new-ct')
    expect(onDisk?.interval).toBe('R/2026-12-08T00:00:00.000Z/P1W')
    expect((await stat(paths().grant)).mode & 0o777).toBe(0o600)
    expect(printed.join('\n')).toContain('50.00 USD')
    expect(printed.join('\n')).not.toContain('new-at')
  })

  it('cancels the old grant after saving the new one', async () => {
    await saveGrant(oldGrant)
    cancel.mockImplementation(async () => {
      expect((await loadGrant())?.accessToken).toBe('new-at')
    })
    await runGrant({ limit: '50', timeoutMs: 1000 }, deps())
    expect(cancel).toHaveBeenCalledWith({ url: oldGrant.continueUri, accessToken: oldGrant.continueToken })
  })

  it('ignores cancel failure', async () => {
    await saveGrant(oldGrant)
    cancel.mockRejectedValue(new Error('boom'))
    await expect(runGrant({ limit: '50', timeoutMs: 1000 }, deps())).resolves.toBeDefined()
    expect((await loadGrant())?.accessToken).toBe('new-at')
  })

  it('invalid limit or interval fails before starting the server', async () => {
    await expect(runGrant({ limit: 'abc', timeoutMs: 1000 }, deps())).rejects.toThrow(UserError)
    await expect(runGrant({ limit: '5', interval: 'week', timeoutMs: 1000 }, deps())).rejects.toThrow(UserError)
    expect(startSpy).not.toHaveBeenCalled()
  })

  it('sends a bounded interval with --for', async () => {
    await runGrant({ limit: '10', interval: 'P1D', forDuration: 'P365D', timeoutMs: 1000 }, deps())
    expect(requestArgs.access_token.access[0].limits.interval).toBe('R364/2026-12-08T00:00:00.000Z/P1D')
  })

  it('--for without --interval fails before starting the server', async () => {
    await expect(runGrant({ limit: '10', forDuration: 'P365D', timeoutMs: 1000 }, deps())).rejects.toThrow(
      /--for needs --interval/,
    )
    expect(startSpy).not.toHaveBeenCalled()
  })

  it('closes the server when consent is rejected', async () => {
    rejectConsent = true
    await expect(runGrant({ limit: '50', timeoutMs: 1000 }, deps())).rejects.toThrow(/rejected/)
    expect(closed).toBe(true)
    expect(await loadGrant()).toBeUndefined()
  })
})

describe('formatGrantSummary', () => {
  it('shows limit and no tokens', () => {
    const s = formatGrantSummary({ ...oldGrant, limit: { value: '5000', assetCode: 'USD', assetScale: 2 } }, NOW)
    expect(s).toContain('50.00 USD')
    expect(s).toContain('none')
    expect(s).toContain('no expiry')
    expect(s).not.toContain('old-at')
    expect(s).not.toContain('old-ct')
  })
  it('marks expired', () => {
    expect(formatGrantSummary({ ...oldGrant, expiresAt: '2026-12-01T00:00:00.000Z' }, NOW)).toContain('(expired)')
  })
  it('shows the end of a bounded grant', () => {
    const s = formatGrantSummary({ ...oldGrant, interval: 'R364/2026-12-08T00:00:00.000Z/P1D' }, NOW)
    expect(s).toContain('Ends:     2027-12-08T00:00:00.000Z')
  })
  it.each([null, 'R/2026-12-08T00:00:00.000Z/P1D', 'garbage'])('no Ends line for %s', (interval) => {
    expect(formatGrantSummary({ ...oldGrant, interval }, NOW)).not.toContain('Ends:')
  })
  it('handles missing grant', () => {
    expect(formatGrantSummary(undefined, NOW)).toBe('No grant saved. Run `op-mcp grant --limit <amount>`.')
  })
})
