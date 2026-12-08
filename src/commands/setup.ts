import { stat } from 'node:fs/promises'
import path from 'node:path'
import type { Logger } from 'pino'
import { OpenPaymentsClientError } from '@interledger/open-payments'
import { saveConfig, type Config } from '../core/config.js'
import { UserError } from '../core/errors.js'
import type { OpClient } from '../core/op-client.js'
import { normalizeWalletAddress } from '../core/wallet.js'

function errInfo(e: unknown): { status?: number; code?: string } {
  return e instanceof OpenPaymentsClientError ? { status: e.status, code: e.code } : {}
}

export async function runSetup(
  opts: { wallet: string; keyId: string; privateKey: string },
  deps: {
    createClient: (c: Config) => Promise<OpClient>
    logger: Logger
    print: (s: string) => void
  },
): Promise<Config> {
  const walletAddress = normalizeWalletAddress(opts.wallet)
  const privateKeyPath = path.resolve(opts.privateKey)
  const isFile = await stat(privateKeyPath).then(
    (s) => s.isFile(),
    (e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return false
      throw e
    },
  )
  if (!isFile) throw new UserError(`Private key file not found: ${privateKeyPath}`)

  const config: Config = { walletAddress, keyId: opts.keyId, privateKeyPath }
  let client: OpClient
  try {
    client = await deps.createClient(config)
  } catch (e) {
    throw new UserError(`Couldn't load private key: ${e instanceof Error ? e.message : String(e)}`)
  }

  let wallet
  try {
    wallet = await client.walletAddress.get({ url: walletAddress })
  } catch (e) {
    deps.logger.warn({ event: 'setup.wallet_lookup_failed', ...errInfo(e) })
    throw new UserError(`Couldn't find a wallet at ${walletAddress}`, { cause: e })
  }
  let jwks
  try {
    jwks = await client.walletAddress.getKeys({ url: walletAddress })
  } catch (e) {
    deps.logger.warn({ event: 'setup.keys_fetch_failed', ...errInfo(e) })
    throw new UserError(`Couldn't fetch keys for ${walletAddress}`, { cause: e })
  }
  if (!jwks.keys.some((k) => k.kid === opts.keyId)) {
    throw new UserError(`Key id ${opts.keyId} isn't published at ${walletAddress}/jwks.json`)
  }

  config.walletAddress = wallet.id
  await saveConfig(config)
  deps.logger.info({ event: 'setup', walletAddress: wallet.id, keyId: opts.keyId })
  deps.print(`Wallet address: ${wallet.id}`)
  deps.print(`Asset: ${wallet.assetCode}`)
  return config
}
