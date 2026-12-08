import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtemp, rm, stat, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import { join } from 'node:path'

import { readJson, writeJsonAtomic } from '../../src/core/fs-json.js'

describe('fs-json', () => {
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

  it('returns undefined for missing file', async () => {
    expect(await readJson(join(tmp, 'missing.json'))).toBeUndefined()
  })
  it('throws UserError on bad json', async () => {
    const bad = join(tmp, 'bad.json')
    await writeFile(bad, '{oops')
    await expect(readJson(bad)).rejects.toThrow(/Can't parse .*bad\.json/)
  })
  it('does not leak file content in parse errors', async () => {
    const bad = join(tmp, 'tok.json')
    await writeFile(bad, '{"accessToken": TOKEN-ABCD-1234, "x": 1}')
    const err = await readJson(bad).catch((e) => e)
    expect(err.message).toMatch(/Can't parse .*tok\.json.*not valid JSON/)
    expect(err.message).not.toContain('TOKEN')
    expect(err.cause).toBeUndefined()
  })
  it('writes atomically with mode 0600 and round-trips', async () => {
    const f = join(tmp, 'a.json')
    await writeJsonAtomic(f, { a: 1 })
    expect((await stat(f)).mode & 0o777).toBe(0o600)
    expect(await readJson(f)).toEqual({ a: 1 })
  })
})
