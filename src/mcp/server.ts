import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import type { Logger } from 'pino'
import { SEARCH_LIMIT, searchContacts, type Contact } from '../core/contacts.js'
import { UserError } from '../core/errors.js'
import type { PayResult } from '../core/pay.js'

export interface McpDeps {
  listContacts: () => Promise<Contact[]>
  pay: (walletAddress: string, amount: string) => Promise<PayResult>
  assetCode?: string
  logger: Logger
}

type ToolResult = { content: { type: 'text'; text: string }[]; isError?: true }

export function createMcpServer(deps: McpDeps): McpServer {
  const server = new McpServer({ name: 'op-mcp', version: '0.1.0' })

  const run = async (name: string, fn: () => Promise<unknown>): Promise<ToolResult> => {
    try {
      const value = await fn()
      return { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] }
    } catch (e) {
      if (e instanceof UserError) return { isError: true, content: [{ type: 'text', text: e.message }] }
      deps.logger.error({ event: 'mcp.tool_failed', tool: name, err: e })
      return {
        isError: true,
        content: [{ type: 'text', text: 'Unexpected error, details are in the op-mcp log file.' }],
      }
    }
  }

  const note = `More than ${SEARCH_LIMIT} contacts match. Ask the user for a more specific name and search again.`
  server.registerTool(
    'search_contacts',
    {
      description:
        "Search the user's saved contacts by name or wallet address (case-insensitive, partial match). " +
        `Returns at most ${SEARCH_LIMIT} contacts (name, wallet address, currency). ` +
        "Use this to resolve a person's name to a wallet address before calling pay. " +
        'If more than one contact matches, ask the user which one they mean. ' +
        "No match means the person isn't saved: ask the user for their wallet address, don't guess one.",
      inputSchema: { query: z.string() },
    },
    ({ query }) =>
      run('search_contacts', async () => {
        const { contacts, more } = searchContacts(await deps.listContacts(), query)
        return more ? { contacts, note } : { contacts }
      }),
  )

  const currency = deps.assetCode ? `, e.g. "2.50" ${deps.assetCode}` : ''
  server.registerTool(
    'pay',
    {
      description:
        `Send money from the user's wallet to an Open Payments wallet address (https://... or $...). ` +
        `amount is a decimal string in the sender's currency${currency}, and is the amount debited from the sender. ` +
        `Network fees come out of that amount, so receiveAmount (what the recipient gets) can be lower than debitAmount; that's expected, not an error. ` +
        `Spending is capped by a limit the user approved; if the limit is used up, tell the user to run \`op-mcp grant\`. ` +
        `Waits up to 20 seconds for the money to arrive. status is "completed" (the recipient has it), "failed", ` +
        `or "processing" (still in flight: don't pay again, tell the user to check their wallet).`,
      inputSchema: { wallet_address: z.string(), amount: z.string() },
    },
    ({ wallet_address, amount }) => run('pay', () => deps.pay(wallet_address, amount)),
  )

  return server
}
