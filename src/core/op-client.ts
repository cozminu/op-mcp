import {
  createAuthenticatedClient,
  createUnauthenticatedClient,
  type AuthenticatedClient,
  type UnauthenticatedClient,
} from '@interledger/open-payments'
import type { Logger } from 'pino'
import type { Config } from './config.js'

export type OpClient = Pick<
  AuthenticatedClient,
  'walletAddress' | 'grant' | 'token' | 'incomingPayment' | 'quote' | 'outgoingPayment'
>
export type WalletClient = Pick<UnauthenticatedClient, 'walletAddress'>

export async function createOpClient(config: Config, logger: Logger): Promise<OpClient> {
  return createAuthenticatedClient({
    walletAddressUrl: config.walletAddress,
    keyId: config.keyId,
    privateKey: config.privateKeyPath,
    logger: logger.child({ component: 'open-payments' }),
    logLevel: 'warn',
  })
}

export async function createWalletClient(logger: Logger): Promise<WalletClient> {
  return createUnauthenticatedClient({
    logger: logger.child({ component: 'open-payments' }),
    logLevel: 'warn',
  })
}
