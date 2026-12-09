import { execSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

let tmp: string
const root = path.resolve(__dirname, '../..')

beforeAll(async () => {
  execSync('npx tsc', { cwd: root, stdio: 'pipe' })
  tmp = await mkdtemp(path.join(os.tmpdir(), 'op-mcp-e2e-'))
  await writeFile(
    path.join(tmp, 'contacts.json'),
    JSON.stringify([{ name: 'Bob', walletAddress: 'https://r.example/bob', assetCode: 'USD' }]),
  )
}, 180_000)

afterAll(async () => {
  if (tmp) await rm(tmp, { recursive: true, force: true })
})

describe('stdio e2e', () => {
  it('serves tools over stdio without config', async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['dist/cli.js', 'mcp'],
      cwd: root,
      env: { ...(process.env as Record<string, string>), OP_MCP_HOME: tmp },
    })
    const client = new Client({ name: 'e2e', version: '0' })
    try {
      await client.connect(transport)
      const tools = (await client.listTools()).tools.map((t) => t.name).sort()
      expect(tools).toEqual(['pay', 'search_contacts'])

      const lc = await client.callTool({ name: 'search_contacts', arguments: { query: 'bob' } })
      const lcText = (lc.content as { text: string }[])[0]!.text
      expect(JSON.parse(lcText).contacts[0].name).toBe('Bob')

      const p = await client.callTool({ name: 'pay', arguments: { wallet_address: '$r.example/bob', amount: '1' } })
      expect(p.isError).toBe(true)
      expect((p.content as { text: string }[])[0]!.text).toContain('op-mcp setup')
    } finally {
      await client.close()
    }
  }, 60_000)
})
