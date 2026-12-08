import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { listContacts } from '../core/contacts.js'
import { loadConfig } from '../core/config.js'
import { loadGrant, saveRotatedToken } from '../core/grant-store.js'
import { createLogger } from '../core/log.js'
import { createOpClient, createWalletClient, type OpClient } from '../core/op-client.js'
import { ensureHome } from '../core/paths.js'
import { pay } from '../core/pay.js'
import { createMcpServer } from '../mcp/server.js'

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

    let cached: OpClient | undefined
    const server = createMcpServer({
      listContacts,
      assetCode,
      logger,
      pay: async (walletAddress, amount) => {
        const config = await loadConfig()
        cached ??= await createOpClient(config, logger)
        return pay(walletAddress, amount, {
          client: cached,
          config,
          logger,
          loadGrant,
          saveRotatedToken,
          now: () => new Date(),
        })
      },
    })
    await server.connect(new StdioServerTransport())
    logger.info({ event: 'mcp.started' })
  } catch (e) {
    process.stderr.write(`op-mcp mcp failed to start: ${e instanceof Error ? e.message : 'unknown error'}\n`)
    process.exit(1)
  }
}
