#!/usr/bin/env node
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Command } from 'commander'
import { runSetup } from './commands/setup.js'
import { UserError } from './core/errors.js'
import { createLogger } from './core/log.js'
import { createOpClient } from './core/op-client.js'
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
