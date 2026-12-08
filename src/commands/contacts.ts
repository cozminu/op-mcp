import type { Logger } from 'pino'
import { addContact, type Contact } from '../core/contacts.js'
import { UserError } from '../core/errors.js'
import type { WalletClient } from '../core/op-client.js'
import { normalizeWalletAddress } from '../core/wallet.js'

export async function runContactsAdd(
  name: string,
  address: string,
  deps: { wallets: WalletClient; logger: Logger },
): Promise<Contact> {
  const walletAddress = normalizeWalletAddress(address)
  let assetCode: string
  try {
    assetCode = (await deps.wallets.walletAddress.get({ url: walletAddress })).assetCode
  } catch {
    throw new UserError(`Couldn't find a wallet at ${walletAddress}`)
  }
  const contact: Contact = { name, walletAddress, assetCode }
  await addContact(contact)
  deps.logger.info({ event: 'contacts.changed', action: 'add', name })
  return contact
}

export function formatContacts(cs: Contact[]): string {
  if (cs.length === 0) return 'No contacts yet. Add one with `op-mcp contacts add <name> <wallet>`.'
  const rows = [['NAME', 'WALLET', 'ASSET'], ...cs.map((c) => [c.name, c.walletAddress, c.assetCode])]
  const w = [0, 1].map((i) => Math.max(...rows.map((r) => r[i]!.length)))
  return rows.map((r) => `${r[0]!.padEnd(w[0]!)}  ${r[1]!.padEnd(w[1]!)}  ${r[2]}`.trimEnd()).join('\n')
}
