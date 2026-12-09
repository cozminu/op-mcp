import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import { join } from 'node:path'

import { paths } from '../../src/core/paths.js'
import { addContact, listContacts, removeContact, searchContacts } from '../../src/core/contacts.js'
import { UserError } from '../../src/core/errors.js'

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

describe('searchContacts', () => {
  const c = (name: string, walletAddress = `https://r.example/${name.toLowerCase()}`) =>
    ({ name, walletAddress, assetCode: 'EUR' })

  it('matches name case-insensitively', () => {
    const r = searchContacts([c('Bob'), c('Alice')], 'BOB')
    expect(r).toEqual({ contacts: [c('Bob')], more: false })
  })

  it('matches a substring of the name', () => {
    expect(searchContacts([c('Bobby'), c('Alice')], 'bob').contacts.map((x) => x.name)).toEqual(['Bobby'])
  })

  it('matches the wallet address', () => {
    const r = searchContacts([c('Robert', 'https://r.example/bob'), c('Alice')], 'r.example/bob')
    expect(r.contacts.map((x) => x.name)).toEqual(['Robert'])
  })

  it('matches a payment pointer against the https address', () => {
    expect(searchContacts([c('Bob')], '$r.example/bob').contacts).toHaveLength(1)
  })

  it('trims the query', () => {
    expect(searchContacts([c('Bob')], '  bob ').contacts).toHaveLength(1)
  })

  it('returns empty list on no match', () => {
    expect(searchContacts([c('Bob')], 'zed')).toEqual({ contacts: [], more: false })
  })

  it('caps results and flags more', () => {
    const many = Array.from({ length: 11 }, (_, i) => c(`Bob${i}`))
    const r = searchContacts(many, 'bob')
    expect(r.contacts).toHaveLength(10)
    expect(r.more).toBe(true)
  })

  it('exactly at the cap is not more', () => {
    const ten = Array.from({ length: 10 }, (_, i) => c(`Bob${i}`))
    expect(searchContacts(ten, 'bob').more).toBe(false)
  })

  it('ranks name matches before address-only matches so a short exact name is never cut', () => {
    const host = 'https://ilp.interledger-test.dev'
    const others = Array.from({ length: 12 }, (_, i) => c(`Zed${i}`, `${host}/z${i}`))
    const r = searchContacts([...others, c('Ed', `${host}/ed`)], 'Ed')
    expect(r.contacts[0]!.name).toBe('Ed')
    expect(r.more).toBe(true)
  })

  it('ranks exact name, then prefix, then substring', () => {
    const names = ['Joanne', 'Annabel', 'Ann'].map((n) => c(n))
    expect(searchContacts(names, 'ann').contacts.map((x) => x.name)).toEqual(['Ann', 'Annabel', 'Joanne'])
  })

  it.each([[''], ['   '], ['$']])('rejects empty query (%j)', (q) => {
    expect(() => searchContacts([c('Bob')], q)).toThrow(UserError)
  })
})
