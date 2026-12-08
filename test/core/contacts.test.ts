import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import { join } from 'node:path'

import { paths } from '../../src/core/paths.js'
import { addContact, listContacts, removeContact } from '../../src/core/contacts.js'

describe('contacts store', () => {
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
  const alice = { name: 'alice', walletAddress: 'https://w.example/alice', assetCode: 'USD' }

  it('returns empty list when file is missing', async () => {
    expect(await listContacts()).toEqual([])
  })

  it('add then list returns the contact, file mode 0600', async () => {
    await addContact(alice)
    expect(await listContacts()).toEqual([alice])
    expect((await stat(paths().contacts)).mode & 0o777).toBe(0o600)
  })

  it('rejects duplicate names case-insensitively', async () => {
    await addContact(alice)
    await expect(addContact({ ...alice, name: 'ALICE' })).rejects.toThrow(/already exists/)
  })

  it('removes case-insensitively and returns true; unknown returns false', async () => {
    await addContact(alice)
    expect(await removeContact('Alice')).toBe(true)
    expect(await listContacts()).toEqual([])
    expect(await removeContact('nobody')).toBe(false)
  })

  it('malformed contacts.json rejects with parse error', async () => {
    await writeFile(paths().contacts, '{nope')
    await expect(listContacts()).rejects.toThrow(/Can't parse .*contacts\.json/)
  })

  it.each([['{}'], ['null'], ['"x"']])('rejects non-array contacts.json (%s)', async (body) => {
    await writeFile(paths().contacts, body)
    await expect(listContacts()).rejects.toThrow(/Can't parse .*contacts\.json: expected a list/)
  })

  it('rejects an array with a bad entry', async () => {
    await writeFile(paths().contacts, JSON.stringify([{ name: 'a', walletAddress: 'https://w/a' }]))
    await expect(listContacts()).rejects.toThrow(/Can't parse .*contacts\.json: each contact/)
  })
})
