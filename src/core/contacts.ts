import { UserError } from './errors.js'
import { readJson, writeJsonAtomic } from './fs-json.js'
import { ensureHome, paths } from './paths.js'

export interface Contact {
  name: string
  walletAddress: string
  assetCode: string
}

export async function listContacts(): Promise<Contact[]> {
  return (await readJson<Contact[]>(paths().contacts)) ?? []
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
