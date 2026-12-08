import { chmod, mkdir } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

export function homeDir(): string {
  return process.env.OP_MCP_HOME || path.join(os.homedir(), '.op-mcp')
}

export function paths(): {
  home: string
  config: string
  grant: string
  contacts: string
  logDir: string
  logFile: string
} {
  const home = path.resolve(homeDir())
  const logDir = path.join(home, 'logs')
  return {
    home,
    config: path.join(home, 'config.json'),
    grant: path.join(home, 'grant.json'),
    contacts: path.join(home, 'contacts.json'),
    logDir,
    logFile: path.join(logDir, 'op-mcp.log'),
  }
}

export async function ensureHome(): Promise<void> {
  const p = paths()
  await mkdir(p.home, { recursive: true, mode: 0o700 })
  await mkdir(p.logDir, { recursive: true })
  await chmod(p.home, 0o700)
}
