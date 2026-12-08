import { UserError } from './errors.js'
import { readJson, writeJsonAtomic } from './fs-json.js'
import { ensureHome, paths } from './paths.js'

export interface StoredGrant {
  walletAddress: string
  accessToken: string
  manageUrl: string
  expiresAt: string | null
  continueUri: string
  continueToken: string
  limit: { value: string; assetCode: string; assetScale: number }
  interval: string | null
  createdAt: string
}

export async function loadGrant(): Promise<StoredGrant | undefined> {
  return readJson<StoredGrant>(paths().grant)
}

export async function saveGrant(g: StoredGrant): Promise<void> {
  await ensureHome()
  await writeJsonAtomic(paths().grant, g, 0o600)
}

/**
 * Persist a rotated token. If grant.json changed since the caller read it
 * (e.g. a fresh `op-mcp grant`), writes nothing and returns the on-disk grant.
 */
export async function saveRotatedToken(
  previousManageUrl: string,
  t: { accessToken: string; manageUrl: string; expiresAt: string | null },
): Promise<StoredGrant> {
  const current = await loadGrant()
  if (!current) throw new UserError('No grant found. Run `op-mcp grant` first.')
  if (current.manageUrl !== previousManageUrl) return current
  const merged: StoredGrant = { ...current, ...t }
  await saveGrant(merged)
  return merged
}

export function expiresAtFrom(expiresIn: number | undefined, now: Date): string | null {
  if (expiresIn === undefined) return null
  return new Date(now.getTime() + expiresIn * 1000).toISOString()
}
