import { UserError } from './errors.js'

/** Accept a payment pointer ($host/path) or https URL; return https URL without trailing slash. */
export function normalizeWalletAddress(input: string): string {
  let s = input.trim()
  if (s.startsWith('$')) s = 'https://' + s.slice(1)
  let url: URL
  try {
    url = new URL(s)
  } catch {
    throw new UserError(`Invalid wallet address "${input}". Use https://host/path or $host/path.`)
  }
  if (url.protocol !== 'https:' || !url.hostname) {
    throw new UserError(`Wallet address "${input}" must use https.`)
  }
  return (url.origin + url.pathname).replace(/\/+$/, '')
}
