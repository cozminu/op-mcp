#!/usr/bin/env node
import { realpathSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { Command } from 'commander'
import { formatContacts, runContactsAdd } from './commands/contacts.js'
import { runGrant, formatGrantSummary } from './commands/grant.js'
import { runMcp } from './commands/mcp.js'
import { runSetup } from './commands/setup.js'
import { listContacts, removeContact } from './core/contacts.js'
import { loadConfig } from './core/config.js'
import { openBrowser } from './core/open-browser.js'
import { loadGrant } from './core/grant-store.js'
import { startConsentServer } from './core/consent.js'
import { UserError } from './core/errors.js'
import { createLogger } from './core/log.js'
import { createOpClient, createWalletClient } from './core/op-client.js'
import { ensureHome, paths } from './core/paths.js'

export function buildProgram(): Command {
  const program = new Command()
  program.name('op-mcp').description('Open Payments MCP server and CLI')

  program
    .command('setup')
    .description('Save wallet address and key, and verify the key is published')
    .requiredOption('--wallet <address>', 'wallet address or payment pointer')
    .requiredOption('--key-id <id>', 'key id published at the wallet jwks.json')
    .requiredOption('--private-key <path>', 'path to the Ed25519 private key PEM file')
    .action(async (opts: { wallet: string; keyId: string; privateKey: string }) => {
      await ensureHome()
      const logger = createLogger()
      await runSetup(opts, {
        createClient: (c) => createOpClient(c, logger),
        logger,
        print: (s) => process.stdout.write(s + '\n'),
      })
    })

  program
    .command('grant')
    .description('Request and save an outgoing-payment grant, or show the saved one')
    .option('--limit <amount>', 'spending limit, e.g. 50.00')
    .option('--interval <duration>', 'repeat the limit every ISO 8601 duration, e.g. P1W')
    .option('--for <duration>', 'stop the repeating limit after this ISO 8601 duration, e.g. P365D')
    .option('--timeout <seconds>', 'seconds to wait for approval', '300')
    .option('--show', 'show the saved grant')
    .action(async (opts: { limit?: string; interval?: string; for?: string; timeout: string; show?: boolean }) => {
      const print = (s: string) => process.stdout.write(s + '\n')
      if (opts.show) {
        print(formatGrantSummary(await loadGrant(), new Date()))
        return
      }
      if (!opts.limit) throw new UserError('Missing --limit <amount>.')
      if (!/^\d+$/.test(opts.timeout) || Number(opts.timeout) <= 0) {
        throw new UserError('--timeout must be a positive whole number of seconds.')
      }
      await ensureHome()
      const logger = createLogger()
      const config = await loadConfig()
      await runGrant(
        { limit: opts.limit, interval: opts.interval, forDuration: opts.for, timeoutMs: Number(opts.timeout) * 1000 },
        {
          client: await createOpClient(config, logger),
          config,
          logger,
          startConsentServer,
          openBrowser,
          print,
          now: () => new Date(),
          randomNonce: () => randomBytes(16).toString('base64url'),
        },
      )
    })

  const contacts = program.command('contacts').description('Manage saved payees')
  contacts
    .command('add <name> <walletAddress>')
    .description('Save a contact (wallet address or payment pointer)')
    .action(async (name: string, address: string) => {
      await ensureHome()
      const logger = createLogger()
      const c = await runContactsAdd(name, address, { wallets: await createWalletClient(logger), logger })
      process.stdout.write(`Saved ${c.name} (${c.walletAddress}, ${c.assetCode})\n`)
    })
  contacts
    .command('list')
    .description('List saved contacts')
    .action(async () => {
      process.stdout.write((formatContacts(await listContacts())) + '\n')
    })
  contacts
    .command('remove <name>')
    .description('Remove a contact')
    .action(async (name: string) => {
      await ensureHome()
      if (!(await removeContact(name))) throw new UserError(`No contact named "${name}".`)
      createLogger().info({ event: 'contacts.changed', action: 'remove', name })
      process.stdout.write(`Removed ${name}\n`)
    })

  program
    .command('mcp')
    .description('Run the MCP server on stdio')
    .action(async () => {
      await runMcp()
    })

  return program
}

async function main(): Promise<void> {
  try {
    await buildProgram().parseAsync()
  } catch (e) {
    if (e instanceof UserError) {
      process.stderr.write(e.message + '\n')
    } else {
      try {
        createLogger().error({ err: e }, 'unexpected error')
      } catch {
        // logging is best effort
      }
      process.stderr.write(`Unexpected error, see ${paths().logFile}\n`)
    }
    process.exit(1)
  }
}

function isEntry(): boolean {
  const arg = process.argv[1]
  if (!arg) return false
  try {
    return realpathSync(arg) === fileURLToPath(import.meta.url)
  } catch {
    return false
  }
}

if (isEntry()) void main()
