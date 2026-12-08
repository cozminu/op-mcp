import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtemp, rm, stat, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import { join } from 'node:path'

import { paths } from '../../src/core/paths.js'
import { loadGrant, saveGrant, saveRotatedToken, expiresAtFrom, type StoredGrant } from '../../src/core/grant-store.js'

const g: StoredGrant = {
  walletAddress: 'https://w.example/a',
  accessToken: 'old',
  manageUrl: 'https://auth/m1',
  expiresAt: null,
  continueUri: 'https://auth/c',
  continueToken: 'ct',
  limit: { value: '1000', assetCode: 'USD', assetScale: 2 },
  interval: null,
  createdAt: '2026-12-08T00:00:00.000Z',
}

describe('grant-store', () => {
  const saved = process.env.OP_MCP_HOME
  let tmp: string
  beforeEach(async () => {
    tmp = await mkdtemp(join(os.tmpdir(), 'op-mcp-test-'))
    process.env.OP_MCP_HOME = tmp
  })
  afterEach(async () => {
    if (saved === undefined) delete process.env.OP_MCP_HOME
    else process.env.OP_MCP_HOME = saved
    await rm(tmp, { recursive: true, force: true })
  })

  it('saves and loads with mode 0600', async () => {
    expect(await loadGrant()).toBeUndefined()
    await saveGrant(g)
    expect((await stat(paths().grant)).mode & 0o777).toBe(0o600)
    expect(await loadGrant()).toEqual(g)
  })
  it('rotates token, and keeps a fresher on-disk grant', async () => {
    await saveGrant(g)
    const r = await saveRotatedToken(g.manageUrl, { accessToken: 'new', manageUrl: 'https://auth/m2', expiresAt: null })
    expect(r.accessToken).toBe('new')
    expect((await loadGrant())!.manageUrl).toBe('https://auth/m2')
    await saveGrant({ ...g, manageUrl: 'https://auth/fresh', accessToken: 'fresh' })
    const r2 = await saveRotatedToken('https://auth/m2', { accessToken: 'stale', manageUrl: 'https://auth/m3', expiresAt: null })
    expect(r2.accessToken).toBe('fresh')
    expect((await loadGrant())!.accessToken).toBe('fresh')
  })
  it('throws when rotating with no grant', async () => {
    await expect(saveRotatedToken('x', { accessToken: 'a', manageUrl: 'b', expiresAt: null })).rejects.toThrow(/grant/i)
  })
  it('computes expiresAt', () => {
    expect(expiresAtFrom(600, new Date('2026-12-08T00:00:00Z'))).toBe('2026-12-08T00:10:00.000Z')
    expect(expiresAtFrom(undefined, new Date())).toBeNull()
  })
})
