import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import { join } from 'node:path'
import { pino } from 'pino'

import { formatContacts, runContactsAdd } from '../../src/commands/contacts.js'
import { listContacts } from '../../src/core/contacts.js'
import type { WalletClient } from '../../src/core/op-client.js'

describe('runContactsAdd', () => {
  const saved = process.env.OP_MCP_HOME
  let tmp: string
  const logger = pino({ level: 'silent' })
  beforeEach(async () => {
    tmp = await mkdtemp(join(os.tmpdir(), 'op-mcp-test-'))
    process.env.OP_MCP_HOME = tmp
  })
  afterEach(async () => {
    if (saved === undefined) delete process.env.OP_MCP_HOME
    else process.env.OP_MCP_HOME = saved
    await rm(tmp, { recursive: true, force: true })
  })

  it('normalizes, fetches wallet, stores assetCode', async () => {
    const wallets = {
      walletAddress: {
        get: async ({ url }: { url: string }) => ({ id: url, assetCode: 'EUR', assetScale: 2 }),
      },
    } as unknown as WalletClient
    const c = await runContactsAdd('bob', '$w.example/bob', { wallets, logger })
    expect(c).toEqual({ name: 'bob', walletAddress: 'https://w.example/bob', assetCode: 'EUR' })
    expect(await listContacts()).toEqual([c])
  })

  it('throws and writes nothing when the wallet lookup fails', async () => {
    const wallets = {
      walletAddress: {
        get: async () => {
          throw new Error('404')
        },
      },
    } as unknown as WalletClient
    await expect(runContactsAdd('bob', '$w.example/bob', { wallets, logger })).rejects.toThrow(
      /Couldn't find a wallet at https:\/\/w\.example\/bob/,
    )
    expect(await listContacts()).toEqual([])
  })
})

describe('formatContacts', () => {
  it('shows hint when empty', () => {
    expect(formatContacts([])).toBe('No contacts yet. Add one with `op-mcp contacts add <name> <wallet>`.')
  })
  it('aligns columns', () => {
    const out = formatContacts([
      { name: 'al', walletAddress: 'https://w.example/al', assetCode: 'USD' },
      { name: 'bobby', walletAddress: 'https://w.example/b', assetCode: 'EUR' },
    ])
    expect(out.split('\n')).toEqual([
      'NAME   WALLET                ASSET',
      'al     https://w.example/al  USD',
      'bobby  https://w.example/b   EUR',
    ])
  })
})
