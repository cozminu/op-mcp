import { UserError } from './errors.js'
import { readJson, writeJsonAtomic } from './fs-json.js'
import { ensureHome, paths } from './paths.js'

export interface Contact {
  name: string
  walletAddress: string
  assetCode: string
}

export async function listContacts(): Promise<Contact[]> {
  const file = paths().contacts
  const v = await readJson<unknown>(file)
  if (v === undefined) return []
  if (!Array.isArray(v)) throw new UserError(`Can't parse ${file}: expected a list of contacts`)
  for (const e of v) {
    const o = e as Record<string, unknown> | null
    if (
      typeof o !== 'object' ||
      o === null ||
      typeof o.name !== 'string' ||
      typeof o.walletAddress !== 'string' ||
      typeof o.assetCode !== 'string'
    ) {
      throw new UserError(`Can't parse ${file}: each contact needs string name, walletAddress and assetCode`)
    }
  }
  return v as Contact[]
}

export const SEARCH_LIMIT = 10

export function searchContacts(
  contacts: Contact[],
  query: string,
  limit = SEARCH_LIMIT,
): { contacts: Contact[]; more: boolean } {
  const q = query.trim().toLowerCase().replace(/^\$/, '')
  if (!q) throw new UserError('Pass a name or wallet address to search for.')
  // Exact name, then name prefix, then name substring, then address only, so a
  // short exact name ("Ed") isn't pushed past the cap by matches on the wallet host.
  const rank = (c: Contact): number => {
    const name = c.name.toLowerCase()
    if (name === q) return 0
    if (name.startsWith(q)) return 1
    if (name.includes(q)) return 2
    if (c.walletAddress.toLowerCase().includes(q)) return 3
    return -1
  }
  const matches = contacts
    .map((c) => ({ c, r: rank(c) }))
    .filter((m) => m.r >= 0)
    .sort((a, b) => a.r - b.r)
    .map((m) => m.c)
  return { contacts: matches.slice(0, limit), more: matches.length > limit }
}

async function save(cs: Contact[]): Promise<void> {
  await ensureHome()
  await writeJsonAtomic(paths().contacts, cs, 0o600)
}

export async function addContact(c: Contact): Promise<void> {
  const cs = await listContacts()
  if (cs.some((x) => x.name.toLowerCase() === c.name.toLowerCase())) {
    throw new UserError(`A contact named "${c.name}" already exists.`)
  }
  await save([...cs, c])
}

export async function removeContact(name: string): Promise<boolean> {
  const cs = await listContacts()
  const rest = cs.filter((x) => x.name.toLowerCase() !== name.toLowerCase())
  if (rest.length === cs.length) return false
  await save(rest)
  return true
}
