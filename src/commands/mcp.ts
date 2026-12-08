import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { listContacts } from '../core/contacts.js'
import { loadConfig } from '../core/config.js'
import { loadGrant, saveRotatedToken } from '../core/grant-store.js'
import { createLogger } from '../core/log.js'
import { createOpClient, createWalletClient, type OpClient } from '../core/op-client.js'
import { ensureHome } from '../core/paths.js'
import { pay, type PayResult } from '../core/pay.js'
import { UserError } from '../core/errors.js'
import type { Logger } from 'pino'
import { createMcpServer } from '../mcp/server.js'

export interface PayHandlerDeps {
  loadConfig: typeof loadConfig
  createOpClient: typeof createOpClient
  pay: typeof pay
  logger: Logger
}

/**
 * Builds the MCP pay handler. Calls run one at a time: concurrent token
 * rotation would revoke the token the other call is using.
 */
export function createPayHandler(d: PayHandlerDeps): (walletAddress: string, amount: string) => Promise<PayResult> {
  let cached: OpClient | undefined
  let chain: Promise<unknown> = Promise.resolve()
  const run = async (walletAddress: string, amount: string): Promise<PayResult> => {
    const config = await d.loadConfig()
    if (!cached) {
      try {
        cached = await d.createOpClient(config, d.logger)
      } catch (e) {
        d.logger.error({ event: 'mcp.client_failed' })
        throw new UserError(
          `Couldn't load the private key at ${config.privateKeyPath}. Check the file is still there, or run \`op-mcp setup\` again.`,
          { cause: e },
        )
      }
    }
    return d.pay(walletAddress, amount, {
      client: cached,
      config,
      logger: d.logger,
      loadGrant,
      saveRotatedToken,
      now: () => new Date(),
    })
  }
  return (walletAddress, amount) => {
    const result = chain.then(() => run(walletAddress, amount))
    chain = result.catch(() => {})
    return result
  }
}

export async function runMcp(): Promise<void> {
  try {
    await ensureHome()
    const logger = createLogger()

    let assetCode: string | undefined
    try {
      const config = await loadConfig()
      const wallets = await createWalletClient(logger)
      assetCode = (await wallets.walletAddress.get({ url: config.walletAddress })).assetCode
    } catch (e) {
      logger.info({ event: 'mcp.asset_lookup_skipped', reason: e instanceof Error ? e.message : 'unknown' })
    }

    const server = createMcpServer({
      listContacts,
      assetCode,
      logger,
      pay: createPayHandler({ loadConfig, createOpClient, pay, logger }),
    })
    await server.connect(new StdioServerTransport())
    logger.info({ event: 'mcp.started' })
  } catch (e) {
    process.stderr.write(`op-mcp mcp failed to start: ${e instanceof Error ? e.message : 'unknown error'}\n`)
    process.exit(1)
  }
}
