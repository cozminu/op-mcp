import { describe, it, expect } from 'vitest'
import { normalizeWalletAddress } from '../../src/core/wallet.js'
import { UserError } from '../../src/core/errors.js'

describe('normalizeWalletAddress', () => {
  it('normalizes', () => {
    expect(normalizeWalletAddress('$ilp.interledger-test.dev/alice')).toBe('https://ilp.interledger-test.dev/alice')
    expect(normalizeWalletAddress('https://ilp.interledger-test.dev/alice/')).toBe('https://ilp.interledger-test.dev/alice')
    expect(normalizeWalletAddress('  https://x.dev/bob ')).toBe('https://x.dev/bob')
  })
  it('rejects invalid', () => {
    expect(() => normalizeWalletAddress('http://x.dev/bob')).toThrow(UserError)
    expect(() => normalizeWalletAddress('alice')).toThrow(UserError)
  })
})
