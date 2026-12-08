import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import { join } from 'node:path'
import { homeDir, paths, ensureHome } from '../../src/core/paths.js'

describe('paths', () => {
  const saved = process.env.OP_MCP_HOME
  let tmp: string
  beforeEach(async () => {
    tmp = await mkdtemp(join(os.tmpdir(), 'op-mcp-test-'))
  })
  afterEach(async () => {
    if (saved === undefined) delete process.env.OP_MCP_HOME
    else process.env.OP_MCP_HOME = saved
    await rm(tmp, { recursive: true, force: true })
  })

  it('uses OP_MCP_HOME', () => {
    process.env.OP_MCP_HOME = tmp
    expect(paths().grant).toBe(join(tmp, 'grant.json'))
    expect(paths().logFile).toBe(join(tmp, 'logs', 'op-mcp.log'))
  })
  it('ensureHome creates 0700 home and log dir', async () => {
    process.env.OP_MCP_HOME = join(tmp, 'h')
    await ensureHome()
    expect((await stat(join(tmp, 'h'))).mode & 0o777).toBe(0o700)
    expect((await stat(join(tmp, 'h', 'logs'))).isDirectory()).toBe(true)
  })
  it('defaults to ~/.op-mcp', () => {
    delete process.env.OP_MCP_HOME
    expect(homeDir()).toBe(join(os.homedir(), '.op-mcp'))
  })
})
