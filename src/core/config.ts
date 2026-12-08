import { UserError } from './errors.js'
import { readJson, writeJsonAtomic } from './fs-json.js'
import { ensureHome, paths } from './paths.js'

export interface Config {
  walletAddress: string
  keyId: string
  privateKeyPath: string
}

export async function loadConfig(): Promise<Config> {
  const file = paths().config
  const c = await readJson<Config>(file)
  if (!c) throw new UserError(`No config found at ${file}. Run \`op-mcp setup\` first.`)
  return c
}

export async function saveConfig(c: Config): Promise<void> {
  await ensureHome()
  await writeJsonAtomic(paths().config, c)
}
