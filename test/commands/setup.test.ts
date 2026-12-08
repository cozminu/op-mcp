import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path, { join } from 'node:path'
import { pino } from 'pino'

import { runSetup } from '../../src/commands/setup.js'
import { loadConfig } from '../../src/core/config.js'
import { UserError } from '../../src/core/errors.js'
import type { OpClient } from '../../src/core/op-client.js'

function fakeClient(kids: string[]): OpClient {
  return {
    walletAddress: {
      get: async () => ({ id: 'https://wallet.example/alice', assetCode: 'USD', assetScale: 2 }),
      getKeys: async () => ({ keys: kids.map((kid) => ({ kid })) }),
    },
  } as unknown as OpClient
}

describe('runSetup', () => {
  const saved = process.env.OP_MCP_HOME
  const cwd = process.cwd()
  let tmp: string
  let printed: string[]
  const logger = pino({ level: 'silent' })
  beforeEach(async () => {
    tmp = await mkdtemp(join(os.tmpdir(), 'op-mcp-test-'))
    process.env.OP_MCP_HOME = join(tmp, 'home')
    await writeFile(join(tmp, 'key.pem'), 'x')
    process.chdir(tmp)
    printed = []
  })
  afterEach(async () => {
    process.chdir(cwd)
    if (saved === undefined) delete process.env.OP_MCP_HOME
    else process.env.OP_MCP_HOME = saved
    await rm(tmp, { recursive: true, force: true })
  })
  const deps = (kids: string[]) => ({
    createClient: async () => fakeClient(kids),
    logger,
    print: (s: string) => printed.push(s),
  })

  it('writes config with normalized wallet and absolute key path', async () => {
    await runSetup({ wallet: '$wallet.example/alice', keyId: 'k1', privateKey: 'key.pem' }, deps(['k1']))
    const c = await loadConfig()
    expect(c.walletAddress).toBe('https://wallet.example/alice')
    expect(path.isAbsolute(c.privateKeyPath)).toBe(true)
    expect(c.privateKeyPath.endsWith('key.pem')).toBe(true)
    expect(printed.join('\n')).toContain('USD')
  })

  it('saves the wallet address as returned by the server', async () => {
    const client = {
      walletAddress: {
        get: async () => ({ id: 'https://wallet.example/alice/', assetCode: 'USD', assetScale: 2 }),
        getKeys: async () => ({ keys: [{ kid: 'k1' }] }),
      },
    } as unknown as OpClient
    await runSetup(
      { wallet: '$wallet.example/alice', keyId: 'k1', privateKey: 'key.pem' },
      { createClient: async () => client, logger, print: () => {} },
    )
    expect((await loadConfig()).walletAddress).toBe('https://wallet.example/alice/')
  })

  it('wraps wallet lookup failure', async () => {
    const client = {
      walletAddress: {
        get: async () => {
          throw new Error('SECRET-ish')
        },
        getKeys: async () => ({ keys: [] }),
      },
    } as unknown as OpClient
    const p = runSetup(
      { wallet: '$wallet.example/alice', keyId: 'k1', privateKey: 'key.pem' },
      { createClient: async () => client, logger, print: () => {} },
    )
    await expect(p).rejects.toThrow(UserError)
    await expect(p).rejects.toThrow(/Couldn't find a wallet at https:\/\/wallet\.example\/alice/)
  })

  it('wraps key fetch failure', async () => {
    const client = {
      walletAddress: {
        get: async () => ({ id: 'https://wallet.example/alice', assetCode: 'USD', assetScale: 2 }),
        getKeys: async () => {
          throw new Error('nope')
        },
      },
    } as unknown as OpClient
    const p = runSetup(
      { wallet: '$wallet.example/alice', keyId: 'k1', privateKey: 'key.pem' },
      { createClient: async () => client, logger, print: () => {} },
    )
    await expect(p).rejects.toThrow(UserError)
    await expect(p).rejects.toThrow(/Couldn't fetch keys for https:\/\/wallet\.example\/alice/)
  })

  it('rejects missing key file', async () => {
    const p = runSetup({ wallet: '$wallet.example/alice', keyId: 'k1', privateKey: 'nope.pem' }, deps(['k1']))
    await expect(p).rejects.toThrow(UserError)
    await expect(p).rejects.toThrow(/not found/)
  })

  it('rejects key id missing from jwks', async () => {
    await expect(
      runSetup({ wallet: '$wallet.example/alice', keyId: 'k1', privateKey: 'key.pem' }, deps(['other'])),
    ).rejects.toThrow(/isn't published/)
  })

  it('does not write config on failure', async () => {
    await runSetup({ wallet: '$wallet.example/alice', keyId: 'k1', privateKey: 'key.pem' }, deps(['zzz'])).catch(() => {})
    await expect(loadConfig()).rejects.toThrow()
  })
})
