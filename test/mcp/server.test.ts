import { describe, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { pino } from 'pino'
import { createMcpServer } from '../../src/mcp/server.js'
import { UserError } from '../../src/core/errors.js'
import type { PayResult } from '../../src/core/pay.js'

const result: PayResult = {
  outgoingPaymentId: 'op1',
  recipient: 'https://r.example/bob',
  debitAmount: '2.50 USD',
  receiveAmount: '2.50 USD',
  sentAmount: '2.50 USD',
  failed: false,
  grantSpent: '2.50 USD',
  grantLimit: '20.00 USD',
}

async function connect(over: Partial<Parameters<typeof createMcpServer>[0]> = {}) {
  const server = createMcpServer({
    listContacts: async () => [{ name: 'Bob', walletAddress: 'https://r.example/bob', assetCode: 'USD' }],
    pay: async () => result,
    logger: pino({ level: 'silent' }),
    ...over,
  })
  const [a, b] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 't', version: '0' })
  await Promise.all([server.connect(a), client.connect(b)])
  return client
}

const text = (r: unknown) => ((r as { content: { text: string }[] }).content[0]!.text)

describe('mcp server', () => {
  it('lists tools', async () => {
    const c = await connect()
    const names = (await c.listTools()).tools.map((t) => t.name).sort()
    expect(names).toEqual(['pay', 'search_contacts'])
  })

  it('mentions currency in pay description when known', async () => {
    const c = await connect({ assetCode: 'USD' })
    const pay = (await c.listTools()).tools.find((t) => t.name === 'pay')!
    expect(pay.description).toContain('USD')
  })

  it('explains network fees in pay description', async () => {
    const c = await connect({})
    const pay = (await c.listTools()).tools.find((t) => t.name === 'pay')!
    expect(pay.description).toMatch(/fees/)
    expect(pay.description).toContain('receiveAmount')
  })

  it('search_contacts returns matches only', async () => {
    const c = await connect({
      listContacts: async () => [
        { name: 'Bob', walletAddress: 'https://r.example/bob', assetCode: 'USD' },
        { name: 'Alice', walletAddress: 'https://r.example/alice', assetCode: 'USD' },
      ],
    })
    const r = await c.callTool({ name: 'search_contacts', arguments: { query: 'bob' } })
    expect(JSON.parse(text(r))).toEqual({
      contacts: [{ name: 'Bob', walletAddress: 'https://r.example/bob', assetCode: 'USD' }],
    })
  })

  it('search_contacts adds a note when results are capped', async () => {
    const many = Array.from({ length: 11 }, (_, i) => ({
      name: `Bob${i}`,
      walletAddress: `https://r.example/b${i}`,
      assetCode: 'USD',
    }))
    const c = await connect({ listContacts: async () => many })
    const body = JSON.parse(text(await c.callTool({ name: 'search_contacts', arguments: { query: 'bob' } })))
    expect(body.contacts).toHaveLength(10)
    expect(body.note).toMatch(/more specific/)
  })

  it('search_contacts with no contacts returns empty list', async () => {
    const c = await connect({ listContacts: async () => [] })
    const r = await c.callTool({ name: 'search_contacts', arguments: { query: 'bob' } })
    expect(r.isError).toBeFalsy()
    expect(JSON.parse(text(r))).toEqual({ contacts: [] })
  })

  it('search_contacts rejects a blank query', async () => {
    const c = await connect()
    const r = await c.callTool({ name: 'search_contacts', arguments: { query: '  ' } })
    expect(r.isError).toBe(true)
    expect(text(r)).toMatch(/name or wallet address/)
  })

  it('search_contacts description says to search before pay', async () => {
    const c = await connect()
    const t = (await c.listTools()).tools.find((x) => x.name === 'search_contacts')!
    expect(t.description).toContain('pay')
    expect(t.description).toMatch(/ask the user/i)
    expect(t.description).toMatch(/no match/i)
  })

  it('pay forwards args and returns result', async () => {
    const pay = vi.fn(async () => result)
    const c = await connect({ pay })
    const r = await c.callTool({ name: 'pay', arguments: { wallet_address: '$r.example/bob', amount: '2.50' } })
    expect(pay).toHaveBeenCalledWith('$r.example/bob', '2.50')
    expect(JSON.parse(text(r))).toEqual(result)
    expect(r.isError).toBeFalsy()
  })

  it('UserError becomes isError with its message', async () => {
    const c = await connect({ pay: async () => { throw new UserError('nope') } })
    const r = await c.callTool({ name: 'pay', arguments: { wallet_address: 'x', amount: '1' } })
    expect(r.isError).toBe(true)
    expect(text(r)).toBe('nope')
  })

  it('unexpected error is hidden', async () => {
    const c = await connect({ pay: async () => { throw new Error('token=SECRET') } })
    const r = await c.callTool({ name: 'pay', arguments: { wallet_address: 'x', amount: '1' } })
    expect(r.isError).toBe(true)
    expect(text(r)).not.toContain('SECRET')
    expect(text(r)).toContain('Unexpected error')
  })
})

describe('no console in mcp code', () => {
  it('has no console.* calls', async () => {
    const { readFile } = await import('node:fs/promises')
    for (const f of ['src/mcp/server.ts', 'src/commands/mcp.ts']) {
      expect(await readFile(f, 'utf8')).not.toMatch(/console\./)
    }
  })
})
