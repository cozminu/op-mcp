import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtemp, rm, stat, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import { join } from 'node:path'

import { loadConfig, saveConfig } from '../../src/core/config.js'

describe('config', () => {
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

  it('throws when missing, round-trips when saved', async () => {
    await expect(loadConfig()).rejects.toThrow(/op-mcp setup/)
    const cfg = { walletAddress: 'https://w.example/a', keyId: 'k1', privateKeyPath: '/tmp/key.pem' }
    await saveConfig(cfg)
    expect(await loadConfig()).toEqual(cfg)
  })
})
