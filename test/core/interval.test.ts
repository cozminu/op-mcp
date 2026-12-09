import { describe, expect, it } from 'vitest'
import { addDuration, countIntervals, intervalEnd } from '../../src/core/interval.js'

const d = (s: string) => new Date(s)

describe('addDuration', () => {
  it('adds days and time', () => {
    expect(addDuration(d('2026-12-09T00:00:00.000Z'), 'P1DT12H').toISOString()).toBe('2026-12-10T12:00:00.000Z')
  })
  it('adds weeks', () => {
    expect(addDuration(d('2026-12-09T00:00:00.000Z'), 'P2W').toISOString()).toBe('2026-12-23T00:00:00.000Z')
  })
  it('clamps month ends', () => {
    expect(addDuration(d('2026-01-31T00:00:00.000Z'), 'P1M').toISOString()).toBe('2026-02-28T00:00:00.000Z')
  })
  it('handles leap years', () => {
    expect(addDuration(d('2028-02-29T00:00:00.000Z'), 'P1Y').toISOString()).toBe('2029-02-28T00:00:00.000Z')
  })
})

describe('countIntervals', () => {
  const start = d('2026-12-09T00:00:00.000Z')
  it('365 days of P1D', () => {
    expect(countIntervals(start, 'P1D', 'P365D')).toEqual({ count: 365, end: d('2027-12-09T00:00:00.000Z') })
  })
  it('rounds down an uneven fit', () => {
    expect(countIntervals(start, 'P1W', 'P1M')).toEqual({ count: 4, end: d('2027-01-06T00:00:00.000Z') })
  })
  it('exactly one interval', () => {
    expect(countIntervals(start, 'P1D', 'P1D')).toEqual({ count: 1, end: d('2026-12-10T00:00:00.000Z') })
  })
  it('period shorter than interval gives 0', () => {
    expect(countIntervals(start, 'P1W', 'P3D').count).toBe(0)
  })
  it('steps months cumulatively with clamping', () => {
    expect(countIntervals(d('2026-01-31T00:00:00.000Z'), 'P1M', 'P1Y')).toEqual({
      count: 12,
      end: d('2027-01-28T00:00:00.000Z'),
    })
  })
  it('hours', () => {
    expect(countIntervals(start, 'PT12H', 'P1D').count).toBe(2)
  })
})

describe('intervalEnd', () => {
  it('R364 of P1D ends 365 days later', () => {
    expect(intervalEnd('R364/2026-12-09T00:00:00.000Z/P1D')?.toISOString()).toBe('2027-12-09T00:00:00.000Z')
  })
  it('R0 is one interval', () => {
    expect(intervalEnd('R0/2026-12-09T00:00:00.000Z/P1W')?.toISOString()).toBe('2026-12-16T00:00:00.000Z')
  })
  it.each([
    null,
    'R/2026-12-09T00:00:00.000Z/P1D',
    'R-1/2026-12-09T00:00:00.000Z/P1D',
    'garbage',
    'R2/not-a-date/P1D',
    'R2/2026-12-09T00:00:00.000Z/xyz',
  ])('returns undefined for %s', (i) => {
    expect(intervalEnd(i)).toBeUndefined()
  })
})

describe('countIntervals with a zero interval', () => {
  it('gives 0 instead of looping forever', () => {
    expect(countIntervals(d('2026-12-09T00:00:00.000Z'), 'P0D', 'P1D').count).toBe(0)
  })
})
