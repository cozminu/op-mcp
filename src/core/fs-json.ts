import { readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { UserError } from './errors.js'

export async function readJson<T>(file: string): Promise<T | undefined> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw e
  }
  try {
    return JSON.parse(text) as T
  } catch (e) {
    // V8's message quotes input around the error, which may be a token; never include it.
    const m = e instanceof Error ? /position (\d+)/.exec(e.message) : null
    throw new UserError(`Can't parse ${file}: not valid JSON${m ? ` (near position ${m[1]})` : ''}`)
  }
}

export async function writeJsonAtomic(file: string, data: unknown, mode = 0o600): Promise<void> {
  const tmp = `${file}.${process.pid}.tmp`
  try {
    await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode })
    await rename(tmp, file)
  } catch (e) {
    await unlink(tmp).catch(() => {})
    throw e
  }
}
