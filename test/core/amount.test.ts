import { describe, it, expect } from 'vitest'
import { toMinorUnits, fromMinorUnits } from '../../src/core/amount.js'
import { UserError } from '../../src/core/errors.js'

describe('toMinorUnits', () => {
  it('converts valid amounts', () => {
    expect(toMinorUnits('2.50', 2)).toBe('250')
    expect(toMinorUnits('2.5', 2)).toBe('250')
    expect(toMinorUnits('10', 2)).toBe('1000')
    expect(toMinorUnits(' 3.1 ', 2)).toBe('310')
    expect(toMinorUnits('.5', 2)).toBe('50')
    expect(toMinorUnits('123456789012345678.99', 2)).toBe('12345678901234567899')
    expect(toMinorUnits('5', 0)).toBe('5')
  })
  it('rejects bad amounts', () => {
    for (const bad of ['0', '0.00', '-1', '1e3', '2,50', '2.', 'abc', '', '1.234'])
      expect(() => toMinorUnits(bad, 2)).toThrow(UserError)
    expect(() => toMinorUnits('1.234', 2)).toThrow(/at most 2 decimal/)
    expect(() => toMinorUnits('5.1', 0)).toThrow(UserError)
  })
})

describe('fromMinorUnits', () => {
  it('formats minor units', () => {
    expect(fromMinorUnits('250', 2)).toBe('2.50')
    expect(fromMinorUnits('5', 2)).toBe('0.05')
    expect(fromMinorUnits('7', 0)).toBe('7')
  })
})
