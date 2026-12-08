import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtemp, rm, stat, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import { join } from 'node:path'

import { createLogger } from '../../src/core/log.js'

describe('logger', () => {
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

  it('redacts secrets', async () => {
    const file = join(tmp, 'logs', 'x.log')
    const log = createLogger(file)
    log.info({ accessToken: 'SECRET1', nested: { accessToken: 'SECRET2' }, headers: { authorization: 'GNAP SECRET3' } }, 'x')
    const out = await readFile(file, 'utf8')
    expect(out).not.toMatch(/SECRET/)
    expect(out).toMatch(/\[redacted\]/)
  })
})
